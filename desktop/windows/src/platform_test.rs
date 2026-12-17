// Included in the `tests` module of platform.rs.

// issue: FG-031
#[test]
fn a_launched_bash_is_the_shell_and_only_its_own_console_is_idle() {
    let launched = |a, b| is_launched(Some(a), Some(b));
    assert!(launched(r"C:\Program Files\Git\bin\bash.exe", r"C:\Program Files\Git\usr\bin\bash.exe"));
    assert!(launched(r"D:\git\bin\bash.exe", r"d:\Git\usr\bin\BASH.EXE"));
    // A bash that a bash started is a program the user runs.
    assert!(!launched(r"C:\Git\usr\bin\bash.exe", r"C:\Git\usr\bin\bash.exe"));
    assert!(!launched(r"C:\cygwin64\bin\bash.exe", r"C:\cygwin64\bin\bash.exe"));
    assert!(!is_launched(Some(r"C:\Git\bin\bash.exe"), None), "not read");
    assert!(holds_only(&[99, 12, 10], &[10, 12, 99]));
    assert!(!holds_only(&[99, 12, 10, 50], &[10, 12, 99]), "sleep, whose parent has ended");
    assert!(!holds_only(&[], &[10, 12, 99]), "not read");
}
