//! THE ENGINE'S MENU OVER A LETTER. A letter's own HTML is drawn in a frame sandboxed without scripts
//! (`MessageBody.tsx`: a designed letter, and any letter after Show original). WebKit and WebView2 run no
//! listener in such a frame, the page's included, so a right-click there reached no page code and the engine
//! opened its own menu: WebView2's Back, Reload, Save as and Inspect, and on WebKit what the 2.2.4 filter
//! left (`menu.rs`). Each platform's context-menu hook (`link_gate.rs`, `link_gate_macos.rs`) asks
//! [`ask`] first: where the click was the letter's, the engine's menu stays shut and the page gets the
//! point and opens the menu it opens beside the letter (`engine-menu.ts`). The frame and its sandbox are
//! not touched.
//!
//! A right-click the page did not answer is either one it left to the system on purpose (a text field,
//! text the person selected in the page) or one inside a letter. WebView2 says which frame was clicked.
//! WebKit does not, so selected text counts as the page's own while the page says it holds a selection
//! ([`page_selection`]); a text field keeps the system menu either way.

use std::collections::BTreeSet;
use std::sync::Mutex;

/// The event that asks the page for its menu over a letter: `{ "x", "y" }` in CSS px from the webview's
/// top left, or `{}` when the menu key opened it and there is no pointer.
pub const LETTER_MENU_EVENT: &str = "letter:menu";

/// Where the engine's menu was about to open, as a platform's hook reads it.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub struct Under {
    /// Text the person can type into: the system menu keeps Cut, Copy and Paste there.
    pub editable: bool,
    /// Selected text under the pointer.
    pub selection: bool,
    /// Whether the click was in the page's own document, where the engine says (WebView2). WebKit: `None`.
    pub main_frame: Option<bool>,
}

/// Does the page answer this click with its own menu, the engine's shut?
pub fn page_answers(under: Under, page_holds_selection: bool) -> bool {
    if under.editable {
        return false;
    }
    match under.main_frame {
        Some(main) => !main,
        None => !(under.selection && page_holds_selection),
    }
}

/// A point in the webview's own units in CSS px: divided by the page zoom, and on Windows by the display
/// scale too. `None` for a scale or a point that is not a number.
pub fn css_point(x: f64, y: f64, scale: f64) -> Option<(f64, f64)> {
    if !(scale.is_finite() && scale > 0.0 && x.is_finite() && y.is_finite()) {
        return None;
    }
    Some((x / scale, y / scale))
}

/// The event's payload.
pub fn payload(at: Option<(f64, f64)>) -> serde_json::Value {
    match at {
        Some((x, y)) => serde_json::json!({ "x": x, "y": y }),
        None => serde_json::json!({}),
    }
}

/// The windows whose page holds selected text, by label.
static HOLDING: Mutex<BTreeSet<String>> = Mutex::new(BTreeSet::new());

pub fn holds_selection(label: &str) -> bool {
    HOLDING.lock().map(|held| held.contains(label)).unwrap_or(false)
}

fn hold(label: &str, held: bool) {
    if let Ok(mut holding) = HOLDING.lock() {
        if held {
            holding.insert(label.to_owned());
        } else {
            holding.remove(label);
        }
    }
}

/// The page's word that its own document holds selected text, or no longer does (`engine-menu.ts`). One
/// bool for the calling window; the shell reads it only to keep the system's Copy on that text.
#[tauri::command]
pub fn page_selection<R: tauri::Runtime>(window: tauri::WebviewWindow<R>, held: bool) {
    hold(window.label(), held);
}

/// From a platform's hook: shut the engine's menu and ask the window's page for its own (`true`), or
/// leave the menu to the engine (`false`).
pub fn ask<R: tauri::Runtime>(app: &tauri::AppHandle<R>, label: &str, under: Under, at: Option<(f64, f64)>) -> bool {
    use tauri::Emitter;
    if !page_answers(under, holds_selection(label)) {
        return false;
    }
    let _ = app.emit_to(label, LETTER_MENU_EVENT, payload(at));
    true
}

#[cfg(test)]
#[path = "letter_menu_tests.rs"]
mod tests;
