//! THE GESTURE GATE. A link leaves for the person's browser only as the webview's own new-window
//! request, and only when the webview itself counted a click or a key press of the person's behind
//! it. Nothing is minted for the page (a script in it could read a token); each engine marks a
//! request itself, and counts an assistive press as the person's:
//!
//!  · WebKitGTK: `is_user_gesture()` on the request's navigation action, read in the `create`
//!    signal. WebKit sets it while it handles a trusted pointer, key or AT-SPI press, and carries
//!    it through that event's own timers and promises for under about a second.
//!    `javascript-can-open-windows-automatically` is pinned off (its default), so a script's popup
//!    never reaches the signal.
//!  · WKWebView (macOS): the same WebKit flag, with no public reader per request. With
//!    `javaScriptCanOpenWindowsAutomatically` off (macOS defaults it on; the main window is built
//!    with it off) WebKit asks about a new window only during a gesture, so the preference, read
//!    live at each request, is the activation, and on is a script's. `link_gate_macos.rs` answers
//!    a new window (an action with no target frame) in front of wry's delegate, which keeps every
//!    other navigation; tauri's `window.open` door is `engine::on_new_window`.
//!  · WebView2 (Windows): `IsUserInitiated` on `NewWindowRequested`, Chromium's transient
//!    activation (about 5 s, one popup per activation).
//!
//! Every request goes through `engine::route_and_deliver` and is denied: no second window exists.
//! Arming is asynchronous; until it lands, and if it never does, no link opens. WebKitGTK raises
//! no window without a `create` handler, wry's own WebView2 handler denies, and on macOS wry's
//! delegate hands the request to the navigation lock, which refuses it. A failure to arm is one
//! log line.
//!
//! The same per-window hook holds each engine's context menu: a right-click inside a letter's frame,
//! which runs no script, gets the page's own menu instead of the engine's (`letter_menu.rs`).

use crate::engine::Activation;

#[cfg(target_os = "macos")]
#[path = "link_gate_macos.rs"]
mod macos;
#[cfg(target_os = "macos")]
pub use macos::{configuration, opener_activation};

/// The request's own mark, where the engine has one (WebKitGTK's `is_user_gesture`, WebView2's
/// `IsUserInitiated`).
#[cfg_attr(target_os = "macos", allow(dead_code))]
pub fn activation_of(user_gesture: bool) -> Activation {
    Activation::of(user_gesture)
}

/// WKWebView's answer: with `javaScriptCanOpenWindowsAutomatically` off a request comes only from
/// a gesture; on, any script could have raised it, so it is a script's.
#[cfg_attr(not(target_os = "macos"), allow(dead_code))]
pub fn of_popup_policy(can_open_automatically: bool) -> Activation {
    Activation::of(!can_open_automatically)
}

/// The line a failure to arm writes, in the shell's JSON shape.
pub fn unarmed_line(reason: &str) -> String {
    format!("{{\"service\":\"shell\",\"event\":\"link_gate\",\"armed\":false,\"reason\":\"{reason}\"}}")
}

fn unarmed(reason: &str) {
    crate::engine::log_json_line(&unarmed_line(reason));
}

/// Arm the main window's gate, once, from `menu.rs` after the window is built.
pub fn arm<R: tauri::Runtime>(app: &tauri::AppHandle<R>) {
    use tauri::Manager;
    let Some(window) = app.get_webview_window("main") else {
        unarmed("no_window");
        return;
    };
    arm_window(&window);
}

pub fn arm_window<R: tauri::Runtime>(window: &tauri::WebviewWindow<R>) {
    use tauri::Manager;
    let handle = window.app_handle().clone();
    let label = window.label().to_owned();
    if window.with_webview(move |platform| hook(&platform, handle, label)).is_err() {
        unarmed("no_webview");
    }
}

/// WebKitGTK: pin the preference, then route every `create` and answer it with no view. A context
/// menu goes to the page where the click was a letter's (`letter_menu.rs`), else it is filtered.
#[cfg(target_os = "linux")]
fn hook<R: tauri::Runtime>(platform: &tauri::webview::PlatformWebview, app: tauri::AppHandle<R>, label: String) {
    use webkit2gtk::{ContextMenuExt, ContextMenuItemExt, HitTestResultExt, SettingsExt, URIRequestExt, WebViewExt};
    let view = platform.inner();
    match WebViewExt::settings(&view) {
        Some(settings) => settings.set_javascript_can_open_windows_automatically(false),
        None => unarmed("no_settings"),
    }
    let app_menu = app.clone();
    view.connect_context_menu(move |view, menu, event, hit| {
        let under = crate::letter_menu::Under {
            editable: hit.context_is_editable(),
            selection: hit.context_is_selection(),
            main_frame: None,
        };
        // The menu key opens it with no pointer: the page finds the letter that holds the focus.
        let at = event.coords().and_then(|(x, y)| crate::letter_menu::css_point(x, y, view.zoom_level()));
        if crate::letter_menu::ask(&app_menu, &label, under, at) {
            return true;
        }
        for item in menu.items() {
            if !crate::menu::keep_context_item(item.stock_action()) {
                menu.remove(&item);
            }
        }
        menu.n_items() == 0
    });
    view.connect_create(move |_, action| {
        if let Some(url) = action.request().and_then(|request| request.uri()) {
            crate::engine::route_and_deliver(&app, url.as_str(), activation_of(action.is_user_gesture()));
        }
        None
    });
}

/// WebView2: a second `NewWindowRequested` handler, after wry's, which has already denied the
/// window; this one reads the address and the activation, routes, and stays denied.
#[cfg(target_os = "windows")]
fn hook<R: tauri::Runtime>(platform: &tauri::webview::PlatformWebview, app: tauri::AppHandle<R>, label: String) {
    if let Err(reason) = letter_menu_hook(platform, app.clone(), label) {
        unarmed(reason);
    }
    let handler = webview2_com::NewWindowRequestedEventHandler::create(Box::new(move |_, args| {
        let Some(args) = args else { return Ok(()) };
        let mut uri = Default::default();
        unsafe { args.Uri(&mut uri)? };
        let url = webview2_com::take_pwstr(uri);
        let mut by_person = Default::default();
        unsafe { args.IsUserInitiated(&mut by_person)? };
        crate::engine::route_and_deliver(&app, &url, activation_of(by_person.as_bool()));
        unsafe { args.SetHandled(true) }
    }));
    let mut token = 0i64;
    let registered = unsafe {
        platform.controller().CoreWebView2().and_then(|core| core.add_NewWindowRequested(&handler, &mut token))
    };
    if registered.is_err() {
        unarmed("no_new_window_handler");
    }
}

/// WebView2 names the frame a context menu is for: a letter's (no main frame) is the page's
/// (`letter_menu.rs`), and handled, so WebView2 opens none of its own. Its point is in the
/// controller's pixels: divided by the display scale and the zoom.
#[cfg(target_os = "windows")]
fn letter_menu_hook<R: tauri::Runtime>(
    platform: &tauri::webview::PlatformWebview,
    app: tauri::AppHandle<R>,
    label: String,
) -> Result<(), &'static str> {
    use webview2_com::Microsoft::Web::WebView2::Win32::{ICoreWebView2Controller3, ICoreWebView2_11};
    use windows_core::Interface;
    let controller = platform.controller();
    let core = unsafe { controller.CoreWebView2() }.map_err(|_| "no_core_webview")?;
    let core = core.cast::<ICoreWebView2_11>().map_err(|_| "no_context_menu_event")?;
    let handler = webview2_com::ContextMenuRequestedEventHandler::create(Box::new(move |_, args| {
        let Some(args) = args else { return Ok(()) };
        let target = unsafe { args.ContextMenuTarget()? };
        let mut main = Default::default();
        unsafe { target.IsRequestedForMainFrame(&mut main)? };
        let mut editable = Default::default();
        unsafe { target.IsEditable(&mut editable)? };
        let mut selection = Default::default();
        unsafe { target.HasSelection(&mut selection)? };
        let under = crate::letter_menu::Under {
            editable: editable.as_bool(),
            selection: selection.as_bool(),
            main_frame: Some(main.as_bool()),
        };
        let mut at = Default::default();
        unsafe { args.Location(&mut at)? };
        let mut zoom = 1.0f64;
        unsafe { controller.ZoomFactor(&mut zoom)? };
        let mut raster = 1.0f64;
        if let Ok(scaled) = controller.cast::<ICoreWebView2Controller3>() {
            unsafe { scaled.RasterizationScale(&mut raster)? };
        }
        let at = crate::letter_menu::css_point(f64::from(at.x), f64::from(at.y), zoom * raster);
        if crate::letter_menu::ask(&app, &label, under, at) {
            unsafe { args.SetHandled(true)? };
        }
        Ok(())
    }));
    let mut token = 0i64;
    unsafe { core.add_ContextMenuRequested(&handler, &mut token) }.map_err(|_| "no_context_menu_handler")
}

/// WKWebView: the gate in front of wry's navigation delegate, and the context menu's question to the
/// page (`link_gate_macos.rs`).
#[cfg(target_os = "macos")]
fn hook<R: tauri::Runtime>(platform: &tauri::webview::PlatformWebview, app: tauri::AppHandle<R>, label: String) {
    let app_menu = app.clone();
    let ask: macos::Ask = Box::new(move |under, at| crate::letter_menu::ask(&app_menu, &label, under, at));
    let route: macos::Route = Box::new(move |url, activation| {
        crate::engine::route_and_deliver(&app, url, activation);
    });
    if let Err(reason) = macos::install(platform.inner(), route, ask) {
        unarmed(reason);
    }
}

/// No gate is written for any other webview, so no link opens there.
#[cfg(not(any(target_os = "linux", target_os = "windows", target_os = "macos")))]
fn hook<R: tauri::Runtime>(_platform: &tauri::webview::PlatformWebview, _app: tauri::AppHandle<R>, _label: String) {
    unarmed("unsupported_platform");
}

#[cfg(test)]
#[path = "link_gate_tests.rs"]
mod tests;
