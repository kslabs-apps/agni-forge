// issue: FG-002
#[test]
fn powershell_hook_avoids_unsupported_chord_flag_on_get_key_handler() {
    let ps1 = include_str!("../src/integration/ksforge.ps1");
    assert!(!ps1.contains("Get-PSReadLineKeyHandler -Chord"));
    assert!(ps1.contains("Get-PSReadLineKeyHandler -Bound"));
    assert!(ps1.contains("try {"));
}
