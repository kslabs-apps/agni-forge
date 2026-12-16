//! Lazy directory reader, file preview, path existence checks and safe CRUD for the Project
//! Folder Tree View. Reads only one directory level at a time with pagination so opening huge
//! repositories (100k+ files) stays instant and memory-light.

use std::cmp::Ordering;
use std::fs;
use std::io::Read;
use std::path::{Path, PathBuf};
use std::time::UNIX_EPOCH;

use serde::Serialize;

use crate::msg;
use crate::msg::Msg;

const DEFAULT_PAGE_LIMIT: usize = 500;
const MAX_PAGE_LIMIT: usize = 2000;
const MAX_TEXT_PREVIEW_BYTES: usize = 1024 * 1024;
const MAX_IMAGE_PREVIEW_BYTES: usize = 2 * 1024 * 1024;

/// Common build/dependency directories dimmed by default when not explicitly git-tracked.
const HEAVY_DIRS: &[&str] = &[
    "node_modules", ".git", "target", "dist", "build", ".next", ".nuxt", ".venv", "venv",
    "__pycache__", ".gradle", ".cache", "out", "coverage", ".turbo", ".parcel-cache",
];

#[derive(Clone, Debug, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct TreeEntry {
    pub name: String,
    pub path: String,
    /// "dir", "file", or "symlink"
    pub kind: &'static str,
    pub size: u64,
    pub modified_ms: u64,
    pub hidden: bool,
    pub heavy: bool,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DirPage {
    pub path: String,
    pub entries: Vec<TreeEntry>,
    pub total: usize,
    pub has_more: bool,
    pub next_offset: usize,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct FilePreview {
    pub path: String,
    /// "text", "image", or "binary"
    pub kind: &'static str,
    pub content: String,
    pub mime: String,
    pub size: u64,
    pub truncated: bool,
    pub total_lines: usize,
    pub extension: String,
    pub sha256: String,
}

/// Returns true when `raw` looks like a Windows UNC or WSL UNC path (`\\wsl.localhost\...`,
/// `\\wsl$\...`, `//wsl.localhost/...`, or `\\?\UNC\...`).
pub fn is_unc_path(raw: &str) -> bool {
    let lower = raw.to_ascii_lowercase();
    raw.starts_with("\\\\")
        || lower.starts_with("//wsl.localhost/")
        || lower == "//wsl.localhost"
        || lower.starts_with("//wsl$/")
        || lower == "//wsl$"
        || (raw.starts_with("//") && raw.contains('\\'))
}

/// Strips extended-length prefixes (`\\?\UNC\`, `\\?\`), normalizes UNC / WSL slashes, and
/// preserves UNC share roots (`\\wsl.localhost\Ubuntu\`) while removing redundant trailing separators.
pub fn normalize_fs_path(raw: &str) -> String {
    if raw.is_empty() {
        return String::new();
    }
    let mut s = raw.to_string();
    let lower = s.to_ascii_lowercase();
    if lower.starts_with("\\\\?\\unc\\") || lower.starts_with("//?/unc/") {
        s = format!("\\\\{}", &s[8..]);
    } else if (s.starts_with("\\\\?\\") || s.starts_with("//?/"))
        && s.as_bytes().get(4).is_some_and(u8::is_ascii_alphabetic)
        && s.as_bytes().get(5) == Some(&b':')
    {
        s = s[4..].to_string();
    }

    if is_unc_path(&s) {
        let replaced = s.replace('/', "\\");
        let trimmed = replaced.trim_start_matches('\\');
        let parts: Vec<&str> = trimmed.split('\\').filter(|p| !p.is_empty()).collect();
        return match parts.len() {
            0 => "\\\\".to_string(),
            1 => format!("\\\\{}", parts[0]),
            2 => format!("\\\\{}\\{}\\", parts[0], parts[1]),
            _ => format!("\\\\{}", parts.join("\\")),
        };
    }

    let b = s.as_bytes();
    if b.len() >= 2 && b[0].is_ascii_alphabetic() && b[1] == b':' {
        let drive = &s[..2];
        let rest = s[2..].replace('/', "\\");
        let parts: Vec<&str> = rest.split('\\').filter(|p| !p.is_empty()).collect();
        return if parts.is_empty() {
            format!("{drive}\\")
        } else {
            format!("{drive}\\{}", parts.join("\\"))
        };
    }

    if s.starts_with('/') {
        let parts: Vec<&str> = s.split('/').filter(|p| !p.is_empty()).collect();
        return if parts.is_empty() { "/".to_string() } else { format!("/{}", parts.join("/")) };
    }

    s
}

/// Returns true when a UNC path only specifies a server (`\\wsl.localhost`) without a share name.
pub fn is_unc_server_only(raw: &str) -> bool {
    if !is_unc_path(raw) {
        return false;
    }
    let norm = normalize_fs_path(raw);
    let parts = norm.trim_start_matches('\\').split('\\').filter(|p| !p.is_empty()).count();
    parts < 2
}

/// Returns true for filesystem roots that must never be deleted, renamed, or walked past:
/// POSIX `/`, Windows drive roots (`C:\`), UNC servers (`\\wsl.localhost`), and UNC share roots
/// (`\\wsl.localhost\Ubuntu\`).
pub fn is_fs_root(raw: &str) -> bool {
    let norm = normalize_fs_path(raw);
    if norm.is_empty() || norm == "/" || norm == "\\\\" {
        return true;
    }
    let b = norm.as_bytes();
    if b.len() <= 3 && b.first().is_some_and(u8::is_ascii_alphabetic) && b.get(1) == Some(&b':') {
        return true;
    }
    if is_unc_path(&norm) {
        let parts = norm.trim_start_matches('\\').split('\\').filter(|p| !p.is_empty()).count();
        return parts <= 2;
    }
    false
}

/// Walks up from `cwd` looking for a project root marker (`.git`, `package.json`, `Cargo.toml`,
/// `pyproject.toml`, `go.mod`, `settings.gradle.kts`). Falls back to `cwd` if none found.
pub fn find_project_root(cwd: &str) -> String {
    let norm = normalize_fs_path(cwd);
    if norm.is_empty() || is_unc_server_only(&norm) {
        return norm;
    }
    let start = Path::new(&norm);
    if !start.is_dir() {
        return norm;
    }
    const MARKERS: &[&str] = &[".git", "Cargo.toml", "package.json", "pyproject.toml", "go.mod", "settings.gradle.kts", "Makefile"];
    let mut cur = Some(start);
    let mut best_marker: Option<PathBuf> = None;
    let mut depth = 0usize;
    while let Some(dir) = cur {
        if dir.join(".git").exists() {
            return normalize_fs_path(&dir.to_string_lossy());
        }
        if best_marker.is_none() && MARKERS[1..].iter().any(|m| dir.join(m).exists()) {
            best_marker = Some(dir.to_path_buf());
        }
        if is_fs_root(&dir.to_string_lossy()) {
            break;
        }
        depth += 1;
        if depth > 16 {
            break;
        }
        cur = dir.parent();
    }
    let resolved = best_marker.unwrap_or_else(|| start.to_path_buf());
    normalize_fs_path(&resolved.to_string_lossy())
}

/// Reads immediate entries of `dir_path`, sorted folders-first then case-insensitive alphabetical,
/// returning a single page `[offset .. offset + limit)`.
pub fn list_dir(dir_path: &str, show_hidden: bool, offset: usize, limit: usize) -> Result<DirPage, Msg> {
    let norm = normalize_fs_path(dir_path);
    if norm.is_empty() || is_unc_server_only(&norm) {
        return Err(msg!("error.treeRead", detail = "invalid folder path"));
    }
    let path = Path::new(&norm);
    if !path.is_dir() {
        return Err(msg!("error.treeRead", detail = "not a folder"));
    }
    let cap = if limit == 0 { DEFAULT_PAGE_LIMIT } else { limit.min(MAX_PAGE_LIMIT) };
    let rd = fs::read_dir(path).map_err(|e| msg!("error.treeRead", detail = e))?;
    let mut items: Vec<TreeEntry> = Vec::new();
    for entry in rd.flatten() {
        let name = entry.file_name().to_string_lossy().into_owned();
        let hidden = is_hidden_name(&name);
        if !show_hidden && hidden {
            continue;
        }
        // Use symlink_metadata so broken or cyclic symlinks never cause errors or loops;
        // fall back to `entry.metadata()` for WSL 9P reparse entries if needed.
        let entry_path = entry.path();
        let meta = match fs::symlink_metadata(&entry_path) {
            Ok(m) => m,
            Err(_) => match entry.metadata() {
                Ok(m) => m,
                Err(_) => continue,
            },
        };
        let ft = meta.file_type();
        let kind = if ft.is_symlink() {
            if fs::metadata(&entry_path).is_ok_and(|m| m.is_dir()) { "dir" } else { "symlink" }
        } else if ft.is_dir() {
            "dir"
        } else {
            "file"
        };
        let modified_ms = meta
            .modified()
            .ok()
            .and_then(|t| t.duration_since(UNIX_EPOCH).ok())
            .map_or(0, |d| d.as_millis() as u64);
        let heavy = kind == "dir" && HEAVY_DIRS.contains(&name.as_str());
        items.push(TreeEntry {
            name,
            path: normalize_fs_path(&entry_path.to_string_lossy()),
            kind,
            size: if kind == "file" { meta.len() } else { 0 },
            modified_ms,
            hidden,
            heavy,
        });
    }
    items.sort_by(compare_entries);
    let total = items.len();
    let start = offset.min(total);
    let end = (start + cap).min(total);
    let entries = items[start..end].to_vec();
    Ok(DirPage {
        path: norm,
        entries,
        total,
        has_more: end < total,
        next_offset: end,
    })
}

fn compare_entries(a: &TreeEntry, b: &TreeEntry) -> Ordering {
    let ad = a.kind == "dir";
    let bd = b.kind == "dir";
    match (ad, bd) {
        (true, false) => Ordering::Less,
        (false, true) => Ordering::Greater,
        _ => a.name.to_ascii_lowercase().cmp(&b.name.to_ascii_lowercase()).then_with(|| a.name.cmp(&b.name)),
    }
}

pub fn is_hidden_name(name: &str) -> bool {
    name.starts_with('.') && name != ".env" && name != ".gitignore" && name != ".ksforge"
}

/// Reads a file safely for Quick Preview: detects images, binary files (null byte check),
/// and truncates large text files to keep memory and IPC fast.
pub fn read_preview(file_path: &str) -> Result<FilePreview, Msg> {
    let norm = normalize_fs_path(file_path);
    if norm.is_empty() || is_unc_server_only(&norm) || is_fs_root(&norm) {
        return Err(msg!("error.treeRead", detail = "not a file"));
    }
    let path = Path::new(&norm);
    let meta = fs::metadata(path).map_err(|e| msg!("error.treeRead", detail = e))?;
    if !meta.is_file() {
        return Err(msg!("error.treeRead", detail = "not a file"));
    }
    let size = meta.len();
    let extension = path.extension().and_then(|s| s.to_str()).unwrap_or("").to_ascii_lowercase();
    let mut f = fs::File::open(path).map_err(|e| msg!("error.treeRead", detail = e))?;

    if let Some(mime) = image_mime(&extension)
        && size as usize <= MAX_IMAGE_PREVIEW_BYTES
    {
        let mut bytes = Vec::with_capacity(size as usize);
        f.read_to_end(&mut bytes).map_err(|e| msg!("error.treeRead", detail = e))?;
        let sha256 = ks_utility::sha256::sha256_hex(&bytes);
        return Ok(FilePreview {
            path: norm,
            kind: "image",
            content: encode_base64(&bytes),
            mime: mime.to_string(),
            size,
            truncated: false,
            total_lines: 0,
            extension,
            sha256,
        });
    }

    let read_cap = (size as usize).min(MAX_TEXT_PREVIEW_BYTES);
    let mut buf = vec![0u8; read_cap];
    let n = f.read(&mut buf).map_err(|e| msg!("error.treeRead", detail = e))?;
    buf.truncate(n);
    let sha256 = ks_utility::sha256::sha256_hex(&buf);

    let sample_len = n.min(8192);
    let is_binary = buf[..sample_len].contains(&0);
    if is_binary {
        return Ok(FilePreview {
            path: norm,
            kind: "binary",
            content: String::new(),
            mime: "application/octet-stream".into(),
            size,
            truncated: (size as usize) > n,
            total_lines: 0,
            extension,
            sha256,
        });
    }

    let content = String::from_utf8_lossy(&buf).into_owned();
    let total_lines = content.lines().count();
    Ok(FilePreview {
        path: norm,
        kind: "text",
        content,
        mime: "text/plain".into(),
        size,
        truncated: (size as usize) > n,
        total_lines,
        extension,
        sha256,
    })
}

fn image_mime(ext: &str) -> Option<&'static str> {
    match ext {
        "png" => Some("image/png"),
        "jpg" | "jpeg" => Some("image/jpeg"),
        "webp" => Some("image/webp"),
        "gif" => Some("image/gif"),
        "ico" => Some("image/x-icon"),
        "svg" => Some("image/svg+xml"),
        _ => None,
    }
}

fn encode_base64(data: &[u8]) -> String {
    const A: &[u8; 64] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
    let mut out = String::with_capacity(data.len().div_ceil(3) * 4);
    for c in data.chunks(3) {
        let n = (u32::from(c[0]) << 16) | (u32::from(*c.get(1).unwrap_or(&0)) << 8) | u32::from(*c.get(2).unwrap_or(&0));
        for (i, shift) in [18, 12, 6, 0].into_iter().enumerate() {
            if i <= c.len() {
                out.push(A[((n >> shift) & 63) as usize] as char);
            } else {
                out.push('=');
            }
        }
    }
    out
}

/// Validates a single-segment file or folder name (rejects path traversal and separators).
pub fn is_valid_name(name: &str) -> bool {
    let t = name.trim();
    !t.is_empty()
        && t != "."
        && t != ".."
        && !t.contains('/')
        && !t.contains('\\')
        && !t.contains('\0')
        && t.len() <= 255
}

pub fn create_entry(parent: &str, name: &str, is_dir: bool) -> Result<String, Msg> {
    if !is_valid_name(name) {
        return Err(msg!("error.treeInvalidName"));
    }
    let norm_parent = normalize_fs_path(parent);
    if norm_parent.is_empty() || is_unc_server_only(&norm_parent) {
        return Err(msg!("error.treeRead", detail = "parent is not a folder"));
    }
    let dir = Path::new(&norm_parent);
    if !dir.is_dir() {
        return Err(msg!("error.treeRead", detail = "parent is not a folder"));
    }
    let target = dir.join(name.trim());
    if target.exists() {
        return Err(msg!("error.treeExists"));
    }
    if is_dir {
        fs::create_dir(&target).map_err(|e| msg!("error.treeWrite", detail = e))?;
    } else {
        fs::File::create(&target).map_err(|e| msg!("error.treeWrite", detail = e))?;
    }
    Ok(normalize_fs_path(&target.to_string_lossy()))
}

pub fn rename_entry(path_str: &str, new_name: &str) -> Result<String, Msg> {
    if !is_valid_name(new_name) {
        return Err(msg!("error.treeInvalidName"));
    }
    let norm = normalize_fs_path(path_str);
    if is_fs_root(&norm) {
        return Err(msg!("error.treeWrite", detail = "cannot rename root"));
    }
    let src = Path::new(&norm);
    let Some(parent) = src.parent() else {
        return Err(msg!("error.treeWrite", detail = "cannot rename root"));
    };
    let dst = parent.join(new_name.trim());
    if dst.exists() {
        return Err(msg!("error.treeExists"));
    }
    fs::rename(src, &dst).map_err(|e| msg!("error.treeWrite", detail = e))?;
    Ok(normalize_fs_path(&dst.to_string_lossy()))
}

pub fn delete_entry(path_str: &str) -> Result<(), Msg> {
    let norm = normalize_fs_path(path_str);
    if is_fs_root(&norm) {
        return Err(msg!("error.treeWrite", detail = "refusing to delete root"));
    }
    let p = Path::new(&norm);
    if !p.exists() {
        return Ok(());
    }
    if p.parent().is_none() {
        return Err(msg!("error.treeWrite", detail = "refusing to delete root"));
    }
    if p.is_dir() && !p.is_symlink() {
        fs::remove_dir_all(p).map_err(|e| msg!("error.treeWrite", detail = e))
    } else {
        fs::remove_file(p).map_err(|e| msg!("error.treeWrite", detail = e))
    }
}

/// Checks which candidate paths exist relative to `base_dir` (for terminal diagnostic links).
pub fn paths_exist(base_dir: &str, candidates: &[String]) -> Vec<String> {
    let norm_base = normalize_fs_path(base_dir);
    let base = Path::new(&norm_base);
    let mut found = Vec::new();
    for raw in candidates.iter().take(64) {
        let norm_cand = normalize_fs_path(raw);
        let p = Path::new(&norm_cand);
        let abs_or_unc = p.is_absolute() || is_unc_path(&norm_cand);
        let full = if abs_or_unc { p.to_path_buf() } else { base.join(p) };
        if full.is_file() {
            found.push(if abs_or_unc { raw.clone() } else { normalize_fs_path(&full.to_string_lossy()) });
        }
    }
    found
}

/// Returns directory mtimes for a set of expanded directories so the UI can refresh only
/// folders that actually changed while focused.
pub fn dir_fingerprints(paths: &[String]) -> Vec<(String, u64)> {
    paths
        .iter()
        .take(64)
        .filter_map(|p| {
            let m = fs::metadata(p).ok()?.modified().ok()?;
            let ms = m.duration_since(UNIX_EPOCH).ok()?.as_millis() as u64;
            Some((p.clone(), ms))
        })
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    fn temp_dir(tag: &str) -> PathBuf {
        let d = std::env::temp_dir().join(format!("ksforge-fstree-{tag}-{}", std::process::id()));
        let _ = fs::remove_dir_all(&d);
        fs::create_dir_all(&d).unwrap();
        d
    }

    #[test]
    fn list_dir_sorts_folders_first_and_paginates() {
        let d = temp_dir("sort");
        fs::create_dir(d.join("zeta")).unwrap();
        fs::create_dir(d.join("Alpha")).unwrap();
        fs::write(d.join("beta.txt"), "hello").unwrap();
        fs::write(d.join("apple.rs"), "fn main() {}").unwrap();
        fs::write(d.join(".secret"), "hidden").unwrap();
        fs::write(d.join(".gitignore"), "target/\n").unwrap();

        let p1 = list_dir(d.to_str().unwrap(), false, 0, 3).unwrap();
        assert_eq!(p1.total, 5); // Alpha, zeta, .gitignore, apple.rs, beta.txt
        assert!(p1.has_more);
        assert_eq!(p1.entries.iter().map(|e| e.name.as_str()).collect::<Vec<_>>(), vec!["Alpha", "zeta", ".gitignore"]);

        let p2 = list_dir(d.to_str().unwrap(), false, 3, 10).unwrap();
        assert!(!p2.has_more);
        assert_eq!(p2.entries.iter().map(|e| e.name.as_str()).collect::<Vec<_>>(), vec!["apple.rs", "beta.txt"]);

        let all = list_dir(d.to_str().unwrap(), true, 0, 100).unwrap();
        assert_eq!(all.total, 6);
        let _ = fs::remove_dir_all(&d);
    }

    #[test]
    fn preview_detects_text_and_binary_files() {
        let d = temp_dir("preview");
        let txt = d.join("hello.rs");
        fs::write(&txt, "fn main() {\n  println!(\"hi\");\n}\n").unwrap();
        let pv = read_preview(txt.to_str().unwrap()).unwrap();
        assert_eq!(pv.kind, "text");
        assert_eq!(pv.total_lines, 3);
        assert_eq!(pv.extension, "rs");
        assert!(!pv.truncated);

        let bin = d.join("raw.bin");
        fs::write(&bin, b"\x00\x01\x02\x03").unwrap();
        let pb = read_preview(bin.to_str().unwrap()).unwrap();
        assert_eq!(pb.kind, "binary");
        let _ = fs::remove_dir_all(&d);
    }

    #[test]
    fn crud_rejects_path_traversal_names() {
        let d = temp_dir("crud");
        assert!(!is_valid_name("../evil"));
        assert!(!is_valid_name("a/b"));
        assert!(!is_valid_name(".."));
        assert!(is_valid_name("notes.md"));
        let created = create_entry(d.to_str().unwrap(), "notes.md", false).unwrap();
        let renamed = rename_entry(&created, "readme.md").unwrap();
        assert!(Path::new(&renamed).is_file());
        delete_entry(&renamed).unwrap();
        assert!(!Path::new(&renamed).exists());
        let _ = fs::remove_dir_all(&d);
    }

    #[test]
    fn large_dir_paginates_in_500_chunks() {
        let d = temp_dir("large");
        for i in 0..2050 {
            fs::write(d.join(format!("f_{i:04}.txt")), "").unwrap();
        }
        let page1 = list_dir(d.to_str().unwrap(), false, 0, 500).unwrap();
        assert_eq!(page1.total, 2050);
        assert_eq!(page1.entries.len(), 500);
        assert!(page1.has_more);
        assert_eq!(page1.next_offset, 500);

        let page5 = list_dir(d.to_str().unwrap(), false, 2000, 500).unwrap();
        assert_eq!(page5.entries.len(), 50);
        assert!(!page5.has_more);
        let _ = fs::remove_dir_all(&d);
    }

    #[cfg(unix)]
    #[test]
    fn symlink_loops_and_broken_symlinks_are_safe() {
        use std::os::unix::fs::symlink;
        let d = temp_dir("symlink");
        symlink(&d, d.join("self_loop")).unwrap();
        symlink(d.join("missing_target"), d.join("broken_link")).unwrap();
        let page = list_dir(d.to_str().unwrap(), false, 0, 500).unwrap();
        assert_eq!(page.total, 2);
        let loop_entry = page.entries.iter().find(|e| e.name == "self_loop").unwrap();
        assert_eq!(loop_entry.kind, "dir");
        let broken_entry = page.entries.iter().find(|e| e.name == "broken_link").unwrap();
        assert_eq!(broken_entry.kind, "symlink");
        let _ = fs::remove_dir_all(&d);
    }

    #[test]
    fn unc_and_wsl_paths_normalize_and_guard_roots() {
        assert!(is_unc_path("\\\\wsl.localhost\\Ubuntu\\home\\me"));
        assert!(is_unc_path("//wsl.localhost/Ubuntu/home/me"));
        assert!(is_unc_path("\\\\wsl$\\Ubuntu\\home"));

        assert_eq!(normalize_fs_path("//wsl.localhost/Ubuntu/home/me/"), "\\\\wsl.localhost\\Ubuntu\\home\\me");
        assert_eq!(normalize_fs_path("\\\\?\\UNC\\wsl.localhost\\Ubuntu\\src\\"), "\\\\wsl.localhost\\Ubuntu\\src");
        assert_eq!(normalize_fs_path("\\\\wsl.localhost\\Ubuntu"), "\\\\wsl.localhost\\Ubuntu\\");
        assert_eq!(normalize_fs_path("\\\\wsl$\\Debian\\"), "\\\\wsl$\\Debian\\");
        assert_eq!(normalize_fs_path("\\\\?\\C:\\Users\\me\\"), "C:\\Users\\me");
        assert_eq!(normalize_fs_path("/Users/me//code/"), "/Users/me/code");

        assert!(is_unc_server_only("\\\\wsl.localhost"));
        assert!(is_unc_server_only("//wsl.localhost"));
        assert!(!is_unc_server_only("\\\\wsl.localhost\\Ubuntu"));

        assert!(is_fs_root("/"));
        assert!(is_fs_root("C:\\"));
        assert!(is_fs_root("\\\\wsl.localhost"));
        assert!(is_fs_root("\\\\wsl.localhost\\Ubuntu"));
        assert!(is_fs_root("\\\\wsl.localhost\\Ubuntu\\"));
        assert!(!is_fs_root("\\\\wsl.localhost\\Ubuntu\\home"));

        // Refuses listing/previewing/renaming/deleting UNC roots or server-only paths.
        assert!(list_dir("\\\\wsl.localhost", false, 0, 100).is_err());
        assert!(read_preview("\\\\wsl.localhost\\Ubuntu").is_err());
        assert!(rename_entry("\\\\wsl.localhost\\Ubuntu", "other").is_err());
        assert!(delete_entry("\\\\wsl.localhost\\Ubuntu\\").is_err());
        assert!(create_entry("\\\\wsl.localhost", "file.txt", false).is_err());
    }

    #[test]
    fn paths_exist_verifies_existing_files_and_preserves_input_key() {
        let d = temp_dir("exist");
        let f = d.join("main.rs");
        fs::write(&f, "fn main() {}\n").unwrap();
        let abs = f.to_string_lossy().into_owned();
        let hits = paths_exist(d.to_str().unwrap(), &[abs.clone(), "missing.rs".into()]);
        assert_eq!(hits, vec![abs]);
        let _ = fs::remove_dir_all(&d);
    }
}
