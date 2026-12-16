//! The self-test's window on macOS (D55: no focus): it is really on screen, and draws as a window a
//! person looks at does, but stays behind every window of every other app and never becomes the key
//! window. Compiled only with the Cargo feature `ks-selftest` (`shared/src-tauri/src/selftest/mod.rs`).
//!
//! The app is never activated: tao asks for it at every launch, whatever it is told (its "do not ignore
//! other apps" has meant nothing since macOS 14), so [`stay_behind`] takes the request away and the app
//! starts as one that cannot be activated. [`is_active`] is the check on all of it.

use objc2::ffi::class_replaceMethod;
use objc2::runtime::{AnyClass, AnyObject, Bool, Imp, Sel};
use objc2::{msg_send, sel};
use objc2_foundation::NSString;
use tauri::utils::config::BackgroundThrottlingPolicy;
use tauri::{Manager, WebviewWindow, WebviewWindowBuilder, Wry};

/// One below `NSNormalWindowLevel`: ordering the window to the front of its level (Tauri's `show`) still
/// leaves it behind every normal window.
const BEHIND: isize = -1;

/// Made hidden and unable to take the focus, then ordered to the back by [`order_back`]. Incognito: the
/// web view leaves nothing in the DEV app's data folder.
pub fn window_builder<'a, M: Manager<Wry>>(b: WebviewWindowBuilder<'a, Wry, M>) -> WebviewWindowBuilder<'a, Wry, M> {
    b.visible(false).focused(false).focusable(false).incognito(true).background_throttling(BackgroundThrottlingPolicy::Disabled)
}

/// Puts the window on screen behind all others, and keeps its page drawing although it is covered.
pub fn order_back(win: &WebviewWindow) -> tauri::Result<()> {
    win.with_webview(|w| {
        // SAFETY: both pointers are live objects of this window, and this closure runs on the main
        // thread. The last call is WebKit's own switch for "a covered window stops drawing"; it is
        // private, so it is asked for first.
        unsafe {
            let (window, webview) = (&*w.ns_window().cast::<AnyObject>(), &*w.inner().cast::<AnyObject>());
            let _: () = msg_send![window, setLevel: BEHIND];
            // A click on a part of it that can be seen goes to what is behind it, and activates nothing.
            let _: () = msg_send![window, setIgnoresMouseEvents: true];
            let _: () = msg_send![window, orderBack: std::ptr::null::<AnyObject>()];
            let occlusion = sel!(_setWindowOcclusionDetectionEnabled:);
            if msg_send![webview, respondsToSelector: occlusion] {
                let _: () = msg_send![webview, _setWindowOcclusionDetectionEnabled: false];
            }
        }
    })
}

/// Keeps macOS from napping an app nobody looks at, for as long as the process lives.
pub fn keep_running() {
    const USER_INITIATED_ALLOWING_IDLE_SLEEP: u64 = 0x00FF_FFFF & !(1 << 20);
    let Some(class) = AnyClass::get(c"NSProcessInfo") else { return };
    // SAFETY: plain Foundation calls; the returned activity is kept for the life of the process.
    unsafe {
        let info: *mut AnyObject = msg_send![class, processInfo];
        let activity: *mut AnyObject = msg_send![info, beginActivityWithOptions: USER_INITIATED_ALLOWING_IDLE_SLEEP, reason: &*NSString::from_str("self-test")];
        let _: *mut AnyObject = msg_send![activity, retain];
    }
}

extern "C-unwind" fn no_activate(_: *mut AnyObject, _: Sel) {}
extern "C-unwind" fn no_activate_ignoring(_: *mut AnyObject, _: Sel, _: Bool) {}

/// Between `build` and `run`, on the main thread: this process can no longer ask to be in front, and it
/// launches as an app that cannot be (tao's policy is set to the same in `run()`).
pub fn stay_behind() {
    const PROHIBITED: isize = 2;
    let Some(class) = AnyClass::get(c"NSApplication") else { return };
    // SAFETY: both functions have the signatures of the methods they replace (`-activate`, `v@:`;
    // `-activateIgnoringOtherApps:`, `v@:B`), and the app object exists: tao made it in `build`.
    unsafe {
        let class_ptr = std::ptr::from_ref(class).cast_mut();
        let plain: extern "C-unwind" fn(*mut AnyObject, Sel) = no_activate;
        let ignoring: extern "C-unwind" fn(*mut AnyObject, Sel, Bool) = no_activate_ignoring;
        class_replaceMethod(class_ptr, sel!(activate), std::mem::transmute::<_, Imp>(plain), c"v@:".as_ptr());
        class_replaceMethod(class_ptr, sel!(activateIgnoringOtherApps:), std::mem::transmute::<_, Imp>(ignoring), c"v@:B".as_ptr());
        let app: *mut AnyObject = msg_send![class, sharedApplication];
        let _: Bool = msg_send![app, setActivationPolicy: PROHIBITED];
    }
}

/// Whether this app is the one in front. Any thread may ask.
pub fn is_active() -> bool {
    let Some(class) = AnyClass::get(c"NSRunningApplication") else { return false };
    // SAFETY: a plain AppKit question, allowed on every thread.
    unsafe {
        let me: *mut AnyObject = msg_send![class, currentApplication];
        msg_send![me, isActive]
    }
}
