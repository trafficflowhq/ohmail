//! The macOS half of the gesture gate (`link_gate.rs`).
//!
//! WKWebView asks its navigation delegate about a new window (an action whose target frame is nil)
//! before it raises one, and with `javaScriptCanOpenWindowsAutomatically` off it asks only during
//! a gesture. wry's delegate hands every action to the navigation lock, so a gate stands in front
//! of it: a new window is routed here, with the live preference as its activation, and cancelled.
//! Every other action, and every other selector wry's delegate answers, goes to it unchanged
//! (`respondsToSelector:` and `forwardingTargetForSelector:`, never a list written out here), so
//! its page-load and pending-script handling keep running.
//!
//! The view's context menu is read here too, as AppKit is about to open it: a right-click inside a
//! letter's frame, which runs no script, asks the page for its own menu and opens none of WebKit's
//! (`letter_menu.rs`); any other keeps only what `menu.rs` keeps.

use std::cell::RefCell;
use std::collections::HashMap;
use std::ffi::c_void;

use block2::Block;
use objc2::rc::Retained;
use objc2::runtime::{AnyObject, NSObject, NSObjectProtocol, ProtocolObject, Sel};
use objc2::{define_class, msg_send, sel, DefinedClass, Encode, Encoding, MainThreadMarker, MainThreadOnly};
use objc2_web_kit::{
    WKNavigationAction, WKNavigationActionPolicy, WKNavigationDelegate, WKWebView, WKWebViewConfiguration,
};

use crate::engine::Activation;

/// What the gate does with a new-window request: the shell's route, without the runtime's type.
pub type Route = Box<dyn Fn(&str, Activation)>;

/// The context menu's question to the page (`letter_menu::ask`), without the runtime's type: `true`
/// when the page took the click and WebKit's menu stays shut.
pub type Ask = Box<dyn Fn(crate::letter_menu::Under, Option<(f64, f64)>) -> bool>;

thread_local! {
    /// Each armed view's question, by the view's address. AppKit calls the menu hook on the main thread.
    static ASKS: RefCell<HashMap<usize, Ask>> = RefCell::new(HashMap::new());
}

/// AppKit's geometry, as `msg_send!` reads it.
#[repr(C)]
#[derive(Clone, Copy)]
struct Point {
    x: f64,
    y: f64,
}

#[repr(C)]
#[derive(Clone, Copy)]
struct Size {
    width: f64,
    height: f64,
}

#[repr(C)]
#[derive(Clone, Copy)]
struct Rect {
    origin: Point,
    size: Size,
}

// SAFETY: the layouts and names of CGPoint, CGSize and CGRect on 64-bit macOS.
unsafe impl Encode for Point {
    const ENCODING: Encoding = Encoding::Struct("CGPoint", &[f64::ENCODING, f64::ENCODING]);
}
unsafe impl Encode for Size {
    const ENCODING: Encoding = Encoding::Struct("CGSize", &[f64::ENCODING, f64::ENCODING]);
}
unsafe impl Encode for Rect {
    const ENCODING: Encoding = Encoding::Struct("CGRect", &[Point::ENCODING, Size::ENCODING]);
}

pub struct GateIvars {
    /// wry's own delegate: every navigation that is not a new window, and every other selector.
    inner: Retained<ProtocolObject<dyn WKNavigationDelegate>>,
    route: Route,
}

define_class!(
    // SAFETY: NSObject has no subclassing requirements, and the gate implements no `Drop`.
    #[unsafe(super(NSObject))]
    #[thread_kind = MainThreadOnly]
    #[ivars = GateIvars]
    struct NewWindowGate;

    impl NewWindowGate {
        /// Its own selectors and wry's: WebKit reads these once, when the delegate is set.
        #[unsafe(method(respondsToSelector:))]
        fn responds_to_selector(&self, selector: Sel) -> bool {
            let own: bool = unsafe { msg_send![super(self), respondsToSelector: selector] };
            own || self.ivars().inner.respondsToSelector(selector)
        }

        /// Whatever the gate does not answer itself goes to wry's delegate as it is.
        #[unsafe(method(forwardingTargetForSelector:))]
        fn forwarding_target_for_selector(&self, selector: Sel) -> *mut AnyObject {
            let inner = &self.ivars().inner;
            if inner.respondsToSelector(selector) {
                Retained::as_ptr(inner).cast::<AnyObject>().cast_mut()
            } else {
                unsafe { msg_send![super(self), forwardingTargetForSelector: selector] }
            }
        }
    }

    unsafe impl NSObjectProtocol for NewWindowGate {}

    unsafe impl WKNavigationDelegate for NewWindowGate {
        #[unsafe(method(webView:decidePolicyForNavigationAction:decisionHandler:))]
        fn decide_policy(
            &self,
            webview: &WKWebView,
            action: &WKNavigationAction,
            handler: &Block<dyn Fn(WKNavigationActionPolicy)>,
        ) {
            // A new window: routed with the live preference as its activation, and never raised.
            if unsafe { action.targetFrame() }.is_none() {
                let url = unsafe { action.request() }.URL().and_then(|url| url.absoluteString());
                if let Some(url) = url {
                    let can_open = unsafe {
                        webview.configuration().preferences().javaScriptCanOpenWindowsAutomatically()
                    };
                    (self.ivars().route)(&url.to_string(), crate::link_gate::of_popup_policy(can_open));
                }
                handler.call((WKNavigationActionPolicy::Cancel,));
                return;
            }
            // Every other navigation is the lock's, through wry's delegate.
            let inner = &self.ivars().inner;
            if inner.respondsToSelector(sel!(webView:decidePolicyForNavigationAction:decisionHandler:)) {
                unsafe { inner.webView_decidePolicyForNavigationAction_decisionHandler(webview, action, handler) };
            } else {
                handler.call((WKNavigationActionPolicy::Cancel,));
            }
        }
    }
);

/// Stand the gate in front of wry's delegate on the main window's webview, on the main thread.
/// It is leaked once: WKWebView holds its delegate weakly, and the window lives as long as the app.
pub fn install(webview: *mut c_void, route: Route, ask: Ask) -> Result<(), &'static str> {
    let mtm = MainThreadMarker::new().ok_or("not_main_thread")?;
    // tauri hands the webview over retained once (`PlatformWebview::inner`); taken back here.
    let webview: Retained<WKWebView> = unsafe { Retained::from_raw(webview.cast()) }.ok_or("no_webview")?;
    filter_context_menu(&webview, ask);
    let inner = unsafe { webview.navigationDelegate() }.ok_or("no_delegate")?;
    let gate = mtm.alloc::<NewWindowGate>().set_ivars(GateIvars { inner, route });
    let gate: Retained<NewWindowGate> = unsafe { msg_send![super(gate), init] };
    unsafe { webview.setNavigationDelegate(Some(ProtocolObject::from_ref(&*gate))) };
    let _ = Retained::into_raw(gate);
    Ok(())
}

/// The main window's configuration: macOS lets a script open windows unless told otherwise, so
/// the preference is off before the webview exists. `None` off the main thread, where the window
/// keeps WebKit's default and the gate reads every request as a script's.
pub fn configuration() -> Option<Retained<WKWebViewConfiguration>> {
    let Some(mtm) = MainThreadMarker::new() else {
        super::unarmed("not_main_thread");
        return None;
    };
    let configuration = unsafe { WKWebViewConfiguration::new(mtm) };
    unsafe { configuration.preferences().setJavaScriptCanOpenWindowsAutomatically(false) };
    Some(configuration)
}

/// tauri's `window.open` door (`engine::on_new_window`): the opener's live preference.
pub fn opener_activation(features: &tauri::webview::NewWindowFeatures) -> Activation {
    let can_open = unsafe {
        features.opener().webview.configuration().preferences().javaScriptCanOpenWindowsAutomatically()
    };
    super::of_popup_policy(can_open)
}

/// AppKit calls this on the view even for a frame that cannot run a contextmenu listener.
/// Add the override to wry's subclass only. Leave both WebKit delegates in place.
fn filter_context_menu(view: &WKWebView, ask: Ask) {
    use objc2::runtime::Imp;
    use objc2::ClassType;

    ASKS.with(|asks| asks.borrow_mut().insert(view as *const WKWebView as usize, ask));
    let class = AnyObject::class(view);
    if class == WKWebView::class() {
        return;
    }
    // SAFETY: NSView's willOpenMenu:withEvent: takes a menu and an event and returns void.
    // class_addMethod does not replace an existing override when another window opens.
    unsafe {
        objc2::ffi::class_addMethod(
            std::ptr::from_ref(class).cast_mut(),
            sel!(willOpenMenu:withEvent:),
            std::mem::transmute::<*const (), Imp>(will_open_menu as *const ()),
            c"v@:@@".as_ptr(),
        );
    }
}

unsafe extern "C-unwind" fn will_open_menu(
    view: &WKWebView, _: Sel, menu: &AnyObject, event: *mut AnyObject,
) {
    use objc2::ClassType;
    use objc2_foundation::NSString;

    // SAFETY: AppKit supplies the NSMenu for this view on the main thread. Walk backwards
    // so removing an action does not invalidate the indices still to visit.
    unsafe {
        let _: () = msg_send![super(view, WKWebView::class()), willOpenMenu: menu, withEvent: event];
        let count: isize = msg_send![menu, numberOfItems];
        let identifiers: Vec<_> = (0..count).map(|index| {
            let item: Retained<AnyObject> = msg_send![menu, itemAtIndex: index];
            let id: Option<Retained<NSString>> = msg_send![&*item, identifier];
            id.map(|s| s.to_string()).unwrap_or_default()
        }).collect();
        // Cut and spelling suggestions can have no identifier. Keep those in text fields.
        let editing = identifiers.iter().any(|id| id == "WKMenuItemIdentifierPaste");
        let selection = identifiers.iter().any(|id| id == "WKMenuItemIdentifierCopy");
        let at = point_in(view, event);
        if page_took(view, editing, selection, at) {
            let _: () = msg_send![menu, removeAllItems];
            return;
        }
        for (index, id) in identifiers.iter().enumerate().rev() {
            let edit_item = editing && (id.is_empty() || id == "WKMenuItemIdentifierPaste");
            if !edit_item && !crate::menu::keep_mac_letter_item(id) {
                let _: () = msg_send![menu, removeItemAtIndex: index as isize];
            }
        }
    }
}

/// The view's question to the page, where it was armed with one.
fn page_took(view: &WKWebView, editable: bool, selection: bool, at: Option<(f64, f64)>) -> bool {
    let under = crate::letter_menu::Under { editable, selection, main_frame: None };
    let key = view as *const WKWebView as usize;
    ASKS.with(|asks| asks.borrow().get(&key).is_some_and(|ask| ask(under, at)))
}

/// The click's point in the view, in CSS px, or `None` for a menu with no pointer event.
fn point_in(view: &WKWebView, event: *mut AnyObject) -> Option<(f64, f64)> {
    if event.is_null() {
        return None;
    }
    // SAFETY: an NSEvent's locationInWindow, and NSView's convertPoint:fromView:, isFlipped and bounds.
    // pageZoom is WKWebView's from macOS 11; older systems draw at 1.
    unsafe {
        let location: Point = msg_send![event, locationInWindow];
        let local: Point = msg_send![view, convertPoint: location, fromView: std::ptr::null_mut::<AnyObject>()];
        let flipped: bool = msg_send![view, isFlipped];
        let bounds: Rect = msg_send![view, bounds];
        let y = if flipped { local.y } else { bounds.size.height - local.y };
        let zoom: f64 = if view.respondsToSelector(sel!(pageZoom)) { msg_send![view, pageZoom] } else { 1.0 };
        crate::letter_menu::css_point(local.x, y, zoom)
    }
}
