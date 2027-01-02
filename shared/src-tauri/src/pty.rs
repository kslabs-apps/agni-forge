//! Terminal sessions: one shell (or other program) per pane, on a PTY on macOS and a
//! ConPTY on Windows through `portable-pty`.
//!
//! Output is read on a thread of its own and sent to the pane's channel as raw bytes, as
//! large as one read gives (up to 64 KiB), so a burst of output costs a few messages, not
//! one per line. xterm.js decodes UTF-8 itself, also across chunk boundaries.

use std::collections::HashMap;
use std::io::{Read, Write};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU32, Ordering};
use std::sync::{Arc, Condvar, Mutex};

use portable_pty::{ChildKiller, CommandBuilder, MasterPty, PtySize, native_pty_system};
use serde::{Deserialize, Serialize};

use crate::integration::{self, Integration};
use crate::msg;
use crate::msg::Msg;

const READ_CHUNK: usize = 64 * 1024;
/// Interactive output below this threshold flushes immediately (0 ms latency).
const INTERACTIVE_FLUSH_THRESHOLD: usize = 4 * 1024;
/// Sustained burst output is coalesced up to this size or time window to keep WebView FPS smooth.
const BURST_MAX_BYTES: usize = 256 * 1024;
const BURST_WINDOW: std::time::Duration = std::time::Duration::from_millis(4);
/// How long the last output may take to arrive after the program ended.
const EXIT_GRACE: std::time::Duration = std::time::Duration::from_secs(1);
/// Maximum unacknowledged bytes allowed in flight from a PTY to its WebView (FG-044).
pub const MAX_UNACKED_BYTES: usize = 4 * 1024 * 1024;

#[derive(Default)]
struct FlowState {
    unacked: usize,
    closed: bool,
}

/// Byte-window backpressure gate between `pty-read` and WebView `term.write` callbacks.
pub struct FlowControl {
    max_unacked: usize,
    state: Mutex<FlowState>,
    cvar: Condvar,
}

impl FlowControl {
    pub fn new(max_unacked: usize) -> Self {
        Self { max_unacked, state: Mutex::new(FlowState::default()), cvar: Condvar::new() }
    }

    /// Blocks until sending `bytes` fits within the unacknowledged window (or closed), then
    /// records `bytes` as in flight. Returns `false` if closed before sending.
    pub fn acquire_and_record(&self, bytes: usize) -> bool {
        let mut st = self.state.lock().unwrap_or_else(std::sync::PoisonError::into_inner);
        while st.unacked > 0 && st.unacked.saturating_add(bytes) > self.max_unacked && !st.closed {
            st = self.cvar.wait(st).unwrap_or_else(std::sync::PoisonError::into_inner);
        }
        if st.closed {
            return false;
        }
        st.unacked = st.unacked.saturating_add(bytes);
        true
    }

    /// Acknowledges `bytes` rendered by the WebView and wakes a paused reader.
    pub fn ack(&self, bytes: usize) {
        if bytes == 0 {
            return;
        }
        let mut st = self.state.lock().unwrap_or_else(std::sync::PoisonError::into_inner);
        st.unacked = st.unacked.saturating_sub(bytes);
        self.cvar.notify_all();
    }

    /// Unblocks any paused reader immediately (on kill, exit timeout, or shutdown).
    pub fn close(&self) {
        let mut st = self.state.lock().unwrap_or_else(std::sync::PoisonError::into_inner);
        st.closed = true;
        self.cvar.notify_all();
    }

    #[cfg(test)]
    pub fn unacked(&self) -> usize {
        self.state.lock().unwrap_or_else(std::sync::PoisonError::into_inner).unacked
    }
}

/// What to start in a pane: a profile's program, with its folder and variables.
#[derive(Clone, Debug, Default, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct SpawnSpec {
    pub program: String,
    pub args: Vec<String>,
    /// Empty: the home folder. A folder that does not exist also falls back to home.
    pub cwd: String,
    pub env: HashMap<String, String>,
    pub shell_integration: bool,
    pub cols: u16,
    pub rows: u16,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SpawnResult {
    pub id: u32,
    pub nonce: Option<String>,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Exit {
    pub id: u32,
    pub code: u32,
}

struct Session {
    master: Mutex<Box<dyn MasterPty + Send>>,
    write_tx: std::sync::mpsc::Sender<Vec<u8>>,
    killer: Mutex<Box<dyn ChildKiller + Send + Sync>>,
    flow: Arc<FlowControl>,
    pid: Option<u32>,
}

#[derive(Default)]
pub struct Ptys {
    next: AtomicU32,
    map: Mutex<HashMap<u32, Arc<Session>>>,
    ledger: Mutex<Option<Arc<crate::ledger::Ledger>>>,
}

pub struct Context<'a> {
    pub home: &'a Path,
    pub integration_dir: &'a Path,
    pub version: &'a str,
}

impl Ptys {
    /// Attaches the offline fault ledger so real PTY/spawn failures are recorded (Spec 103 A7).
    pub fn set_ledger(&self, ledger: Arc<crate::ledger::Ledger>) {
        *self.ledger.lock().unwrap_or_else(std::sync::PoisonError::into_inner) = Some(ledger);
    }

    fn record_fault(&self, code: ks_utility::journal::EventCode) {
        if let Some(ledger) = self.ledger.lock().unwrap_or_else(std::sync::PoisonError::into_inner).clone() {
            ledger.record_fault(code, None);
        }
    }

    /// Starts `spec`. Output goes to `out`; `exited` runs once when the program ends,
    /// after its last output was sent.
    pub fn spawn(
        self: &Arc<Self>,
        spec: &SpawnSpec,
        ctx: &Context,
        out: impl Fn(Vec<u8>) + Send + 'static,
        exited: impl FnOnce(Exit) + Send + 'static,
    ) -> Result<SpawnResult, Msg> {
        let size = PtySize { rows: spec.rows.max(2), cols: spec.cols.max(2), pixel_width: 0, pixel_height: 0 };
        let pair = native_pty_system().openpty(size).map_err(|e| {
            self.record_fault(ks_utility::journal::EventCode::ShellHelperCrashed);
            msg!("error.ptyOpen", detail = e)
        })?;
        let candidate_nonce = if spec.shell_integration {
            Some(integration::generate_nonce().map_err(|e| {
                self.record_fault(ks_utility::journal::EventCode::ShellHelperCrashed);
                msg!("error.ptyOpen", detail = e)
            })?)
        } else {
            None
        };
        let (cmd, active_nonce) = build_command(spec, ctx, candidate_nonce.as_deref());
        let mut child = pair.slave.spawn_command(cmd).map_err(|e| {
            self.record_fault(ks_utility::journal::EventCode::ShellHelperCrashed);
            msg!("error.spawn", program = &spec.program, detail = e)
        })?;
        drop(pair.slave);
        let reader = pair.master.try_clone_reader().map_err(|e| {
            self.record_fault(ks_utility::journal::EventCode::ShellHelperCrashed);
            msg!("error.ptyOpen", detail = e)
        })?;
        let mut writer = pair.master.take_writer().map_err(|e| {
            self.record_fault(ks_utility::journal::EventCode::ShellHelperCrashed);
            msg!("error.ptyOpen", detail = e)
        })?;
        let id = self.next.fetch_add(1, Ordering::Relaxed) + 1;
        let (write_tx, write_rx) = std::sync::mpsc::channel::<Vec<u8>>();
        std::thread::Builder::new()
            .name(format!("pty-write-{id}"))
            .spawn(move || {
                while let Ok(mut bytes) = write_rx.recv() {
                    // Coalesce queued chunks in FIFO order so large pastes cost fewer syscalls.
                    while let Ok(more) = write_rx.try_recv() {
                        bytes.extend_from_slice(&more);
                    }
                    if writer.write_all(&bytes).and_then(|()| writer.flush()).is_err() {
                        break;
                    }
                }
            })
            .map_err(|e| msg!("error.spawn", program = &spec.program, detail = e))?;
        let flow = Arc::new(FlowControl::new(MAX_UNACKED_BYTES));
        let session = Arc::new(Session {
            master: Mutex::new(pair.master),
            write_tx,
            killer: Mutex::new(child.clone_killer()),
            flow: Arc::clone(&flow),
            pid: child.process_id(),
        });
        self.map.lock().expect("pty map").insert(id, session);

        let (done_tx, done_rx) = std::sync::mpsc::channel::<()>();
        let read_flow = Arc::clone(&flow);
        std::thread::Builder::new()
            .name(format!("pty-read-{id}"))
            .spawn(move || {
                read_loop(reader, &read_flow, out);
                let _ = done_tx.send(());
            })
            .map_err(|e| msg!("error.spawn", program = &spec.program, detail = e))?;
        let ptys = Arc::clone(self);
        std::thread::Builder::new()
            .name(format!("pty-wait-{id}"))
            .spawn(move || {
                let code = child.wait().map(|s| s.exit_code()).unwrap_or(1);
                // Dropping the master closes the ConPTY on Windows. Keep the session in `ptys.map`
                // during EXIT_GRACE so in-flight `pty_ack` calls can drain remaining output; then
                // close `flow` to unblock any stalled reader before removing the session.
                let _ = done_rx.recv_timeout(EXIT_GRACE);
                flow.close();
                ptys.map.lock().expect("pty map").remove(&id);
                exited(Exit { id, code });
            })
            .map_err(|e| msg!("error.spawn", program = &spec.program, detail = e))?;
        Ok(SpawnResult { id, nonce: active_nonce })
    }

    fn get(&self, id: u32) -> Option<Arc<Session>> {
        self.map.lock().ok()?.get(&id).cloned()
    }

    #[cfg(test)]
    pub fn write(&self, id: u32, data: &[u8]) -> Result<(), Msg> {
        self.write_bytes(id, data.to_vec())
    }

    /// Enqueues input for the session's dedicated writer thread in strict FIFO order without
    /// blocking the caller (main/IPC thread) on a full PTY/ConPTY buffer.
    pub fn write_bytes(&self, id: u32, data: Vec<u8>) -> Result<(), Msg> {
        let tx = self.get(id).map(|s| s.write_tx.clone()).ok_or_else(|| msg!("error.noSession"))?;
        tx.send(data).map_err(|_| msg!("error.noSession"))
    }

    pub fn resize(&self, id: u32, cols: u16, rows: u16) -> Result<(), Msg> {
        let s = self.get(id).ok_or_else(|| msg!("error.noSession"))?;
        let m = s.master.lock().map_err(|_| msg!("error.noSession"))?;
        m.resize(PtySize { rows: rows.max(2), cols: cols.max(2), pixel_width: 0, pixel_height: 0 })
            .map_err(|e| msg!("error.write", detail = e))
    }

    pub fn ack(&self, id: u32, bytes: usize) {
        if let Some(s) = self.get(id) {
            s.flow.ack(bytes);
        }
    }

    pub fn kill(&self, id: u32) {
        if let Some(s) = self.get(id) {
            s.flow.close();
            if let Ok(mut k) = s.killer.lock() {
                let _ = k.kill();
            }
        }
    }

    pub fn ids(&self) -> Vec<u32> {
        self.map.lock().map(|m| m.keys().copied().collect()).unwrap_or_default()
    }

    pub fn kill_all(&self) {
        let ids: Vec<u32> = self.map.lock().map(|m| m.keys().copied().collect()).unwrap_or_default();
        for id in ids {
            self.kill(id);
        }
    }

    /// The sessions where a program other than the shell itself is running (macOS: the
    /// terminal's foreground process group is not the shell's; Windows: the shell has a
    /// child process).
    pub fn busy(&self, ids: &[u32]) -> Vec<u32> {
        ids.iter().copied().filter(|id| self.get(*id).is_some_and(|s| is_busy(&s))).collect()
    }

    /// Whether terminal echo is enabled for `id` (used by autocomplete to avoid showing
    /// suggestions during password prompts like `sudo` or `ssh` on Unix).
    pub fn echo_enabled(&self, id: u32) -> bool {
        self.get(id).is_some_and(|s| is_echo_enabled(&s))
    }
}

#[cfg(unix)]
fn is_echo_enabled(s: &Session) -> bool {
    let Ok(m) = s.master.lock() else { return true };
    let Some(fd) = m.as_raw_fd() else { return true };
    // SAFETY: tcgetattr reads termios into a zero-initialized struct for a valid master fd.
    unsafe {
        let mut tio: libc::termios = std::mem::zeroed();
        if libc::tcgetattr(fd, &mut tio) != 0 {
            return true;
        }
        !hides_typing(tio.c_lflag)
    }
}

/// A password prompt (`sudo`, `ssh`, `read -s`): echo is off while the line is read whole (canonical mode). A shell's
/// own line editor (zsh's zle, bash's readline) also turns echo off but reads key by key (ICANON off), and is not one:
/// treating it as one switched autocomplete off at every macOS prompt (FG-019).
#[cfg(unix)]
fn hides_typing(lflag: libc::tcflag_t) -> bool {
    lflag & libc::ECHO == 0 && lflag & libc::ICANON != 0
}

#[cfg(not(unix))]
fn is_echo_enabled(_: &Session) -> bool {
    true
}

#[cfg(unix)]
fn is_busy(s: &Session) -> bool {
    let Some(pid) = s.pid else { return false };
    let leader = s.master.lock().ok().and_then(|m| m.process_group_leader());
    leader.is_some_and(|l| l > 0 && l as u32 != pid)
}

/// ConPTY does not report a foreground program, so the shell's child processes tell.
#[cfg(windows)]
fn is_busy(s: &Session) -> bool {
    s.pid.is_some_and(crate::platform::has_running_children)
}

#[cfg(not(any(unix, windows)))]
fn is_busy(_: &Session) -> bool {
    false
}

fn read_loop(mut reader: Box<dyn Read + Send>, flow: &FlowControl, out: impl Fn(Vec<u8>)) {
    let mut buf = vec![0u8; READ_CHUNK];
    let mut pending: Vec<u8> = Vec::new();
    let mut burst_started: Option<std::time::Instant> = None;
    let flush = |chunk: Vec<u8>| -> bool {
        if chunk.is_empty() {
            return true;
        }
        if !flow.acquire_and_record(chunk.len()) {
            return false;
        }
        out(chunk);
        true
    };
    loop {
        match reader.read(&mut buf) {
            Ok(0) => {
                let _ = flush(std::mem::take(&mut pending));
                break;
            }
            Ok(n) => {
                if pending.is_empty() && n < INTERACTIVE_FLUSH_THRESHOLD {
                    if !flush(buf[..n].to_vec()) {
                        break;
                    }
                    continue;
                }
                if pending.is_empty() {
                    burst_started = Some(std::time::Instant::now());
                }
                pending.extend_from_slice(&buf[..n]);
                let elapsed = burst_started.map_or(BURST_WINDOW, |t| t.elapsed());
                if pending.len() >= BURST_MAX_BYTES || elapsed >= BURST_WINDOW || n < INTERACTIVE_FLUSH_THRESHOLD {
                    if !flush(std::mem::take(&mut pending)) {
                        break;
                    }
                    burst_started = None;
                }
            }
            Err(e) if e.kind() == std::io::ErrorKind::Interrupted => {}
            Err(_) => {
                let _ = flush(std::mem::take(&mut pending));
                break;
            }
        }
    }
}

/// The folder a session starts in: the spec's when it is a folder, else home.
pub fn start_dir(cwd: &str, home: &Path) -> PathBuf {
    let p = Path::new(cwd);
    if !cwd.is_empty() && p.is_absolute() && p.is_dir() { p.to_path_buf() } else { home.to_path_buf() }
}

fn build_command(spec: &SpawnSpec, ctx: &Context, nonce: Option<&str>) -> (CommandBuilder, Option<String>) {
    let mut program = spec.program.clone();
    let mut args = spec.args.clone();
    let mut env: Vec<(String, String)> = Vec::new();
    let mut active_nonce = None;
    if spec.shell_integration {
        let Integration { program: p, args: a, env: e, nonce: n } = integration::apply_with_nonce(&program, &args, ctx.integration_dir, nonce);
        program = p;
        args = a;
        env = e;
        active_nonce = n;
    }
    let mut cmd = CommandBuilder::new(&program);
    cmd.args(&args);
    cmd.cwd(start_dir(&spec.cwd, ctx.home));
    cmd.env("TERM", "xterm-256color");
    cmd.env("COLORTERM", "truecolor");
    cmd.env("TERM_PROGRAM", "KSForge");
    cmd.env("TERM_PROGRAM_VERSION", ctx.version);
    // Apps opened from the Finder or Dock get no LANG; shells then treat text as ASCII.
    if cfg!(target_os = "macos") && std::env::var_os("LANG").is_none() && std::env::var_os("LC_ALL").is_none() {
        cmd.env("LANG", "en_US.UTF-8");
    }
    for (k, v) in &spec.env {
        if !k.is_empty() && !k.contains('=') && !k.eq_ignore_ascii_case("KSF_NONCE") {
            cmd.env(k, v);
        }
    }
    for (k, v) in env {
        cmd.env(k, v);
    }
    (cmd, active_nonce)
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::mpsc;
    use std::time::Duration;

    fn run(spec: SpawnSpec) -> (String, u32) {
        let ptys = Arc::new(Ptys::default());
        let home = std::env::temp_dir();
        let ctx = Context { home: &home, integration_dir: &home, version: "0.0.0" };
        let (tx, rx) = mpsc::channel::<Option<Vec<u8>>>();
        let tx2 = tx.clone();
        let code = Arc::new(Mutex::new(None));
        let code2 = Arc::clone(&code);
        let ptys_out = Arc::clone(&ptys);
        let id_cell = Arc::new(std::sync::atomic::AtomicU32::new(0));
        let id_out = Arc::clone(&id_cell);
        let id = ptys.spawn(
            &spec,
            &ctx,
            move |b| {
                let len = b.len();
                let _ = tx.send(Some(b));
                let sid = id_out.load(Ordering::Acquire);
                if sid != 0 {
                    ptys_out.ack(sid, len);
                }
            },
            move |e| {
                *code2.lock().unwrap() = Some(e.code);
                let _ = tx2.send(None);
            },
        )
        .expect("spawn")
        .id;
        id_cell.store(id, Ordering::Release);
        let mut out = Vec::new();
        let mut answered = false;
        while let Ok(Some(b)) = rx.recv_timeout(Duration::from_secs(20)) {
            out.extend(b);
            // ConPTY asks for the cursor position at start and waits for the answer, as a
            // terminal (xterm.js in the app) gives it.
            if !answered && out.windows(4).any(|w| w == b"\x1b[6n") {
                answered = true;
                let _ = ptys.write(id, b"\x1b[1;1R");
            }
        }
        let text = String::from_utf8_lossy(&out).into_owned();
        let c = code.lock().unwrap().unwrap_or_else(|| panic!("no exit reported; output so far: {text:?}"));
        (text, c)
    }

    #[cfg(unix)]
    #[test]
    fn a_program_runs_on_a_pty_and_reports_its_exit() {
        let (out, code) = run(SpawnSpec {
            program: "/bin/sh".into(),
            args: vec!["-c".into(), "[ -t 1 ] && echo tty:$TERM; exit 3".into()],
            cols: 80,
            rows: 24,
            ..Default::default()
        });
        assert!(out.contains("tty:xterm-256color"), "{out:?}");
        assert_eq!(code, 3);
    }

    #[cfg(windows)]
    #[test]
    fn a_program_runs_on_a_conpty_and_reports_its_exit() {
        let (out, code) = run(SpawnSpec {
            program: "cmd.exe".into(),
            args: vec!["/c".into(), "echo forge-%TERM%& exit 3".into()],
            cols: 80,
            rows: 24,
            ..Default::default()
        });
        assert!(out.contains("forge-xterm-256color"), "{out:?}");
        assert_eq!(code, 3);
    }

    /// A shell on a real ConPTY, watched by what it prints and whether it counts as running something.
    #[cfg(windows)]
    struct Live {
        ptys: Arc<Ptys>,
        id: u32,
        rx: mpsc::Receiver<Vec<u8>>,
        out: Vec<u8>,
        answered: bool,
    }

    #[cfg(windows)]
    impl Live {
        fn start(program: &str, args: &[&str]) -> Self {
            let ptys = Arc::new(Ptys::default());
            let home = std::env::temp_dir();
            let ctx = Context { home: &home, integration_dir: &home, version: "0.0.0" };
            let args = args.iter().map(|a| a.to_string()).collect();
            let spec = SpawnSpec { program: program.into(), args, shell_integration: program == "cmd.exe", cols: 120, rows: 24, ..Default::default() };
            let (tx, rx) = mpsc::channel::<Vec<u8>>();
            let id = ptys
                .spawn(
                    &spec,
                    &ctx,
                    move |b| {
                        let _ = tx.send(b);
                    },
                    |_| {},
                )
                .expect("spawn")
                .id;
            Self { ptys, id, rx, out: Vec::new(), answered: false }
        }

        fn line(&self, text: &str) {
            self.ptys.write(self.id, format!("{text}\r").as_bytes()).unwrap();
        }

        fn until(&mut self, what: &str, done: &dyn Fn(&str, bool) -> bool) -> String {
            let end = std::time::Instant::now() + Duration::from_secs(30);
            loop {
                if let Ok(b) = self.rx.recv_timeout(Duration::from_millis(100)) {
                    self.out.extend(b);
                }
                if !self.answered && self.out.windows(4).any(|w| w == b"\x1b[6n") {
                    self.answered = true;
                    let _ = self.ptys.write(self.id, b"\x1b[1;1R");
                }
                let text = String::from_utf8_lossy(&self.out).into_owned();
                let busy = !self.ptys.busy(&[self.id]).is_empty();
                if done(&text, busy) {
                    return text;
                }
                assert!(std::time::Instant::now() < end, "{what}: busy {busy}, output {text:?}");
            }
        }
    }

    #[cfg(windows)]
    impl Drop for Live {
        fn drop(&mut self) {
            self.ptys.kill(self.id);
        }
    }

    // issue: FG-028
    // Command Prompt has no shell integration (FG-024), so this rule alone tells an idle one from one
    // that runs a command: closing, quitting and updating ask by it.
    #[cfg(windows)]
    #[test]
    fn fg028_a_waiting_command_prompt_is_idle_and_one_that_runs_a_command_is_not() {
        let mut s = Live::start("cmd.exe", &[]);
        let text = s.until("an idle prompt", &|t, busy| t.contains('>') && !busy);
        assert!(!text.contains("\x1b]133;"), "Command Prompt marks its prompt now: {text:?}");
        s.line("ping -n 5 127.0.0.1 > NUL");
        s.until("a running command", &|_, busy| busy);
        s.until("idle again", &|_, busy| !busy);
    }

    // issue: FG-031
    #[cfg(windows)]
    #[test]
    fn fg031_an_idle_git_bash_is_idle_and_its_own_and_windows_programs_count_as_running() {
        let git = "C:\\Program Files\\Git\\bin\\bash.exe";
        if !Path::new(git).is_file() {
            eprintln!("no Git for Windows here: not tested");
            return;
        }
        crate::platform::leave_console_for_test();
        // The launcher of the profile, and the real bash as a profile of the user's own may start it.
        for shell in [git, "C:\\Program Files\\Git\\usr\\bin\\bash.exe"] {
            watch_git_bash(shell);
        }
    }

    #[cfg(windows)]
    fn watch_git_bash(shell: &str) {
        let mut s = Live::start(shell, &["--noprofile", "--norc"]);
        s.until("an idle prompt", &|t, busy| t.contains("$ ") && !busy);
        // `sleep`: the process that starts it ends at once. `ping`: a Windows program. `&`: behind the prompt.
        for (n, command) in ["/usr/bin/sleep 4", "/c/Windows/System32/ping -n 5 127.0.0.1 > /dev/null", "/usr/bin/sleep 4 &", "/usr/bin/bash -c 'read -t 4 x < /dev/tty'"].into_iter().enumerate() {
            s.line(&format!("{command}{} echo done-$(({n}+70))", if command.ends_with('&') { "" } else { ";" }));
            s.until(command, &|_, busy| busy);
            // Busy for as long as it runs, not only when it starts.
            let end = std::time::Instant::now() + Duration::from_secs(2);
            while std::time::Instant::now() < end {
                assert!(!s.ptys.busy(&[s.id]).is_empty(), "{command} runs and counts as idle");
                std::thread::sleep(Duration::from_millis(20));
            }
            s.until("idle again", &|t, busy| t.contains(&format!("done-{}", n + 70)) && !busy);
        }
    }

    #[cfg(unix)]
    #[test]
    fn queued_writes_preserve_fifo_order() {
        let ptys = Arc::new(Ptys::default());
        let home = std::env::temp_dir();
        let ctx = Context { home: &home, integration_dir: &home, version: "0.0.0" };
        let (tx, rx) = mpsc::channel::<Option<Vec<u8>>>();
        let tx2 = tx.clone();
        let id = ptys
            .spawn(
                &SpawnSpec { program: "/bin/cat".into(), cols: 80, rows: 24, ..Default::default() },
                &ctx,
                move |b| {
                    let _ = tx.send(Some(b));
                },
                move |_| {
                    let _ = tx2.send(None);
                },
            )
            .expect("spawn")
            .id;
        let parts: Vec<String> = (0..64).map(|i| format!("{i:02},")).collect();
        let expected = format!("{}\n", parts.concat());
        for p in &parts {
            ptys.write_bytes(id, p.as_bytes().to_vec()).expect("write_bytes");
        }
        ptys.write(id, b"\n").expect("write newline");
        // Send Ctrl-D on a fresh line so `cat` exits after echoing everything.
        ptys.write(id, b"\x04").expect("write eof");
        let mut out = Vec::new();
        while let Ok(Some(b)) = rx.recv_timeout(Duration::from_secs(10)) {
            out.extend(b);
            if String::from_utf8_lossy(&out).contains(expected.trim_end()) {
                break;
            }
        }
        ptys.kill(id);
        let text = String::from_utf8_lossy(&out);
        assert!(text.contains(expected.trim_end()), "missing ordered output in {text:?}");
    }

    // Spec 103 A7 / D80: trigger a real PTY spawn failure and assert the fault entry
    // is recorded in `fault-journal.jsonl`.
    #[test]
    fn a7_real_pty_spawn_failure_records_fault() {
        let dir = std::env::temp_dir().join(format!("ksforge-pty-a7-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        let ledger = Arc::new(crate::ledger::Ledger::new(&dir, "0.9.0".into(), true));
        let ptys = Arc::new(Ptys::default());
        ptys.set_ledger(Arc::clone(&ledger));
        let ctx = Context { home: &dir, integration_dir: &dir, version: "0.9.0" };
        let res = ptys.spawn(
            &SpawnSpec { program: "/nonexistent/ks-forge-missing-shell".into(), cols: 80, rows: 24, ..Default::default() },
            &ctx,
            |_| {},
            |_| {},
        );
        assert!(res.is_err(), "expected missing shell spawn to fail");
        let faults = ledger.read_faults();
        assert_eq!(faults.len(), 1, "expected 1 recorded fault after real spawn failure");
        assert_eq!(faults[0].code, ks_utility::journal::EventCode::ShellHelperCrashed);
        let _ = std::fs::remove_dir_all(&dir);
    }

    // issue: FG-042
    #[cfg(unix)]
    #[test]
    fn fg042_shell_integration_clears_ksf_nonce_from_child_env_and_signs_marks() {
        let dir = std::env::temp_dir().join(format!("ksforge-nonce-pty-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        let home = dir.join("home");
        let si = dir.join("si");
        std::fs::create_dir_all(&home).unwrap();
        integration::install(&si).unwrap();

        for shell in ["/bin/zsh", "/bin/bash"] {
            if !Path::new(shell).is_file() {
                continue;
            }
            let ptys = Arc::new(Ptys::default());
            let ctx = Context { home: &home, integration_dir: &si, version: "0.0.0" };
            let (tx, rx) = mpsc::channel::<Vec<u8>>();
            let mut env = HashMap::new();
            env.insert("HOME".into(), home.to_string_lossy().into_owned());
            env.insert("KSF_NONCE".into(), "attacker-override".into());
            let spawned = ptys
                .spawn(
                    &SpawnSpec {
                        program: shell.into(),
                        cwd: home.to_string_lossy().into_owned(),
                        env,
                        shell_integration: true,
                        cols: 80,
                        rows: 24,
                        ..Default::default()
                    },
                    &ctx,
                    move |b| {
                        let _ = tx.send(b);
                    },
                    |_| {},
                )
                .expect("spawn integrated shell");
            let nonce = spawned.nonce.expect("integrated shell must return nonce");
            assert_eq!(nonce.len(), 32);
            assert_ne!(nonce, "attacker-override");

            let mut out = String::new();
            let deadline = std::time::Instant::now() + Duration::from_secs(10);
            while !out.contains(&format!("]133;A;ksf={nonce}\x07")) && std::time::Instant::now() < deadline {
                if let Ok(b) = rx.recv_timeout(Duration::from_millis(100)) {
                    out.push_str(&String::from_utf8_lossy(&b));
                }
            }
            assert!(out.contains(&format!("]133;A;ksf={nonce}\x07")), "{shell} missing signed 133;A: {out:?}");

            // Check that child processes cannot see KSF_NONCE or _ksf_nonce in environ.
            ptys.write(spawned.id, b"printf 'ENV=[%s][%s]\\n' \"$(printenv KSF_NONCE)\" \"$(printenv _ksf_nonce)\"; exit\r").unwrap();
            while !out.contains("ENV=[][]") && std::time::Instant::now() < deadline {
                if let Ok(b) = rx.recv_timeout(Duration::from_millis(100)) {
                    out.push_str(&String::from_utf8_lossy(&b));
                }
            }
            ptys.kill(spawned.id);
            assert!(out.contains("ENV=[][]"), "{shell} leaked nonce to child env: {out:?}");
            assert!(out.contains(&format!("]633;E;ksf={nonce};")), "{shell} missing signed 633;E: {out:?}");
            assert!(out.contains(&format!("]133;C;ksf={nonce}\x07")), "{shell} missing signed 133;C: {out:?}");
        }
        let _ = std::fs::remove_dir_all(&dir);
    }

    // issue: FG-044
    #[test]
    fn fg044_flow_control_bounds_300mib_stream_without_deadlock() {
        struct BurstReader {
            remaining: usize,
        }
        impl Read for BurstReader {
            fn read(&mut self, buf: &mut [u8]) -> std::io::Result<usize> {
                if self.remaining == 0 {
                    return Ok(0);
                }
                let n = buf.len().min(self.remaining);
                buf[..n].fill(b'x');
                self.remaining -= n;
                Ok(n)
            }
        }

        const TOTAL: usize = 300 * 1024 * 1024;
        let flow = Arc::new(FlowControl::new(MAX_UNACKED_BYTES));
        let max_in_flight = Arc::new(std::sync::atomic::AtomicUsize::new(0));
        let (tx, rx) = mpsc::channel::<usize>();

        let reader_flow = Arc::clone(&flow);
        let obs_flow = Arc::clone(&flow);
        let max_seen = Arc::clone(&max_in_flight);
        let reader_thread = std::thread::spawn(move || {
            read_loop(Box::new(BurstReader { remaining: TOTAL }), &reader_flow, move |chunk| {
                let cur = obs_flow.unacked();
                max_seen.fetch_max(cur, Ordering::Relaxed);
                let _ = tx.send(chunk.len());
            });
        });

        let mut received = 0usize;
        let mut paused_once = false;
        while let Ok(len) = rx.recv_timeout(Duration::from_secs(10)) {
            if !paused_once && received + len >= MAX_UNACKED_BYTES / 2 {
                // Give the producer a moment to fill the window and prove it blocks.
                std::thread::sleep(Duration::from_millis(20));
                assert!(flow.unacked() <= MAX_UNACKED_BYTES, "in-flight exceeded window: {}", flow.unacked());
                paused_once = true;
            }
            received += len;
            flow.ack(len);
        }

        reader_thread.join().expect("read_loop thread panicked");
        assert_eq!(received, TOTAL, "all 300 MiB must be delivered");
        assert_eq!(flow.unacked(), 0, "all bytes must be acked at EOF");
        let peak = max_in_flight.load(Ordering::Relaxed);
        assert!(peak <= MAX_UNACKED_BYTES, "peak in-flight {peak} exceeded {MAX_UNACKED_BYTES}");
        assert!(peak > 0);
    }

    // issue: FG-044
    #[test]
    fn fg044_close_unblocks_stalled_reader_immediately() {
        let flow = Arc::new(FlowControl::new(1024));
        assert!(flow.acquire_and_record(1024));
        let (entered_tx, entered_rx) = mpsc::channel();
        let (done_tx, done_rx) = mpsc::channel();
        let f2 = Arc::clone(&flow);
        let t = std::thread::spawn(move || {
            let _ = entered_tx.send(());
            let allowed = f2.acquire_and_record(512);
            let _ = done_tx.send(allowed);
        });
        entered_rx.recv_timeout(Duration::from_secs(2)).expect("thread entered");
        std::thread::sleep(Duration::from_millis(20));
        assert!(done_rx.try_recv().is_err(), "reader must stay paused while window is full");
        flow.close();
        assert!(!done_rx.recv_timeout(Duration::from_secs(2)).expect("reader unblocked on close"));
        t.join().expect("thread finished");
    }

    #[test]
    fn a_missing_folder_starts_at_home() {
        let home = std::env::temp_dir();
        assert_eq!(start_dir("", &home), home);
        assert_eq!(start_dir("/no/such/folder/here", &home), home);
        assert_eq!(start_dir("relative", &home), home);
        let here = std::env::current_dir().unwrap();
        assert_eq!(start_dir(here.to_str().unwrap(), &home), here);
    }
}

#[cfg(all(test, unix))]
mod echo_tests {
    use super::hides_typing;

    // issue: FG-019
    #[test]
    fn fg019_a_line_editor_is_not_a_password_prompt() {
        let (echo, icanon) = (libc::ECHO, libc::ICANON);
        assert!(!hides_typing(echo | icanon), "an ordinary cooked-mode read shows what is typed");
        assert!(hides_typing(icanon), "echo off with whole-line reads: sudo, ssh, read -s");
        assert!(!hides_typing(0), "zle and readline: echo off and ICANON off, the prompt itself");
        assert!(!hides_typing(echo), "raw mode with echo on");
    }
}
