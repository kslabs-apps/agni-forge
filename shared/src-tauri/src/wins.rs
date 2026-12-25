//! Windows of the app (specs/plan-per-platform.md, step 2): each has its own tabs and its
//! own copy of the interface. A window is opened with a request (a folder, a profile, or a
//! layout to restore) that its interface reads once when it starts.

use std::collections::{HashMap, HashSet};
use std::path::Path;
use std::sync::Mutex;
use std::sync::atomic::{AtomicU32, Ordering};

use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Manager, WebviewUrl, WebviewWindowBuilder};

/// What a new window opens with. All empty: one tab with the default profile.
#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct Request {
    pub cwd: Option<String>,
    pub profile: Option<String>,
    /// A command to run in a new tab (program, then its arguments).
    pub cmd: Option<Vec<String>>,
    /// A saved layout (tabs, panes, folders) to rebuild.
    pub layout: Option<serde_json::Value>,
}

#[derive(Default)]
struct WindowState {
    requests: HashMap<String, Request>,
    ready: HashSet<String>,
    queued: HashMap<String, Vec<Request>>,
}

#[derive(Default)]
pub struct Windows {
    next: AtomicU32,
    state: Mutex<WindowState>,
}

const OFFSET: f64 = 28.0;

impl Windows {
    pub fn open(&self, app: &AppHandle, request: Request) -> tauri::Result<String> {
        let label = format!("w{}", self.next.fetch_add(1, Ordering::Relaxed) + 1);
        let saved_bounds = request.layout.as_ref().and_then(crate::session_store::parse_window_bounds);
        if let Ok(mut st) = self.state.lock() {
            st.requests.insert(label.clone(), request);
        }
        let mut b = WebviewWindowBuilder::new(app, &label, WebviewUrl::App("index.html".into()))
            .title(app.config().product_name.clone().unwrap_or_else(|| "Agni Forge".into()))
            .min_inner_size(480.0, 300.0)
            // Shown at once: a window that was never on screen may not load its page. The dark
            // background (the default theme's) avoids a white flash before the page paints.
            .visible(true)
            .background_color(tauri::window::Color(0x14, 0x12, 0x1f, 0xff))
            .transparent(true);
        if let Some(raw_bounds) = saved_bounds {
            let monitors = active_monitor_rects(app);
            let clamped = crate::session_store::clamp_bounds_to_monitors(raw_bounds, &monitors);
            b = b.inner_size(clamped.width, clamped.height).position(clamped.x, clamped.y);
            if clamped.fullscreen {
                b = b.fullscreen(true);
            } else if clamped.maximized {
                b = b.maximized(true);
            }
        } else {
            b = b.inner_size(1100.0, 700.0);
            // A new window steps down and right from the one in front.
            if let Some(front) = app.webview_windows().values().find(|w| w.is_focused().unwrap_or(false))
                && let (Ok(p), Ok(scale)) = (front.outer_position(), front.scale_factor())
            {
                let p = p.to_logical::<f64>(scale);
                b = b.position(p.x + OFFSET, p.y + OFFSET);
            }
        }
        let b = crate::platform::window_builder(b);
        #[cfg(feature = "ks-selftest")]
        let b = crate::selftest::window_builder(b);
        let win = b.build()?;
        #[cfg(feature = "ks-selftest")]
        crate::selftest::window_made(&win)?;
        crate::platform::install_window_hooks(&win);
        Ok(label)
    }

    /// The request a window was opened with (given once), marking it ready for `open-request`
    /// events and returning any requests that arrived before it finished loading.
    pub fn take_and_mark_ready(&self, label: &str) -> (Request, Vec<Request>) {
        let Ok(mut st) = self.state.lock() else { return (Request::default(), Vec::new()) };
        let initial = st.requests.remove(label).unwrap_or_default();
        st.ready.insert(label.to_string());
        let queued = st.queued.remove(label).unwrap_or_default();
        (initial, queued)
    }

    /// Returns `true` when `label` is ready to receive `open-request` immediately;
    /// otherwise queues `request` to be flushed when `take_and_mark_ready` runs.
    pub fn deliver_or_queue(&self, label: &str, request: &Request) -> bool {
        let Ok(mut st) = self.state.lock() else { return true };
        if st.ready.contains(label) {
            return true;
        }
        st.queued.entry(label.to_string()).or_default().push(request.clone());
        false
    }

    /// Drops state tracked for a destroyed window.
    pub fn closed(&self, label: &str) {
        if let Ok(mut st) = self.state.lock() {
            st.requests.remove(label);
            st.ready.remove(label);
            st.queued.remove(label);
        }
    }
}

fn active_monitor_rects(app: &AppHandle) -> Vec<crate::session_store::MonitorRect> {
    let mut out = Vec::new();
    let to_rect = |m: &tauri::Monitor| {
        let scale = m.scale_factor().max(0.5);
        let wa = m.work_area();
        let pos = wa.position.to_logical::<f64>(scale);
        let size = wa.size.to_logical::<f64>(scale);
        crate::session_store::MonitorRect { x: pos.x, y: pos.y, width: size.width, height: size.height }
    };
    if let Ok(Some(primary)) = app.primary_monitor() {
        out.push(to_rect(&primary));
    }
    if let Ok(all) = app.available_monitors() {
        for m in all {
            let r = to_rect(&m);
            if !out.contains(&r) {
                out.push(r);
            }
        }
    }
    out
}

/// The window in front, or any window.
pub fn front(app: &AppHandle) -> Option<tauri::WebviewWindow> {
    let all = app.webview_windows();
    all.values().find(|w| w.is_focused().unwrap_or(false)).cloned().or_else(|| all.values().next().cloned())
}

/// The folder for a path from Finder or Explorer: the path itself, or a file's folder.
pub fn folder_of(path: &Path) -> Option<String> {
    let dir = if path.is_dir() { Some(path) } else { path.parent() };
    dir.filter(|d| d.is_dir()).map(|d| d.to_string_lossy().into_owned())
}

/// Whether `path` is a regular `.command` file (case-insensitive extension).
#[cfg(target_os = "macos")]
pub fn is_command_file(path: &Path) -> bool {
    path.is_file() && path.extension().and_then(|e| e.to_str()).is_some_and(|e| e.eq_ignore_ascii_case("command"))
}

/// Decides what opening `path` from Finder/CLI does.
/// A `.command` file runs only when it has no `com.apple.quarantine` attribute;
/// a quarantined `.command` file (or any other file/folder) opens its folder only.
#[cfg(target_os = "macos")]
pub fn opened_request(path: &Path, is_command: bool, quarantined: bool) -> Option<Request> {
    let cwd = folder_of(path);
    if is_command && !quarantined {
        return Some(Request { cwd, cmd: Some(vec![path.to_string_lossy().into_owned()]), ..Default::default() });
    }
    cwd.map(|c| Request { cwd: Some(c), ..Default::default() })
}

/// Whether a command line asks for a new window (`--new-window`, the jump list's first task).
/// Stops at `--cmd` so flags belonging to the child command are ignored.
pub fn wants_new_window(args: &[String]) -> bool {
    args.iter().skip(1).take_while(|a| a.as_str() != "--cmd").any(|a| a == "--new-window")
}

/// Reads `-d <folder>` / `--dir <folder>`, `-p <profile>` / `--profile <profile>`, and
/// `--cmd <program> <arguments…>` from a command line (the program name first). Everything
/// after `--cmd` is kept as separate arguments for that program. None when nothing is given.
pub fn request_from_args(args: &[String]) -> Option<Request> {
    let mut r = Request::default();
    let mut it = args.iter().skip(1);
    while let Some(a) = it.next() {
        match a.as_str() {
            "-d" | "--dir" => r.cwd = it.next().cloned(),
            "-p" | "--profile" => r.profile = it.next().cloned(),
            "--cmd" => {
                let cmd: Vec<String> = it.cloned().collect();
                if !cmd.is_empty() {
                    r.cmd = Some(cmd);
                }
                break;
            }
            _ => {}
        }
    }
    if r.cwd.is_none() && r.profile.is_none() && r.cmd.is_none() && !wants_new_window(args) { None } else { Some(r) }
}


#[cfg(test)]
mod tests {
    use super::*;

    fn v(a: &[&str]) -> Vec<String> {
        a.iter().map(|s| s.to_string()).collect()
    }

    #[test]
    fn folders_and_profiles_are_read_from_the_command_line() {
        assert_eq!(request_from_args(&v(&["ks-forge"])), None);
        let r = request_from_args(&v(&["ks-forge.exe", "-d", "C:\\Users\\me\\code", "-p", "pwsh"])).unwrap();
        assert_eq!(r.cwd.as_deref(), Some("C:\\Users\\me\\code"));
        assert_eq!(r.profile.as_deref(), Some("pwsh"));
        let r = request_from_args(&v(&["ks-forge", "--dir", "/tmp"])).unwrap();
        assert_eq!(r.cwd.as_deref(), Some("/tmp"));
        assert_eq!(request_from_args(&v(&["ks-forge", "-d"])), None);
        assert_eq!(request_from_args(&v(&["ks-forge.exe", "--new-window"])), Some(Request::default()));
        assert!(wants_new_window(&v(&["ks-forge.exe", "--new-window"])));
    }

    #[test]
    fn cmd_keeps_trailing_args_separate_with_spaces_and_hindi_folder() {
        let args = v(&[
            "ks-forge.exe",
            "--dir",
            "C:\\Users\\me\\मेरा project",
            "--cmd",
            "karya",
            "--session",
            "my session",
            "--new-window",
            "-d",
            "child-arg",
        ]);
        let r = request_from_args(&args).unwrap();
        assert_eq!(r.cwd.as_deref(), Some("C:\\Users\\me\\मेरा project"));
        assert_eq!(
            r.cmd,
            Some(v(&["karya", "--session", "my session", "--new-window", "-d", "child-arg"]))
        );
        assert!(!wants_new_window(&args), "--new-window after --cmd belongs to the child command");
        assert_eq!(request_from_args(&v(&["ks-forge.exe", "--cmd"])), None);
    }

    #[test]
    #[cfg(target_os = "macos")]
    fn command_file_runs_only_when_not_quarantined() {
        let dir = std::env::temp_dir().join(format!("ksforge-opened-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        let script = dir.join("open.command");
        std::fs::write(&script, "#!/bin/sh\necho ok\n").unwrap();

        assert!(is_command_file(&script));
        let clean = opened_request(&script, true, false).unwrap();
        assert_eq!(clean.cwd.as_deref(), Some(dir.to_string_lossy().as_ref()));
        assert_eq!(clean.cmd, Some(vec![script.to_string_lossy().into_owned()]));

        let quarantined = opened_request(&script, true, true).unwrap();
        assert_eq!(quarantined.cwd.as_deref(), Some(dir.to_string_lossy().as_ref()));
        assert_eq!(quarantined.cmd, None, "quarantined .command must open folder only");

        let folder = opened_request(&dir, false, false).unwrap();
        assert_eq!(folder.cwd.as_deref(), Some(dir.to_string_lossy().as_ref()));
        assert_eq!(folder.cmd, None);

        let _ = std::fs::remove_dir_all(&dir);
    }
}
