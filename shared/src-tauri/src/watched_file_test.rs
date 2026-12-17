// Included in the `tests` module of watched_file.rs.

// issue: FG-036
#[test]
fn fg036_a_write_during_the_watchers_look_is_never_reported_as_an_outside_edit() {
    let dir = std::env::temp_dir().join(format!("ksforge-watched-race-{}", std::process::id()));
    let f = Arc::new(WatchedFile::new(dir.join("test.json"), Arc::new(AtomicBool::new(true))));
    f.write("0").unwrap();
    let done = Arc::new(AtomicBool::new(false));
    let (g, stop) = (Arc::clone(&f), Arc::clone(&done));
    let watcher = std::thread::spawn(move || {
        let mut reported = Vec::new();
        while !stop.load(std::sync::atomic::Ordering::Relaxed) {
            reported.extend(g.changed());
        }
        reported
    });
    for n in 1..=400 {
        f.write(&n.to_string()).unwrap();
    }
    done.store(true, std::sync::atomic::Ordering::Relaxed);
    assert_eq!(watcher.join().unwrap(), Vec::<String>::new());
    let _ = std::fs::remove_dir_all(&dir);
}
