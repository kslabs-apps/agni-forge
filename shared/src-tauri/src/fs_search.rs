//! Cancellable, streaming, `.gitignore`-aware fuzzy file search powered by `ignore`
//! (BurntSushi's `WalkBuilder`). Skips `.git` and heavy build folders by default, respects
//! nested `.gitignore` / `.ignore` rules without following symlink loops, and caps ranked
//! results at 500 so massive repositories stay instant and memory-light.

use std::path::Path;
use std::sync::atomic::{AtomicU64, Ordering};
use std::time::{Duration, Instant};

use ignore::WalkBuilder;
use serde::Serialize;

const DEFAULT_SKIP_DIRS: &[&str] = &[
    ".git", "node_modules", "target", "dist", "build", ".next", ".nuxt", ".venv", "venv",
    "__pycache__", ".gradle", ".cache", "out", "coverage", ".turbo", ".idea",
];

const MAX_VISITED: usize = 100_000;
pub const MAX_RESULTS: usize = 500;
const STREAM_INTERVAL: Duration = Duration::from_millis(45);

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SearchHit {
    pub path: String,
    pub rel_path: String,
    pub name: String,
    pub kind: &'static str,
    pub score: i32,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SearchBatch {
    pub hits: Vec<SearchHit>,
    pub done: bool,
}

/// Fuzzy score for `query` against `rel_path` / `name` (higher is better; `None` = no match).
pub fn fuzzy_path_score(query: &str, name: &str, rel_path: &str) -> Option<i32> {
    let q = query.trim().to_ascii_lowercase();
    if q.is_empty() {
        return Some(0);
    }
    if let Some(s) = fuzzy_str(&q, &name.to_ascii_lowercase()) {
        return Some(s + 50 - (rel_path.len() as i32 / 8));
    }
    fuzzy_str(&q, &rel_path.to_ascii_lowercase()).map(|s| s - (rel_path.len() as i32 / 6))
}

fn fuzzy_str(q: &str, t: &str) -> Option<i32> {
    let mut score = 0i32;
    let mut ti = 0usize;
    let mut last: isize = -2;
    let tb = t.as_bytes();
    for ch in q.chars() {
        if ch == ' ' {
            continue;
        }
        let pos = t[ti..].find(ch)?;
        let at = ti + pos;
        let word_start = at == 0 || matches!(tb[at - 1], b'/' | b'\\' | b'_' | b'-' | b'.' | b' ');
        score += 2 + if word_start { 6 } else { 0 } + if at as isize == last + 1 { 4 } else { 0 };
        last = at as isize;
        ti = at + ch.len_utf8();
    }
    Some(score)
}

fn build_walker(root: &Path, show_hidden: bool, respect_gitignore: bool) -> ignore::Walk {
    let mut b = WalkBuilder::new(root);
    b.follow_links(false)
        .hidden(false) // handled explicitly below so .env / .gitignore / .ksforge remain visible
        .require_git(false)
        .git_ignore(respect_gitignore)
        .git_global(respect_gitignore)
        .git_exclude(respect_gitignore)
        .ignore(respect_gitignore)
        .parents(respect_gitignore)
        .filter_entry(move |entry| {
            if entry.depth() == 0 {
                return true;
            }
            let name = entry.file_name().to_string_lossy();
            let is_dir = entry.file_type().is_some_and(|ft| ft.is_dir());
            if is_dir && respect_gitignore && DEFAULT_SKIP_DIRS.contains(&name.as_ref()) {
                return false;
            }
            if !show_hidden && name.starts_with('.') && name != ".gitignore" && name != ".env" && name != ".ksforge" {
                return false;
            }
            true
        });
    b.build()
}

fn rank_and_truncate(hits: &mut Vec<SearchHit>, cap: usize) {
    hits.sort_by(|a, b| b.score.cmp(&a.score).then_with(|| a.rel_path.len().cmp(&b.rel_path.len())));
    hits.truncate(cap);
}

#[derive(Clone, Debug)]
pub struct SearchOptions<'a> {
    pub root: &'a str,
    pub query: &'a str,
    pub show_hidden: bool,
    pub respect_gitignore: bool,
    pub limit: usize,
}

/// Streams ranked fuzzy file hits through `on_batch` as the `ignore` walker scans `opts.root`.
/// Aborts promptly when `gen_counter` advances past `my_gen` (new query or explicit cancel).
pub fn search_files_stream(
    opts: &SearchOptions<'_>,
    gen_counter: &AtomicU64,
    my_gen: u64,
    mut on_batch: impl FnMut(SearchBatch),
) {
    let norm_root = crate::fs_tree::normalize_fs_path(opts.root);
    let root = Path::new(&norm_root);
    if norm_root.is_empty() || crate::fs_tree::is_unc_server_only(&norm_root) || !root.is_dir() || opts.query.trim().is_empty() {
        on_batch(SearchBatch { hits: Vec::new(), done: true });
        return;
    }
    let cap = if opts.limit == 0 { MAX_RESULTS } else { opts.limit.min(MAX_RESULTS) };
    let mut visited = 0usize;
    let mut hits: Vec<SearchHit> = Vec::new();
    let mut last_emit = Instant::now();
    let mut emitted_count = 0usize;

    for dent in build_walker(root, opts.show_hidden, opts.respect_gitignore).flatten() {
        if dent.depth() == 0 {
            continue;
        }
        visited += 1;
        if visited > MAX_VISITED {
            break;
        }
        // Check cancellation periodically without atomic contention on every entry.
        if visited.is_multiple_of(64) && gen_counter.load(Ordering::Relaxed) != my_gen {
            return;
        }
        let path = dent.path();
        let name = dent.file_name().to_string_lossy().into_owned();
        let rel = path.strip_prefix(root).unwrap_or(path);
        let rel_path = rel.to_string_lossy().replace('\\', "/");
        if let Some(score) = fuzzy_path_score(opts.query, &name, &rel_path) {
            let is_dir = dent.file_type().is_some_and(|ft| ft.is_dir());
            hits.push(SearchHit {
                path: path.to_string_lossy().into_owned(),
                rel_path,
                name,
                kind: if is_dir { "dir" } else { "file" },
                score,
            });
            if hits.len() > cap * 3 {
                rank_and_truncate(&mut hits, cap);
            }
            if hits.len() != emitted_count && last_emit.elapsed() >= STREAM_INTERVAL {
                if gen_counter.load(Ordering::Relaxed) != my_gen {
                    return;
                }
                let mut snap = hits.clone();
                rank_and_truncate(&mut snap, cap);
                emitted_count = hits.len();
                last_emit = Instant::now();
                on_batch(SearchBatch { hits: snap, done: false });
            }
        }
    }

    if gen_counter.load(Ordering::Relaxed) != my_gen {
        return;
    }
    rank_and_truncate(&mut hits, cap);
    on_batch(SearchBatch { hits, done: true });
}

/// Non-streaming convenience wrapper (used by the unified Command Palette `#` file mode).
pub fn search_files(root_str: &str, query: &str, show_hidden: bool, respect_gitignore: bool, limit: usize) -> Vec<SearchHit> {
    let counter = AtomicU64::new(1);
    let mut final_hits = Vec::new();
    let opts = SearchOptions { root: root_str, query, show_hidden, respect_gitignore, limit };
    search_files_stream(&opts, &counter, 1, |batch| {
        if batch.done {
            final_hits = batch.hits;
        }
    });
    final_hits
}

#[cfg(test)]
mod tests {
    use std::fs;
    use super::*;

    fn temp_dir(tag: &str) -> std::path::PathBuf {
        let d = std::env::temp_dir().join(format!("ksforge-search-{tag}-{}", std::process::id()));
        let _ = fs::remove_dir_all(&d);
        fs::create_dir_all(&d).unwrap();
        d
    }

    #[test]
    fn search_files_respects_nested_gitignore_and_skips_heavy_dirs() {
        let d = temp_dir("gitignore");
        fs::create_dir_all(d.join("src/components")).unwrap();
        fs::create_dir_all(d.join("src/gen")).unwrap();
        fs::create_dir_all(d.join("node_modules/pkg")).unwrap();
        fs::create_dir_all(d.join("target/debug")).unwrap();
        fs::write(d.join(".gitignore"), "*.tmp\n").unwrap();
        fs::write(d.join("src/.gitignore"), "gen/\n").unwrap();
        fs::write(d.join("src/components/FileTree.tsx"), "").unwrap();
        fs::write(d.join("src/file_tree.tmp"), "").unwrap();
        fs::write(d.join("src/gen/FileTree.gen.ts"), "").unwrap();
        fs::write(d.join("node_modules/pkg/FileTree.js"), "").unwrap();
        fs::write(d.join("target/debug/FileTree.d"), "").unwrap();

        let hits = search_files(d.to_str().unwrap(), "ftree", false, true, 50);
        assert_eq!(hits.len(), 1, "unexpected hits: {hits:?}");
        assert_eq!(hits[0].name, "FileTree.tsx");
        let _ = fs::remove_dir_all(&d);
    }

    #[test]
    fn streaming_search_honors_cancellation_and_caps_at_500() {
        let d = temp_dir("stream");
        for i in 0..600 {
            fs::write(d.join(format!("item_{i:04}.ts")), "").unwrap();
        }
        // Full search caps at 500.
        let counter = AtomicU64::new(7);
        let mut batches = 0usize;
        let mut final_len = 0usize;
        let opts = SearchOptions { root: d.to_str().unwrap(), query: "item", show_hidden: false, respect_gitignore: true, limit: 0 };
        search_files_stream(&opts, &counter, 7, |b| {
            batches += 1;
            if b.done {
                final_len = b.hits.len();
            }
        });
        assert!(batches >= 1);
        assert_eq!(final_len, 500);

        // Pre-cancelled generation emits zero batches.
        let stale = AtomicU64::new(9);
        let mut called = 0usize;
        search_files_stream(&opts, &stale, 8, |_| {
            called += 1;
        });
        assert_eq!(called, 0);
        let _ = fs::remove_dir_all(&d);
    }
}
