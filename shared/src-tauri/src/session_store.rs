//! Session restore (specs/plan-per-platform.md, step 2): each window saves its layout (tabs,
//! panes, folders, profiles, titles) here whenever it changes; the file is read at the next
//! start when "Reopen windows and tabs" is on. A window the user closes is forgotten, unless
//! it is the last one (closing the last window is quitting, as on Windows); windows open at
//! quit are kept. Shells start again in their folders; scrollback is not saved.

use std::collections::BTreeMap;
use std::path::{Path, PathBuf};
use std::sync::Mutex;
use std::sync::atomic::{AtomicBool, Ordering};

use serde::{Deserialize, Serialize};

pub const FILE_NAME: &str = "session.json";

#[derive(Clone, Copy, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct WindowBounds {
    pub x: f64,
    pub y: f64,
    pub width: f64,
    pub height: f64,
    #[serde(default)]
    pub maximized: bool,
    #[serde(default)]
    pub fullscreen: bool,
}

#[derive(Clone, Copy, Debug, PartialEq)]
pub struct MonitorRect {
    pub x: f64,
    pub y: f64,
    pub width: f64,
    pub height: f64,
}

/// Parses optional `bounds` metadata from a saved session layout (`v2`), rejecting bogus
/// minimized coordinates (e.g. `-32000` on Windows) or NaNs while keeping `v1` layouts valid.
pub fn parse_window_bounds(layout: &serde_json::Value) -> Option<WindowBounds> {
    let b = layout.get("bounds")?.as_object()?;
    let x = b.get("x")?.as_f64()?;
    let y = b.get("y")?.as_f64()?;
    let width = b.get("width")?.as_f64()?;
    let height = b.get("height")?.as_f64()?;
    if !x.is_finite() || !y.is_finite() || !width.is_finite() || !height.is_finite() {
        return None;
    }
    if x <= -30_000.0 || y <= -30_000.0 || width < 100.0 || height < 100.0 {
        return None;
    }
    Some(WindowBounds {
        x: x.round(),
        y: y.round(),
        width: width.max(480.0).round(),
        height: height.max(300.0).round(),
        maximized: b.get("maximized").and_then(serde_json::Value::as_bool).unwrap_or(false),
        fullscreen: b.get("fullscreen").and_then(serde_json::Value::as_bool).unwrap_or(false),
    })
}

/// Clamps saved window bounds safely to an active monitor work area (preferring the monitor
/// with greatest overlap, or falling back to `monitors[0]` when disconnected).
pub fn clamp_bounds_to_monitors(bounds: WindowBounds, monitors: &[MonitorRect]) -> WindowBounds {
    let mut width = bounds.width.max(480.0).round();
    let mut height = bounds.height.max(300.0).round();
    let mut x = bounds.x.round();
    let mut y = bounds.y.round();

    if !monitors.is_empty() {
        let mut best = monitors[0];
        let mut best_area = 0.0_f64;
        for &m in monitors {
            let ix = ((x + width).min(m.x + m.width) - x.max(m.x)).max(0.0);
            let iy = ((y + height).min(m.y + m.height) - y.max(m.y)).max(0.0);
            let area = ix * iy;
            if area > best_area {
                best_area = area;
                best = m;
            }
        }
        width = width.min(best.width.max(100.0));
        height = height.min(best.height.max(100.0));
        let max_x = (best.x + best.width - width).max(best.x);
        let max_y = (best.y + best.height - height).max(best.y);
        x = x.clamp(best.x, max_x);
        y = y.clamp(best.y, max_y);
    }

    WindowBounds {
        x,
        y,
        width,
        height,
        maximized: bounds.maximized,
        fullscreen: bounds.fullscreen,
    }
}

/// Upgrades a `v1` saved layout JSON object to `v2` defaults without losing tabs or panes.
#[allow(dead_code)]
pub fn migrate_v1_to_v2(mut layout: serde_json::Value) -> serde_json::Value {
    let Some(obj) = layout.as_object_mut() else {
        return layout;
    };
    obj.insert("version".to_string(), serde_json::json!(2));
    if !obj.contains_key("sidebar") {
        obj.insert(
            "sidebar".to_string(),
            serde_json::json!({ "open": false, "pinnedRoot": "", "width": 260 }),
        );
    }
    layout
}

pub struct SessionStore {
    path: PathBuf,
    windows: Mutex<BTreeMap<String, serde_json::Value>>,
    quitting: AtomicBool,
}

impl SessionStore {
    pub fn new(dir: &Path) -> Self {
        Self { path: dir.join(FILE_NAME), windows: Mutex::new(BTreeMap::new()), quitting: AtomicBool::new(false) }
    }

    /// The layouts saved by the last run, oldest window first.
    pub fn load(&self) -> Vec<serde_json::Value> {
        let Ok(text) = std::fs::read_to_string(&self.path) else { return Vec::new() };
        match serde_json::from_str::<serde_json::Value>(&text) {
            Ok(serde_json::Value::Array(list)) => list.into_iter().filter(|v| v.is_object()).take(20).collect(),
            _ => Vec::new(),
        }
    }

    pub fn save(&self, label: &str, layout: serde_json::Value) {
        if self.quitting.load(Ordering::SeqCst) {
            return;
        }
        if let Ok(mut w) = self.windows.lock() {
            w.insert(label.to_string(), layout);
        }
        self.write();
    }

    /// A window closed. `last`: it was the only one left, so it is kept for the next start.
    pub fn closed(&self, label: &str, last: bool) {
        if self.quitting.load(Ordering::SeqCst) || last {
            return;
        }
        if let Ok(mut w) = self.windows.lock() {
            w.remove(label);
        }
        self.write();
    }

    /// From here on nothing changes: the windows open now are the ones to restore.
    pub fn quitting(&self) {
        self.write();
        self.quitting.store(true, Ordering::SeqCst);
    }

    fn write(&self) {
        let Ok(w) = self.windows.lock() else { return };
        // Labels are "w1", "w2", …: order by number, the oldest window first.
        let mut list: Vec<(&String, &serde_json::Value)> = w.iter().collect();
        list.sort_by_key(|(k, _)| k.trim_start_matches('w').parse::<u32>().unwrap_or(u32::MAX));
        let values: Vec<&serde_json::Value> = list.into_iter().map(|(_, v)| v).collect();
        if let Ok(text) = serde_json::to_vec_pretty(&values) {
            if let Some(dir) = self.path.parent() {
                let _ = std::fs::create_dir_all(dir);
            }
            let _ = ks_utility::atomic::write_atomic(&self.path, &text);
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn closed_windows_are_forgotten_but_the_last_and_those_open_at_quit_are_kept() {
        let dir = std::env::temp_dir().join(format!("ksforge-session-{}", std::process::id()));
        let s = SessionStore::new(&dir);
        s.save("w2", json!({"tabs": [2]}));
        s.save("w10", json!({"tabs": [10]}));
        s.save("w1", json!({"tabs": [1]}));
        assert_eq!(SessionStore::new(&dir).load(), vec![json!({"tabs": [1]}), json!({"tabs": [2]}), json!({"tabs": [10]})]);
        s.closed("w2", false);
        assert_eq!(SessionStore::new(&dir).load().len(), 2);
        s.quitting();
        s.closed("w1", false);
        s.save("w1", json!({"tabs": ["changed"]}));
        assert_eq!(SessionStore::new(&dir).load(), vec![json!({"tabs": [1]}), json!({"tabs": [10]})]);
        let s2 = SessionStore::new(&dir);
        s2.save("w1", json!({"only": true}));
        s2.closed("w1", true);
        assert_eq!(SessionStore::new(&dir).load(), vec![json!({"only": true})]);
        std::fs::write(dir.join(FILE_NAME), "not json").unwrap();
        assert!(SessionStore::new(&dir).load().is_empty());
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn session_v1_migrates_to_v2_and_clamps_bounds_to_monitors() {
        let v1 = json!({
            "version": 1,
            "activeTab": 0,
            "tabs": [{"root": {"type": "leaf", "id": "p1"}, "active": "p1"}],
            "panes": {"p1": {"profile": "zsh", "cwd": "/tmp"}}
        });
        assert_eq!(parse_window_bounds(&v1), None);
        let migrated = migrate_v1_to_v2(v1);
        assert_eq!(migrated["version"], 2);
        assert_eq!(migrated["sidebar"]["width"], 260);
        assert_eq!(migrated["sidebar"]["open"], false);

        let v2 = json!({
            "version": 2,
            "bounds": { "x": 3200.0, "y": 400.0, "width": 1200.0, "height": 800.0, "maximized": true, "fullscreen": false },
            "sidebar": { "open": true, "pinnedRoot": "/repo", "width": 300 }
        });
        let parsed = parse_window_bounds(&v2).unwrap();
        assert!(parsed.maximized);
        assert!(!parsed.fullscreen);

        // Disconnected second monitor clamps cleanly onto primary 1440x900 monitor.
        let clamped = clamp_bounds_to_monitors(parsed, &[MonitorRect { x: 0.0, y: 25.0, width: 1440.0, height: 875.0 }]);
        assert_eq!(clamped.x, 240.0);
        assert_eq!(clamped.y, 100.0);
        assert_eq!(clamped.width, 1200.0);
        assert_eq!(clamped.height, 800.0);
        assert!(clamped.maximized);

        // Bogus Windows minimized (-32000) coords are rejected.
        let minimized = json!({ "bounds": { "x": -32000.0, "y": -32000.0, "width": 160.0, "height": 28.0 } });
        assert_eq!(parse_window_bounds(&minimized), None);
    }
}
