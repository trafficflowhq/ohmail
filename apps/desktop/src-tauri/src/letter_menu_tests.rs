//! The engine's menu over a letter (`letter_menu.rs`): which right-clicks the page answers, the point it
//! gets, and, from the sources on every platform, that each hook asks before it filters. The hooks run only
//! inside the engines; these hold the decision and the wiring the live runs depend on.

use super::*;

/// Source with its comment lines removed, so a needle is code and never prose.
fn code(src: &str) -> String {
    src.lines().filter(|line| !line.trim_start().starts_with("//")).collect::<Vec<_>>().join("\n")
}

/// The body of the item that starts at `signature`, to the brace that closes it.
fn body_of<'a>(src: &'a str, signature: &str) -> &'a str {
    let at = src.find(signature).unwrap_or_else(|| panic!("{signature} is not in the source"));
    let open = at + src[at..].find('{').expect("an opening brace");
    let mut depth = 0usize;
    for (offset, c) in src[open..].char_indices() {
        match c {
            '{' => depth += 1,
            '}' => {
                depth -= 1;
                if depth == 0 {
                    return &src[open..=open + offset];
                }
            }
            _ => {}
        }
    }
    panic!("{signature} does not close")
}

const WEBKIT: Option<bool> = None;

/// A text field keeps the system's Cut, Copy and Paste wherever it is. Mutation: drop the editable arm →
/// a field in the page loses Paste on WebKit, and one in a letter on WebView2.
#[test]
fn a_text_field_keeps_the_system_menu() {
    for main_frame in [WEBKIT, Some(true), Some(false)] {
        for selection in [false, true] {
            for held in [false, true] {
                let under = Under { editable: true, selection, main_frame };
                assert!(!page_answers(under, held), "{under:?} held={held}");
            }
        }
    }
}

/// WEBKIT: the page shuts every other menu itself, so a click that still reaches the engine without
/// selected text was inside a letter. Selected text is the page's own while it holds a selection.
#[test]
fn webkit_hands_a_letter_to_the_page_and_keeps_the_pages_own_selection() {
    let blank = Under { main_frame: WEBKIT, ..Under::default() };
    assert!(page_answers(blank, false), "a right-click in a letter opens the engine's menu");
    assert!(page_answers(blank, true), "a selection left in the page gives a letter the engine's menu");
    let selected = Under { selection: true, main_frame: WEBKIT, ..Under::default() };
    assert!(page_answers(selected, false), "text selected in a letter opens the engine's menu");
    assert!(!page_answers(selected, true), "the page's own selected text loses the system's Copy");
}

/// WebView2 names the frame: a letter's click is the page's, selected or not, and the page's own document
/// keeps what it has today.
#[test]
fn webview2_hands_every_letter_click_to_the_page() {
    for selection in [false, true] {
        for held in [false, true] {
            let letter = Under { selection, main_frame: Some(false), ..Under::default() };
            assert!(page_answers(letter, held), "{letter:?} held={held}");
            let page = Under { selection, main_frame: Some(true), ..Under::default() };
            assert!(!page_answers(page, held), "{page:?} held={held}");
        }
    }
}

#[test]
fn the_point_reaches_the_page_in_css_pixels() {
    assert_eq!(css_point(250.0, 100.0, 1.25), Some((200.0, 80.0)));
    assert_eq!(css_point(30.0, 40.0, 1.0), Some((30.0, 40.0)));
    for scale in [0.0, -1.0, f64::NAN, f64::INFINITY] {
        assert_eq!(css_point(30.0, 40.0, scale), None, "scale {scale}");
    }
    assert_eq!(css_point(f64::NAN, 40.0, 1.0), None);
    assert_eq!(payload(Some((200.0, 80.0))), serde_json::json!({ "x": 200.0, "y": 80.0 }));
    assert_eq!(payload(None), serde_json::json!({}));
}

#[test]
fn each_window_says_for_itself_whether_its_page_holds_a_selection() {
    let (one, two) = ("letter-menu-test-one", "letter-menu-test-two");
    assert!(!holds_selection(one));
    hold(one, true);
    assert!(holds_selection(one));
    assert!(!holds_selection(two), "one window's selection counts for another");
    hold(one, false);
    assert!(!holds_selection(one));
}

/// WEBKITGTK: the hook reads the hit test, asks before it filters, and answers `true` (no menu) when the
/// page took the click. Mutation: filter first or ask with a constant → red.
#[test]
fn webkitgtk_asks_the_page_before_it_filters() {
    let gate = code(include_str!("link_gate.rs"));
    let linux = body_of(&gate, "#[cfg(target_os = \"linux\")]\nfn hook<");
    let menu = body_of(linux, "connect_context_menu(");
    assert!(menu.contains("editable: hit.context_is_editable()"), "a text field is not told apart");
    assert!(menu.contains("selection: hit.context_is_selection()"), "selected text is not told apart");
    assert!(menu.contains("css_point(x, y, view.zoom_level())"), "the point ignores the zoom");
    let asked = menu.find("crate::letter_menu::ask(&app_menu, &label, under, at)").expect("the page is never asked");
    let filtered = menu.find("keep_context_item(").expect("the filter is gone");
    assert!(asked < filtered, "the engine's menu is filtered before the page is asked");
    assert!(menu[asked..filtered].contains("return true;"), "the engine's menu opens over the page's");
}

/// WebView2: `IsRequestedForMainFrame`, `IsEditable` and `HasSelection` read from the target, the point
/// scaled, and the menu handled only when the page took it. Mutation: drop `SetHandled(true)` → red.
#[test]
fn webview2_asks_the_page_for_a_letters_click() {
    let gate = code(include_str!("link_gate.rs"));
    let windows = body_of(&gate, "#[cfg(target_os = \"windows\")]\nfn letter_menu_hook<");
    for needle in [
        "target.IsRequestedForMainFrame(&mut main)",
        "target.IsEditable(&mut editable)",
        "target.HasSelection(&mut selection)",
        "main_frame: Some(main.as_bool())",
        "args.Location(&mut at)",
        "css_point(f64::from(at.x), f64::from(at.y), zoom * raster)",
        "add_ContextMenuRequested(&handler, &mut token)",
    ] {
        assert!(windows.contains(needle), "{needle}");
    }
    let asked = windows.find("if crate::letter_menu::ask(&app, &label, under, at) {").expect("the page is never asked");
    assert!(windows[asked..].contains("args.SetHandled(true)"), "the engine's menu opens over the page's");
    let hook = body_of(&gate, "#[cfg(target_os = \"windows\")]\nfn hook<");
    assert!(hook.contains("letter_menu_hook(platform, app.clone(), label)"), "the hook is never installed");
}

/// WKWEBVIEW: the menu AppKit is about to open is read for Paste and Copy, the page asked first, and every
/// item removed when it took the click. Mutation: ask after the filter, or keep the items → red.
#[test]
fn wkwebview_asks_the_page_before_it_filters() {
    let mac = code(include_str!("link_gate_macos.rs"));
    let will_open = body_of(&mac, "unsafe extern \"C-unwind\" fn will_open_menu(");
    assert!(will_open.contains("id == \"WKMenuItemIdentifierCopy\""), "selected text is not told apart");
    let asked = will_open.find("if page_took(view, editing, selection, at)").expect("the page is never asked");
    let filtered = will_open.find("keep_mac_letter_item(").expect("the filter is gone");
    assert!(asked < filtered, "the engine's menu is filtered before the page is asked");
    assert!(will_open[asked..filtered].contains("removeAllItems"), "the engine's menu opens over the page's");
    let point = body_of(&mac, "fn point_in(");
    assert!(point.contains("locationInWindow") && point.contains("pageZoom"), "the point ignores the zoom");
    let install = body_of(&mac, "pub fn install(");
    assert!(install.contains("filter_context_menu(&webview, ask)"), "the page's question is not kept for the view");
}

/// Every window the link gate arms (the main one and each it opens) asks with its own label, and the page's
/// word is a command of the shell's own.
#[test]
fn every_armed_window_asks_with_its_own_label() {
    let gate = code(include_str!("link_gate.rs"));
    let arm = body_of(&gate, "pub fn arm_window<");
    assert!(arm.contains("let label = window.label().to_owned();"), "the window's label is not taken");
    assert!(arm.contains("hook(&platform, handle, label)"), "the hook does not know its window");
    let engine = code(include_str!("engine.rs"));
    assert!(engine.contains("crate::letter_menu::page_selection,"), "the page's word is not registered");
}
