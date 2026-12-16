//! Windows-only code (specs/plan-per-platform.md, 2.2), compiled into the app's crate from
//! `shared/src-tauri/src/lib.rs`. Code both systems share stays in `shared/`.
//!
//! - The window look: no system title bar; the interface draws the tabs and the minimise,
//!   maximise and close buttons in one bar.
//! - The running-program check (ConPTY does not report one): the shell's child processes.
//! - The taskbar jump list (New window, each profile), administrator profiles, Narrator and
//!   NVDA detection, the acrylic blur.

use std::collections::HashMap;
use std::sync::{Mutex, OnceLock};

use tauri::utils::{WindowEffect, config::WindowEffectsConfig};
use tauri::{WebviewWindow, WebviewWindowBuilder, Wry};
use windows::Win32::Foundation::{CloseHandle, HWND, LPARAM, LRESULT, POINT, PROPERTYKEY, RECT, WPARAM};
use windows::Win32::Graphics::Gdi::ScreenToClient;
use windows::Win32::System::Com::StructuredStorage::PROPVARIANT;
use windows::Win32::System::Com::{CLSCTX_INPROC_SERVER, COINIT_APARTMENTTHREADED, CoCreateInstance, CoInitializeEx, CoTaskMemAlloc, CoUninitialize};
use windows::Win32::System::Diagnostics::ToolHelp::{CreateToolhelp32Snapshot, PROCESSENTRY32W, Process32FirstW, Process32NextW, TH32CS_SNAPPROCESS};
use windows::Win32::System::Variant::VT_LPWSTR;
use windows::Win32::UI::HiDpi::{GetDpiForWindow, GetSystemMetricsForDpi};
use windows::Win32::UI::Shell::Common::{IObjectArray, IObjectCollection};
use windows::Win32::UI::Shell::PropertiesSystem::IPropertyStore;
use windows::Win32::UI::Shell::{DefSubclassProc, DestinationList, EnumerableObjectCollection, ICustomDestinationList, IShellLinkW, RemoveWindowSubclass, SetWindowSubclass, ShellExecuteW, ShellLink};
use windows::Win32::UI::WindowsAndMessaging::{EnumChildWindows, GetClientRect, HTCLIENT, HTMAXBUTTON, HTTRANSPARENT, IsZoomed, PostMessageW, SC_MAXIMIZE, SC_RESTORE, SM_CYFRAME, SPI_GETSCREENREADER, SW_SHOWNORMAL, SYSTEM_PARAMETERS_INFO_UPDATE_FLAGS, SystemParametersInfoW, WM_DESTROY, WM_NCHITTEST, WM_NCLBUTTONDOWN, WM_NCLBUTTONUP, WM_PARENTNOTIFY, WM_SIZE, WM_SYSCOMMAND};
use windows::core::{BOOL, GUID, HSTRING, Interface, PWSTR, w};

/// The window's Windows look: no system title bar; the interface draws the tabs and the
/// minimise, maximise and close buttons in one bar. The shadow keeps the resize borders.
pub fn window_builder<'a, M: tauri::Manager<Wry>>(b: WebviewWindowBuilder<'a, Wry, M>) -> WebviewWindowBuilder<'a, Wry, M> {
    b.decorations(false).shadow(true)
}

// ----- Windows 11 Snap Layouts (WM_NCHITTEST for custom maximize button) -----

const PARENT_SUBCLASS_ID: usize = 0x4B53_4631;
const CHILD_SUBCLASS_ID: usize = 0x4B53_4632;

static MAX_BTN_RECTS: OnceLock<Mutex<HashMap<isize, [f64; 4]>>> = OnceLock::new();

fn max_btn_rects() -> &'static Mutex<HashMap<isize, [f64; 4]>> {
    MAX_BTN_RECTS.get_or_init(|| Mutex::new(HashMap::new()))
}

/// Computes the physical client-space `[left, top, right, bottom]` hit-test box of the
/// custom maximize button, preferring the DOM-reported rect when valid and falling back
/// to the 3×46 px right-aligned caption strip geometry.
pub fn maximize_button_rect(client_width: i32, dpi: u32, top_border: i32, custom_logical: Option<[f64; 4]>) -> [i32; 4] {
    let scale = (dpi.max(96) as f64) / 96.0;
    let min_top = top_border.max(0);
    if let Some([l, t, r, b]) = custom_logical {
        let left = (l * scale).round() as i32;
        let top = ((t * scale).round() as i32).max(min_top);
        let right = (r * scale).round() as i32;
        let bottom = (b * scale).round() as i32;
        if right > left && bottom > top {
            return [left, top, right, bottom];
        }
    }
    let btn_w = (46.0 * scale).round() as i32;
    let btn_h = (38.0 * scale).round() as i32;
    [client_width - 2 * btn_w, min_top, client_width - btn_w, btn_h]
}

/// Returns true when `(client_x, client_y)` lies inside `rect` (`[left, top, right, bottom)`).
pub fn hit_test_max_button(client_x: i32, client_y: i32, rect: [i32; 4]) -> bool {
    client_x >= rect[0] && client_x < rect[2] && client_y >= rect[1] && client_y < rect[3]
}

unsafe fn point_in_max_button(parent: HWND, client_x: i32, client_y: i32) -> bool {
    let mut rc = RECT::default();
    // SAFETY: `parent` is a live top-level HWND and `rc` is stack-allocated.
    if unsafe { GetClientRect(parent, &mut rc) }.is_err() {
        return false;
    }
    // SAFETY: `parent` is a valid HWND.
    let dpi = unsafe { GetDpiForWindow(parent) };
    // SAFETY: `parent` is a valid HWND.
    let zoomed = unsafe { IsZoomed(parent) }.as_bool();
    let top_border = if zoomed {
        0
    } else {
        // SAFETY: SM_CYFRAME is a valid system metric index with DPI >= 96.
        unsafe { GetSystemMetricsForDpi(SM_CYFRAME, dpi.max(96)) }
    };
    let custom = max_btn_rects().lock().ok().and_then(|m| m.get(&(parent.0 as isize)).copied());
    let rect = maximize_button_rect(rc.right - rc.left, dpi, top_border, custom);
    hit_test_max_button(client_x, client_y, rect)
}

fn screen_lparam_to_client(hwnd: HWND, lparam: LPARAM) -> Option<POINT> {
    let x = (lparam.0 & 0xFFFF) as i16 as i32;
    let y = ((lparam.0 >> 16) & 0xFFFF) as i16 as i32;
    let mut pt = POINT { x, y };
    // SAFETY: `hwnd` is live and `pt` is a valid mutable stack point.
    if unsafe { ScreenToClient(hwnd, &mut pt) }.as_bool() {
        Some(pt)
    } else {
        None
    }
}

unsafe extern "system" fn hook_child_enum(child: HWND, lparam: LPARAM) -> BOOL {
    // SAFETY: `child` is enumerated by Win32; `lparam` encodes the parent HWND pointer.
    let _ = unsafe { SetWindowSubclass(child, Some(child_nchittest_proc), CHILD_SUBCLASS_ID, lparam.0 as usize) };
    BOOL(1)
}

unsafe extern "system" fn child_nchittest_proc(
    hwnd: HWND,
    msg: u32,
    wparam: WPARAM,
    lparam: LPARAM,
    _uid: usize,
    dwrefdata: usize,
) -> LRESULT {
    match msg {
        WM_NCHITTEST => {
            let parent = HWND(dwrefdata as *mut core::ffi::c_void);
            if !parent.is_invalid()
                && let Some(pt) = screen_lparam_to_client(parent, lparam)
                // SAFETY: `parent` is the owning top-level HWND stored when subclassing.
                && unsafe { point_in_max_button(parent, pt.x, pt.y) }
            {
                return LRESULT(HTTRANSPARENT as isize);
            }
        }
        WM_DESTROY => {
            // SAFETY: matches the SetWindowSubclass call in `hook_child_enum`.
            let _ = unsafe { RemoveWindowSubclass(hwnd, Some(child_nchittest_proc), CHILD_SUBCLASS_ID) };
        }
        _ => {}
    }
    // SAFETY: forwards unhandled messages to the previous subclass procedure.
    unsafe { DefSubclassProc(hwnd, msg, wparam, lparam) }
}

unsafe extern "system" fn parent_nchittest_proc(
    hwnd: HWND,
    msg: u32,
    wparam: WPARAM,
    lparam: LPARAM,
    _uid: usize,
    _dwrefdata: usize,
) -> LRESULT {
    match msg {
        WM_NCHITTEST => {
            // SAFETY: delegates to tao's handler first so resize borders (HTTOP) stay intact.
            let res = unsafe { DefSubclassProc(hwnd, msg, wparam, lparam) };
            if res.0 == HTCLIENT as isize
                && let Some(pt) = screen_lparam_to_client(hwnd, lparam)
                // SAFETY: `hwnd` is the active top-level window.
                && unsafe { point_in_max_button(hwnd, pt.x, pt.y) }
            {
                return LRESULT(HTMAXBUTTON as isize);
            }
            return res;
        }
        WM_NCLBUTTONDOWN if wparam.0 == HTMAXBUTTON as usize => {
            return LRESULT(0);
        }
        WM_NCLBUTTONUP if wparam.0 == HTMAXBUTTON as usize => {
            if let Some(pt) = screen_lparam_to_client(hwnd, lparam)
                // SAFETY: `hwnd` is the active top-level window.
                && unsafe { point_in_max_button(hwnd, pt.x, pt.y) }
            {
                // SAFETY: `hwnd` is a valid window handle.
                let cmd = if unsafe { IsZoomed(hwnd) }.as_bool() { SC_RESTORE } else { SC_MAXIMIZE };
                // SAFETY: posts standard SC_MAXIMIZE / SC_RESTORE system command to `hwnd`.
                let _ = unsafe { PostMessageW(Some(hwnd), WM_SYSCOMMAND, WPARAM(cmd as usize), lparam) };
            }
            return LRESULT(0);
        }
        WM_PARENTNOTIFY | WM_SIZE => {
            // SAFETY: attaches child hit-test subclass to any newly created WebView2 host windows.
            let _ = unsafe { EnumChildWindows(Some(hwnd), Some(hook_child_enum), LPARAM(hwnd.0 as isize)) };
        }
        WM_DESTROY => {
            if let Ok(mut m) = max_btn_rects().lock() {
                m.remove(&(hwnd.0 as isize));
            }
            // SAFETY: removes this subclass on window destruction.
            let _ = unsafe { RemoveWindowSubclass(hwnd, Some(parent_nchittest_proc), PARENT_SUBCLASS_ID) };
        }
        _ => {}
    }
    // SAFETY: forwards all other messages cleanly to the next subclass handler.
    unsafe { DefSubclassProc(hwnd, msg, wparam, lparam) }
}

/// Installs native `WM_NCHITTEST` subclassing on the window and WebView2 child windows so
/// hovering the custom maximize button triggers Windows 11 Snap Layouts.
pub fn install_window_hooks(win: &WebviewWindow) {
    let w = win.clone();
    let _ = win.run_on_main_thread(move || {
        let Ok(parent) = w.hwnd() else { return };
        // SAFETY: runs on the UI thread owning `parent`; subclass removes itself on WM_DESTROY.
        unsafe {
            let _ = SetWindowSubclass(parent, Some(parent_nchittest_proc), PARENT_SUBCLASS_ID, 0);
            let _ = EnumChildWindows(Some(parent), Some(hook_child_enum), LPARAM(parent.0 as isize));
        }
    });
    let w2 = win.clone();
    let _ = win.with_webview(move |_| {
        let Ok(parent) = w2.hwnd() else { return };
        // SAFETY: WebView2 child HWNDs exist once `with_webview` runs on the UI thread.
        unsafe {
            let _ = EnumChildWindows(Some(parent), Some(hook_child_enum), LPARAM(parent.0 as isize));
        }
    });
}

/// Updates the cached logical maximize button rect reported by `TabBar.tsx` and ensures
/// lazily created WebView2 child HWNDs are subclassed.
pub fn set_max_button_rect(win: &WebviewWindow, left: f64, top: f64, right: f64, bottom: f64) {
    let Ok(parent) = win.hwnd() else { return };
    if left.is_finite() && top.is_finite() && right.is_finite() && bottom.is_finite() && right > left && bottom > top
        && let Ok(mut m) = max_btn_rects().lock()
    {
        m.insert(parent.0 as isize, [left, top, right, bottom]);
    }
    let w = win.clone();
    let _ = win.run_on_main_thread(move || {
        let Ok(p) = w.hwnd() else { return };
        // SAFETY: runs on the UI thread owning `p`.
        unsafe {
            let _ = EnumChildWindows(Some(p), Some(hook_child_enum), LPARAM(p.0 as isize));
        }
    });
}

/// The blur behind a translucent terminal.
pub fn blur_effects() -> WindowEffectsConfig {
    WindowEffectsConfig { effects: vec![WindowEffect::Acrylic], ..Default::default() }
}

// ----- Running-program check -----

/// Console helpers that run beside a shell without being a program the user started.
const HELPERS: [&str; 4] = ["conhost.exe", "openconsole.exe", "wslhost.exe", "wsl.exe"];

/// Whether the shell with this process id has a child process the user started (a build,
/// an editor, ssh), so closing its pane would stop it.
pub fn has_running_children(pid: u32) -> bool {
    children_of(pid).iter().any(|name| !HELPERS.contains(&name.to_ascii_lowercase().as_str()))
}

fn children_of(pid: u32) -> Vec<String> {
    let mut out = Vec::new();
    // SAFETY: a process snapshot, walked with a correctly sized entry and closed at the end.
    unsafe {
        let Ok(snap) = CreateToolhelp32Snapshot(TH32CS_SNAPPROCESS, 0) else { return out };
        let mut e = PROCESSENTRY32W { dwSize: std::mem::size_of::<PROCESSENTRY32W>() as u32, ..Default::default() };
        let mut ok = Process32FirstW(snap, &mut e).is_ok();
        while ok {
            if e.th32ParentProcessID == pid && e.th32ProcessID != pid {
                let len = e.szExeFile.iter().position(|&c| c == 0).unwrap_or(e.szExeFile.len());
                out.push(String::from_utf16_lossy(&e.szExeFile[..len]));
            }
            ok = Process32NextW(snap, &mut e).is_ok();
        }
        let _ = CloseHandle(snap);
    }
    out
}

// ----- Jump list -----

/// `PKEY_Title`, the text a jump-list task shows.
const PKEY_TITLE: PROPERTYKEY = PROPERTYKEY { fmtid: GUID::from_u128(0xf29f85e0_4ff9_1068_ab91_08002b27b3d9), pid: 2 };

static JUMP_LIST: Mutex<String> = Mutex::new(String::new());

/// The taskbar jump list: "New window", then each profile (at most ten). Runs COM on a
/// thread of its own; a failure is only logged.
pub fn update_jump_list(profiles: &[(String, String)], new_window: &str) {
    let Ok(exe) = std::env::current_exe() else { return };
    let exe = exe.to_string_lossy().into_owned();
    let profiles: Vec<(String, String)> = profiles.iter().take(10).cloned().collect();
    let new_window = if new_window.is_empty() { "New window".to_string() } else { new_window.to_string() };
    std::thread::spawn(move || {
        // SAFETY: COM is initialised on this thread for the calls below and released after.
        let result = unsafe {
            let _ = CoInitializeEx(None, COINIT_APARTMENTTHREADED);
            let r = build_jump_list(&exe, &profiles, &new_window);
            CoUninitialize();
            r
        };
        let status = match result {
            Ok(()) => format!("ok:{}", profiles.len() + 1),
            Err(e) => {
                eprintln!("jump list: {e}");
                format!("error:{e}")
            }
        };
        if let Ok(mut s) = JUMP_LIST.lock() {
            *s = status;
        }
    });
}

unsafe fn build_jump_list(exe: &str, profiles: &[(String, String)], new_window: &str) -> windows::core::Result<()> {
    unsafe {
        let list: ICustomDestinationList = CoCreateInstance(&DestinationList, None, CLSCTX_INPROC_SERVER)?;
        let mut slots = 0u32;
        let _removed: IObjectArray = list.BeginList(&mut slots)?;
        let tasks: IObjectCollection = CoCreateInstance(&EnumerableObjectCollection, None, CLSCTX_INPROC_SERVER)?;
        tasks.AddObject(&shell_link(exe, "--new-window", new_window)?)?;
        for (id, name) in profiles {
            tasks.AddObject(&shell_link(exe, &format!("-p \"{}\"", id.replace('"', "")), name)?)?;
        }
        let array: IObjectArray = tasks.cast()?;
        list.AddUserTasks(&array)?;
        list.CommitList()
    }
}

unsafe fn shell_link(exe: &str, args: &str, title: &str) -> windows::core::Result<IShellLinkW> {
    unsafe {
        let link: IShellLinkW = CoCreateInstance(&ShellLink, None, CLSCTX_INPROC_SERVER)?;
        link.SetPath(&HSTRING::from(exe))?;
        link.SetArguments(&HSTRING::from(args))?;
        link.SetIconLocation(&HSTRING::from(exe), 0)?;
        let store: IPropertyStore = link.cast()?;
        // The title as a VT_LPWSTR PROPVARIANT. Its string must come from CoTaskMemAlloc:
        // dropping a PROPVARIANT calls PropVariantClear, which frees it with CoTaskMemFree
        // (a Rust-owned buffer here corrupted the heap).
        let wide: Vec<u16> = title.encode_utf16().chain(std::iter::once(0)).collect();
        let buf = CoTaskMemAlloc(wide.len() * std::mem::size_of::<u16>()) as *mut u16;
        if buf.is_null() {
            return Err(windows::core::Error::from(windows::Win32::Foundation::E_OUTOFMEMORY));
        }
        std::ptr::copy_nonoverlapping(wide.as_ptr(), buf, wide.len());
        let mut value = PROPVARIANT::default();
        (*value.Anonymous.Anonymous).vt = VT_LPWSTR;
        (*value.Anonymous.Anonymous).Anonymous.pwszVal = PWSTR(buf);
        store.SetValue(&PKEY_TITLE, &value)?;
        store.Commit()?;
        Ok(link)
    }
}

// ----- Administrator profiles -----

/// Starts an elevated copy of the app for a profile marked "Run as administrator" (one
/// window cannot mix elevated and normal programs). Windows asks the user first (UAC).
pub fn run_elevated(profile: &str) -> bool {
    let Ok(exe) = std::env::current_exe() else { return false };
    let args = HSTRING::from(format!("-p \"{}\" --elevated", profile.replace('"', "")));
    // SAFETY: ShellExecuteW with valid wide strings; a result above 32 means success.
    let r = unsafe { ShellExecuteW(None, w!("runas"), &HSTRING::from(exe.as_os_str()), &args, None, SW_SHOWNORMAL) };
    r.0 as isize > 32
}

/// Whether this copy was started elevated by `run_elevated`.
pub fn is_elevated_copy() -> bool {
    std::env::args().any(|a| a == "--elevated")
}

// ----- Narrator, NVDA -----

/// Whether a screen reader runs (Narrator, NVDA, JAWS set this system flag).
pub fn screen_reader_active() -> bool {
    let mut on = windows::core::BOOL(0);
    // SAFETY: SPI_GETSCREENREADER writes one BOOL.
    let r = unsafe { SystemParametersInfoW(SPI_GETSCREENREADER, 0, Some(&mut on as *mut _ as *mut core::ffi::c_void), SYSTEM_PARAMETERS_INFO_UPDATE_FLAGS(0)) };
    r.is_ok() && on.as_bool()
}

/// Moves one file or folder to the Recycle Bin (`SHFileOperationW` with `FOF_ALLOWUNDO`). If the item
/// is too big for the bin, Windows asks (`FOF_WANTNUKEWARNING`) instead of deleting it for good, and a
/// refusal comes back as an error. There is no other way that deletes.
pub fn trash_item(path: &std::path::Path) -> Result<(), crate::msg::Msg> {
    use windows::Win32::UI::Shell::{FO_DELETE, SHFILEOPSTRUCTW, SHFileOperationW};
    use windows::core::PCWSTR;
    // The shell does not take the `\\?\` and `\\?\UNC\` prefixes that `canonicalize` adds (FG-022).
    let plain = crate::fs_tree::normalize_fs_path(&path.to_string_lossy());
    let mut from: Vec<u16> = plain.encode_utf16().collect();
    from.push(0);
    from.push(0); // the list ends with an extra NUL
    // FOF_SILENT (4) | FOF_NOCONFIRMATION (16) | FOF_ALLOWUNDO (64) | FOF_NOERRORUI (1024) | FOF_WANTNUKEWARNING (16384)
    let mut op = SHFILEOPSTRUCTW { wFunc: FO_DELETE, pFrom: PCWSTR(from.as_ptr()), fFlags: 4 | 16 | 64 | 1024 | 16384, ..Default::default() };
    // SAFETY: `op` points to a NUL-terminated list that outlives the call.
    let code = unsafe { SHFileOperationW(&mut op) };
    if code != 0 || op.fAnyOperationsAborted.as_bool() {
        return Err(crate::msg!("error.trashFailed", detail = format!("code {code}")));
    }
    Ok(())
}

/// Windows has no per-folder privacy prompts of this kind.
pub fn open_privacy_settings() -> std::io::Result<()> {
    Err(std::io::Error::other("macOS only"))
}

/// Reveals a file or folder selected in File Explorer.
pub fn reveal_in_file_manager(path: &std::path::Path) -> std::io::Result<()> {
    std::process::Command::new("explorer.exe")
        .arg(format!("/select,{}", path.to_string_lossy()))
        .spawn()
        .map(|_| ())
}

/// For the self-test: the jump list was written, and the process list can be read (this
/// app's own process has children: the WebView2 helpers).
#[cfg(feature = "ks-selftest")]
pub fn self_check() -> String {
    let jump = JUMP_LIST.lock().map(|s| s.clone()).unwrap_or_default();
    let own = children_of(std::process::id()).len();
    format!("jumplist={} processList={}", if jump.is_empty() { "pending" } else { &jump }, if own > 0 { "ok" } else { "empty" })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn maximize_button_hit_test_tracks_dpi_and_top_border() {
        // Fallback 100% DPI (96), 1100 px wide, 4 px top resize border -> [1008, 4, 1054, 38]
        let r = maximize_button_rect(1100, 96, 4, None);
        assert_eq!(r, [1008, 4, 1054, 38]);
        assert!(!hit_test_max_button(1020, 2, r)); // top resize edge stays HTTOP
        assert!(hit_test_max_button(1020, 18, r));
        assert!(!hit_test_max_button(1060, 18, r)); // close button

        // 150% DPI (144) with DOM rect reported in logical pixels
        let r_hidpi = maximize_button_rect(1650, 144, 6, Some([1008.0, 0.0, 1054.0, 38.0]));
        assert_eq!(r_hidpi, [1512, 6, 1581, 57]);
        assert!(hit_test_max_button(1550, 24, r_hidpi));
    }
}
