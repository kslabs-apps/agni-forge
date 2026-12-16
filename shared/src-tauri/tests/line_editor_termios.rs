//! A shell's own line editor (zsh's zle, bash's readline) turns terminal echo off at its prompt, but reads key
//! by key (ICANON off); a password prompt (`sudo`, `read -s`) keeps ICANON on. Autocomplete's password guard
//! must tell them apart, so this pins the fact it relies on against the real shells (FG-019).
#![cfg(unix)]

use std::io::Read;
use std::time::Duration;

use portable_pty::{CommandBuilder, PtySize, native_pty_system};

fn local_flags(shell: &str, args: &[&str]) -> Option<(bool, bool)> {
    if !std::path::Path::new(shell).exists() {
        return None;
    }
    let pty = native_pty_system().openpty(PtySize { rows: 24, cols: 80, pixel_width: 0, pixel_height: 0 }).ok()?;
    let mut cmd = CommandBuilder::new(shell);
    cmd.args(args);
    let mut child = pty.slave.spawn_command(cmd).ok()?;
    drop(pty.slave);
    let mut reader = pty.master.try_clone_reader().ok()?;
    let handle = std::thread::spawn(move || {
        let mut buf = [0u8; 4096];
        while reader.read(&mut buf).map(|n| n > 0).unwrap_or(false) {}
    });
    std::thread::sleep(Duration::from_millis(1500));
    let fd = pty.master.as_raw_fd()?;
    // SAFETY: tcgetattr only fills a zeroed termios for a valid, open master descriptor.
    let flags = unsafe {
        let mut tio: libc::termios = std::mem::zeroed();
        (libc::tcgetattr(fd, &mut tio) == 0).then_some(((tio.c_lflag & libc::ECHO) != 0, (tio.c_lflag & libc::ICANON) != 0))
    };
    let _ = child.kill();
    drop(pty.master);
    let _ = handle.join();
    flags
}

// issue: FG-019
#[test]
fn fg019_zsh_and_bash_prompts_have_echo_off_and_icanon_off() {
    for (shell, args) in [("/bin/zsh", vec!["-f", "-i"]), ("/bin/bash", vec!["--norc", "-i"])] {
        if let Some((echo, icanon)) = local_flags(shell, &args) {
            assert!(!echo, "{shell}: its line editor turns echo off at the prompt");
            assert!(!icanon, "{shell}: and reads key by key, which is what tells it from a password prompt");
        }
    }
}
