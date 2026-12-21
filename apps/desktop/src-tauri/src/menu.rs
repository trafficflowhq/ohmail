//! THE MENU BAR — the one piece of user interface this process owns.
//!
//! Everything else a person sees is React inside the webview, deliberately: one design system,
//! one set of screens, and no second look-and-feel to keep in step. A menu bar is the exception
//! because it cannot be anything else — it is drawn by the operating system, it is where a Mac
//! user looks for an application's commands, and its accelerators have to work before the page
//! has focus.
//!
//! ── AND ON SOME DESKTOPS THERE IS NO BAR AT ALL ────────────────────────────────────────────
//!
//! On a tiling Wayland compositor the compositor owns every window's frame: it draws its own
//! border, it moves and resizes by key, and no window there has a title bar. A menu bar under a
//! title bar the app should not be drawing is chrome on chrome, so on those sessions this module
//! builds nothing and the window has neither. `frame.rs` is the rule and carries the evidence for
//! it; the `setup` below is where it is performed, because a second `setup` is not available.
//!
//! The cost is the ACCELERATORS, and it is stated rather than glossed: Ctrl+N and Ctrl+1…Ctrl+7
//! are bound to menu items, and an uninstalled menu binds nothing. Every one of those actions is
//! reachable from the client's own keymap — `c` composes, the bare digits switch views, `?`
//! prints the map — which is what makes this acceptable: the bar was always a second WAY to the
//! client's commands and never a second implementation. The one thing that lived ONLY here was
//! the update item, and that is why `updater.rs` now answers a settings pane as well.
//!
//! ── ONE OWNER, BECAUSE `Builder::setup` REPLACES AND DOES NOT COMPOSE ───────────────────────
//!
//! The menu is installed from `setup`, and a second `setup` on the same builder silently
//! overwrites the first — so a file that installed a menu of its own would delete this one with
//! nothing failing to say so. This module is therefore the only place `app.set_menu` is called.
//! `updater.rs` still owns the updater: it contributes the id of its item and handles the event
//! for it, on its own `on_menu_event`, which unlike `setup` genuinely appends.
//!
//! ── WHAT IS IN THE BAR, AND WHY EACH PART IS THERE ─────────────────────────────────────────
//!
//!   * **ohmail** — About, Settings (⌘,), the update item, the platform's hide items, and Quit.
//!     This is where a Mac user looks for an application's own commands, and a bar whose first
//!     menu held two items was the clearest sign this app had no menu worth opening. The update
//!     item's TEXT belongs to `updater.rs`, which changes it as the flow moves — it is the app's
//!     only update affordance, because a button in the page would need a permission the webview
//!     is deliberately not granted.
//!   * **File** — "New Message" on ⌘N, and Close Window. ⌘N is the shortcut every mail client on
//!     the platform has; the shared client binds `c` for the same thing, and both now work.
//!   * **Edit** — the platform's own undo/cut/copy/paste/select-all items. These are not
//!     decoration. On macOS a webview gets ⌘C and ⌘V from the menu bar, so an app with no Edit
//!     menu is an app where you cannot copy a line out of your own mail. They are the system's
//!     items rather than commands of ours: the webview is never told about them.
//!   * **View** — the seven places mail lives on ⌘1…⌘7, plus Search and the command palette.
//!   * **Window** — minimize, zoom and full screen, the platform's own.
//!   * **Help** — the keyboard shortcut sheet the client already draws for `?`.
//!
//! Everything that reaches the WEBVIEW is compiled only into the engine-bearing build, because
//! it is the only one whose window is permitted to hear an event: the published preview grants
//! the webview nothing, so those items there would be items that do nothing. What is left in the
//! preview is the platform's own — About, Quit, Edit, Window — every one of which works without
//! the page being told anything.
//!
//! ── HOW A MENU ITEM REACHES THE CLIENT ─────────────────────────────────────────────────────
//!
//! It does not act. It EMITS, on one of two events, and the frontend does the rest:
//!
//!   * `menu:navigate` carries a VIEW ID, and the frontend calls the same navigation function
//!     its rail, its command palette and its bare number keys call;
//!   * `menu:command` carries a COMMAND ID — compose, settings, search, the palette, the
//!     shortcut sheet — and the frontend runs whatever it already runs for that command.
//!
//! Two events rather than one union, because the two payloads are different KINDS of name and
//! the frontend closes each union separately: a shell one version ahead can name a view this
//! bundle does not have, or a command it does not have, and in both cases the honest response is
//! to do nothing rather than to guess. Sharing one event would make an unknown view and an
//! unknown command indistinguishable.
//!
//! The alternative — the shell driving the webview's location, or synthesising key events — would
//! be a second implementation of routing and of the keymap, in a language that cannot see the
//! client's own rules about either.

use tauri::menu::{AboutMetadataBuilder, MenuBuilder, MenuItemBuilder, PredefinedMenuItem, SubmenuBuilder};
use tauri::{AppHandle, Emitter, Manager, Runtime};

use crate::words::OsItem;

/// The event a chosen navigation item emits. The frontend's `native.ts` listens for this name.
pub const MENU_NAVIGATE_EVENT: &str = "menu:navigate";

/// What a navigation item's id starts with, so one prefix test tells them from every other item.
pub const NAVIGATE_PREFIX: &str = "view:";

/// The event a chosen COMMAND item emits. Distinct from navigation — see the module header.
pub const MENU_COMMAND_EVENT: &str = "menu:command";

/// What a command item's id starts with. A different prefix, so one test tells the two apart.
pub const COMMAND_PREFIX: &str = "cmd:";

/// The navigable places, in menu order — id, English label, accelerator. The label drawn is the
/// run's language's (`words.rs`); this column is its English and the fallback.
///
/// SEVEN, and the same seven the client's rail lists first: the three streams, the Screener and
/// the three piles (Later, Parked, Resurface). Search has its own key, Settings is not somewhere
/// anybody flicks to, and tags are the user's own and change while the app is open — a menu
/// rebuilt from them would be a menu that moves under the pointer.
///
/// The ids are the frontend's route names. They are written down in two languages, here and in
/// `src/native.ts`, because a Rust binary and a TypeScript bundle share no artifact to import
/// one from; what keeps them in step is that the frontend REFUSES a payload it does not
/// recognise, so a name that drifts is an item that does nothing rather than an item that lands
/// somewhere wrong.
#[cfg(feature = "local-engine")]
pub const VIEWS: [(&str, &str, &str); 7] = [
    ("ohbox", crate::words::EN.view_ohbox, "CmdOrCtrl+1"),
    ("reads", crate::words::EN.view_reads, "CmdOrCtrl+2"),
    ("receipts", crate::words::EN.view_receipts, "CmdOrCtrl+3"),
    ("screener", crate::words::EN.view_screener, "CmdOrCtrl+4"),
    ("triage", crate::words::EN.view_triage, "CmdOrCtrl+5"),
    ("parked", crate::words::EN.view_parked, "CmdOrCtrl+6"),
    ("resurface", crate::words::EN.view_resurface, "CmdOrCtrl+7"),
];

/// The view a menu id names, or `None` for every other item in the bar.
///
/// Split out from the handler so the rule can be tested without starting a windowing system. It
/// is deliberately a prefix test and not a list membership test: the ids are composed from
/// [`VIEWS`] at build time, and a second enumeration here would be a second place for the list to
/// be wrong.
pub fn navigate_target(id: &str) -> Option<&str> {
    id.strip_prefix(NAVIGATE_PREFIX).filter(|view| !view.is_empty())
}

/// The command a menu id names, or `None` for every other item in the bar.
///
/// The same shape as [`navigate_target`] and separate from it on purpose: the two payloads name
/// different kinds of thing and the frontend closes a different union for each.
pub fn command_target(id: &str) -> Option<&str> {
    id.strip_prefix(COMMAND_PREFIX).filter(|cmd| !cmd.is_empty())
}

/// The app's own Quit: the window saves before it goes.
pub const QUIT_ID: &str = "app:quit";
#[cfg(target_os = "linux")]
const CLOSE_ID: &str = "app:close";

/// What choosing an item does, by its id.
#[derive(Debug, PartialEq, Eq)]
pub enum MenuAct<'a> {
    Navigate(&'a str),
    Command(&'a str),
    /// Quit once the window has written its open editors (`updater::leave_saving`).
    QuitSaving,
    #[cfg(target_os = "linux")]
    CloseWindow,
    /// Another module's item, or the platform's.
    Other,
}

pub fn menu_act(id: &str) -> MenuAct<'_> {
    #[cfg(target_os = "linux")]
    if id == CLOSE_ID {
        return MenuAct::CloseWindow;
    }
    if let Some(view) = navigate_target(id) {
        MenuAct::Navigate(view)
    } else if let Some(command) = command_target(id) {
        MenuAct::Command(command)
    } else if id == QUIT_ID {
        MenuAct::QuitSaving
    } else {
        MenuAct::Other
    }
}

/// The commands the bar can ask the client to run — id, English label, accelerator, the label
/// read as [`VIEWS`]'s is.
///
/// Every one of them is something the client ALREADY does, reached by a key or by the palette.
/// The menu is a second way to the one implementation, never a second implementation: an id here
/// with no handler in `src/native.ts` is an item that does nothing, which is why the frontend
/// refuses a payload it does not recognise rather than falling back to something plausible.
///
/// ⌘, and ⌘N are the platform's conventions and are not negotiable on a Mac. ⌘F and ⌘K are the
/// client's own — the search view and the command palette — given menu entries because a command
/// nobody can find is a command that does not exist. The shortcut sheet is on ⌘/ beside the `?`
/// the client already binds.
#[cfg(feature = "local-engine")]
pub const COMMANDS: [(&str, &str, &str); 5] = [
    ("compose", crate::words::EN.cmd_compose, "CmdOrCtrl+N"),
    ("settings", crate::words::EN.cmd_settings, "CmdOrCtrl+,"),
    ("search", crate::words::EN.cmd_search, "CmdOrCtrl+F"),
    ("palette", crate::words::EN.cmd_palette, "CmdOrCtrl+K"),
    ("shortcuts", crate::words::EN.cmd_shortcuts, "CmdOrCtrl+/"),
];

/// One command item, by id, built from [`COMMANDS`].
///
/// Looked up rather than positional: the menus below place these in four different submenus, and
/// an index would make a reordering of the table silently move Settings into the File menu. A
/// label the language lacks is the English one, never a panic.
#[cfg(feature = "local-engine")]
fn command_item<R: Runtime>(app: &AppHandle<R>, w: &crate::words::Words, id: &str) -> tauri::Result<tauri::menu::MenuItem<R>> {
    let (_, english, accelerator) = COMMANDS
        .iter()
        .find(|(cmd, _, _)| *cmd == id)
        .expect("ohmail: a menu asked for a command that is not in COMMANDS");
    MenuItemBuilder::with_id(format!("{COMMAND_PREFIX}{id}"), w.command(id).unwrap_or(english))
        .accelerator(accelerator)
        .build(app)
}

fn menu_window<R: Runtime>(app: &AppHandle<R>) -> String {
    app.webview_windows().into_iter().find_map(|(label, window)| {
        let eligible = label == "main" || label.starts_with("secondary-mail-") || label.starts_with("secondary-cal-");
        (eligible && window.is_focused().unwrap_or(false)).then_some(label)
    }).unwrap_or_else(|| "main".into())
}

#[cfg(feature = "local-engine")]
pub(crate) fn open_main_settings<R: Runtime>(app: &AppHandle<R>, route: Option<&str>) {
    crate::host::show_main_window(app);
    let command = route.filter(|route| *route != "#/settings").unwrap_or("settings");
    let _ = app.emit_to("main", MENU_COMMAND_EVENT, command);
}

/// Install the menu, and route the items this module owns.
///
/// Called from `main.rs` in EVERY build. `on_menu_event` appends rather than replaces, so this
/// handler and the updater's coexist; `setup` does not, which is why this is the only file that
/// installs a menu.
pub fn attach<R: Runtime>(builder: tauri::Builder<R>) -> tauri::Builder<R> {
    builder
        .on_menu_event(|app, event| {
            // A failed emit is not worth taking the app down for: the window may be closing,
            // and the cost is one menu item that did nothing.
            match menu_act(event.id().as_ref()) {
                MenuAct::Navigate(view) => {
                    let _ = app.emit_to(menu_window(app), MENU_NAVIGATE_EVENT, view);
                }
                #[cfg(feature = "local-engine")]
                MenuAct::Command("settings") => open_main_settings(app, None),
                MenuAct::Command(command) => {
                    let _ = app.emit_to(menu_window(app), MENU_COMMAND_EVENT, command);
                }
                #[cfg(target_os = "linux")]
                MenuAct::CloseWindow => {
                    if let Some(window) = app.get_webview_window(&menu_window(app)) {
                        // Follow the title bar's close request, including draft saving and host mode.
                        let _ = window.close();
                    }
                }
                MenuAct::QuitSaving => {
                    let leaving = app.clone();
                    crate::updater::leave_saving(app, move || crate::updater::quit(&leaving, 0));
                }
                MenuAct::Other => {}
            }
        })
        .setup(|app| {
            build_main_window(app)?;
            // The config window exists from here: its web process is watched from its first
            // frame (`renderer_recovery.rs`).
            crate::renderer_recovery::arm(app.handle());
            // …and how each of its web processes ends, read from the kernel (`last_words.rs`).
            #[cfg(all(feature = "local-engine", target_os = "linux"))]
            crate::last_words::arm(app.handle());
            // …and its zoom is the kept Text size before its first frame (`text_scale.rs`).
            crate::text_scale::prepare(app);
            /* THE FRAME DECISION LIVES HERE FOR ONE REASON: this is the binary's only `setup`,
               and a second one would silently replace it (the header above). The rule itself is
               `frame.rs` — pure, tested against a real Omarchy session's environment and this
               project's own GNOME one — and it answers two questions from one fact, because a
               menu bar with no title bar to sit under is not a design anybody chose.

               The order matters: decorations come off BEFORE the menu would have been built, so
               the window is never asked to lay out a bar it is about to lose. */
            let frame = crate::frame::decide_from_env();
            #[cfg(target_os = "linux")]
            if let Some(said) = crate::frame::describe(|key| std::env::var(key).ok()) {
                #[cfg(feature = "local-engine")]
                crate::engine::log_line(format_args!("{said}"));
                #[cfg(not(feature = "local-engine"))]
                crate::frame::note(&said);
            }
            if !frame.decorations() {
                undecorate(app.handle());
            }
            if frame.menu_bar() {
                install(app.handle())?;
            }
            // The config window exists from here and is still hidden: the launch window paints
            // and shows it (`launch_window.rs`), after the frame above is settled.
            let _ = crate::main_window::restore(app);
            crate::launch_window::prepare(app);
            Ok(())
        })
}

/// Build the main window from its config entry (`"create": false` there), the line Tauri runs
/// itself at the same moment, so it is born through the navigation lock (`navigation.rs`). In the
/// engine build a link leaves only as the webview's own new-window request on the person's click:
/// macOS takes a configuration that lets no script open a window and tauri's `window.open` door
/// (`engine::on_new_window`), and every platform's gate is armed once the window exists
/// (`link_gate.rs`). The plain build attaches none of it and opens no link.
fn build_main_window<R: Runtime>(app: &tauri::App<R>) -> Result<(), Box<dyn std::error::Error>> {
    let config = app
        .config()
        .app
        .windows
        .iter()
        .find(|w| w.label == "main")
        .ok_or("ohmail: tauri.conf.json names no main window")?;
    let builder = crate::navigation::lock(
        tauri::WebviewWindowBuilder::from_config(app.handle(), config)?,
        app.config(),
    );
    #[cfg(all(feature = "local-engine", target_os = "macos"))]
    let builder = {
        let builder = builder.on_new_window(crate::engine::on_new_window(app.handle().clone()));
        match crate::link_gate::configuration() {
            Some(configuration) => builder.with_webview_configuration(configuration),
            None => builder,
        }
    };
    builder.build()?;
    #[cfg(feature = "local-engine")]
    crate::link_gate::arm(app.handle());
    // A file manager's drop reaches the page with its files withheld; the shell holds them by the
    // drop's own signals (`dropped_files.rs`).
    #[cfg(all(feature = "local-engine", target_os = "linux"))]
    crate::dropped_files::arm(app.handle());
    Ok(())
}

/// Hand the window's frame to the compositor.
///
/// Applied to EVERY window this app has, present and future, rather than to `"main"` by name: the
/// updater's progress window is created later and on demand, and a lone decorated 420×210 window
/// appearing on a tiling desktop mid-download is the same defect in a smaller rectangle. `windows()`
/// covers the ones that exist now; `updater.rs` asks the same question of its own builder.
///
/// A refusal is not fatal and is not reported: the worst outcome is the title bar this build has
/// always drawn, on a desktop where it looks wrong — which is exactly where this app was a moment
/// ago, and is a great deal better than refusing to open.
fn undecorate<R: Runtime>(app: &AppHandle<R>) {
    use tauri::Manager;
    for (_, window) in app.webview_windows() {
        let _ = window.set_decorations(false);
    }
}

/// One of the platform's own items, with the run's language's text: `None` is the platform's
/// own, and exactly the call tauri's builder makes for `.undo()` and its siblings.
fn os_item<R: Runtime>(app: &AppHandle<R>, item: OsItem, text: Option<&str>) -> tauri::Result<PredefinedMenuItem<R>> {
    match item {
        OsItem::About => PredefinedMenuItem::about(app, text, None),
        OsItem::Hide => PredefinedMenuItem::hide(app, text),
        OsItem::HideOthers => PredefinedMenuItem::hide_others(app, text),
        OsItem::ShowAll => PredefinedMenuItem::show_all(app, text),
        OsItem::Quit => PredefinedMenuItem::quit(app, text),
        OsItem::Undo => PredefinedMenuItem::undo(app, text),
        OsItem::Redo => PredefinedMenuItem::redo(app, text),
        OsItem::Cut => PredefinedMenuItem::cut(app, text),
        OsItem::Copy => PredefinedMenuItem::copy(app, text),
        OsItem::Paste => PredefinedMenuItem::paste(app, text),
        OsItem::SelectAll => PredefinedMenuItem::select_all(app, text),
        OsItem::Minimize => PredefinedMenuItem::minimize(app, text),
        OsItem::Maximize => PredefinedMenuItem::maximize(app, text),
        OsItem::Fullscreen => PredefinedMenuItem::fullscreen(app, text),
        OsItem::CloseWindow => PredefinedMenuItem::close_window(app, text),
    }
}

/// Build and install the bar.
///
/// Two halves, and the split is the artifact boundary rather than a preference. Everything the
/// PLATFORM performs — About, Quit, Hide, the Edit items, the Window items — is built in every
/// build, because none of it needs the page to be told anything. Everything that reaches the
/// WEBVIEW is behind the feature, because only that build's window is granted the permission to
/// hear an event.
fn install<R: Runtime>(app: &AppHandle<R>) -> tauri::Result<()> {
    // The words of the language this run speaks (`shell_language.rs`), settled before `setup`.
    let w = crate::shell_language::words();

    /* THE UPDATE ITEM, built here and SPOKEN FOR ELSEWHERE. Its text is not a constant: it is the
       whole of the app's update interface, so it reports the check, the download and the one press
       that installs, and `updater.rs` owns every one of those sentences. This file decides only
       that it sits in the application menu, which is where a Mac user looks for it. The initial
       text comes from that module too, so the bar and the flow cannot start out disagreeing. */
    let check_item = MenuItemBuilder::with_id(
        crate::updater::CHECK_FOR_UPDATES_ID,
        crate::updater::idle_label(w),
    )
    .build(app)?;
    crate::updater::adopt_menu_item(app, check_item.clone());

    /* THE PLATFORM'S OWN ABOUT PANEL, not a screen of ours. It reads the bundle's name, version
       and copyright, which is exactly the set of facts an About box is for, and it is drawn by
       the operating system — so it is correct in every build including the one whose webview is
       granted nothing. The fuller "About ohmail" — who publishes this, which build, where the
       privacy pages are — lives in Settings, where a person can copy out of it. */
    let about = AboutMetadataBuilder::new()
        .name(Some("ohmail"))
        .version(Some(env!("CARGO_PKG_VERSION")))
        .copyright(Some("Copyright (c) 2026 TrafficFlow GmbH"))
        .build();

    // Shadowed rather than mutated, for the reason the View menu below is: the preview build
    // has no Settings item to add, and a `mut` it never writes to is a warning in that build.
    let app_menu = SubmenuBuilder::new(app, "ohmail").item(&PredefinedMenuItem::about(
        app,
        w.os_item(OsItem::About),
        Some(about),
    )?);
    #[cfg(feature = "local-engine")]
    let app_menu = {
        let settings = command_item(app, w, "settings")?;
        app_menu.separator().item(&settings)
    };
    let app_menu = app_menu.separator().item(&check_item);
    #[cfg(not(target_os = "linux"))]
    let app_menu = app_menu
        .separator()
        .item(&os_item(app, OsItem::Hide, w.os_item(OsItem::Hide))?)
        .item(&os_item(app, OsItem::HideOthers, w.os_item(OsItem::HideOthers))?)
        .item(&os_item(app, OsItem::ShowAll, w.os_item(OsItem::ShowAll))?);
    // The engine saves before quitting. GTK has no predefined Quit, even in the preview.
    #[cfg(any(feature = "local-engine", target_os = "linux"))]
    let app_menu = app_menu
        .separator()
        .item(&MenuItemBuilder::with_id(QUIT_ID, w.quit_app).accelerator("CmdOrCtrl+Q").build(app)?);
    #[cfg(not(any(feature = "local-engine", target_os = "linux")))]
    let app_menu = app_menu.separator().item(&os_item(app, OsItem::Quit, w.os_item(OsItem::Quit))?);
    let app_menu = app_menu.build()?;

    // The system's own editing items. Nothing here is a command of ours and nothing reaches the
    // webview as one — the platform applies them to whatever has focus, which is the page.
    let edit_menu = SubmenuBuilder::new(app, w.menu_edit);
    // GTK has no predefined Undo, Redo or Window commands.
    #[cfg(not(target_os = "linux"))]
    let edit_menu = edit_menu
        .item(&os_item(app, OsItem::Undo, w.os_item(OsItem::Undo))?)
        .item(&os_item(app, OsItem::Redo, w.os_item(OsItem::Redo))?)
        .separator();
    let edit_menu = edit_menu
        .item(&os_item(app, OsItem::Cut, w.os_item(OsItem::Cut))?)
        .item(&os_item(app, OsItem::Copy, w.os_item(OsItem::Copy))?)
        .item(&os_item(app, OsItem::Paste, w.os_item(OsItem::Paste))?)
        .item(&os_item(app, OsItem::SelectAll, w.os_item(OsItem::SelectAll))?)
        .build()?;

    /* WINDOW. The platform's items, and the reason they are worth the four lines: without a
       Window menu ⌘M does not minimise and there is no way to full-screen the app from the bar —
       two things every Mac user expects to find and neither of which the page can provide. */
    #[cfg(not(target_os = "linux"))]
    let window_menu = SubmenuBuilder::new(app, w.menu_window)
        .item(&os_item(app, OsItem::Minimize, w.os_item(OsItem::Minimize))?)
        .item(&os_item(app, OsItem::Maximize, w.os_item(OsItem::Maximize))?)
        .separator()
        .item(&os_item(app, OsItem::Fullscreen, w.os_item(OsItem::Fullscreen))?)
        .build()?;

    let menu = MenuBuilder::new(app).item(&app_menu);

    /* FILE, and it exists for one item. ⌘N is what a mail client is expected to answer with a
       new message, on every platform; the shared client binds `c` for the same action and both
       reach the same place. Close Window is beside it because a File menu with one item in it
       reads as unfinished, and because ⌘W is the other key a window is expected to answer. */
    #[cfg(any(feature = "local-engine", target_os = "linux"))]
    let menu = {
        let file = SubmenuBuilder::new(app, w.menu_file);
        #[cfg(feature = "local-engine")]
        let file = file.item(&command_item(app, w, "compose")?).separator();
        #[cfg(target_os = "linux")]
        let close = MenuItemBuilder::with_id(CLOSE_ID, w.os_item(OsItem::CloseWindow).unwrap_or("Close Window"))
            .accelerator("Ctrl+W")
            .build(app)?;
        #[cfg(not(target_os = "linux"))]
        let close = os_item(app, OsItem::CloseWindow, w.os_item(OsItem::CloseWindow))?;
        menu.item(&file.item(&close).build()?)
    };

    let menu = menu.item(&edit_menu);

    // Shadowed rather than mutated, so the default build declares no `mut` it never uses — the
    // View submenu exists only where a window is permitted to hear about a chosen item.
    #[cfg(feature = "local-engine")]
    let menu = {
        let mut view = SubmenuBuilder::new(app, w.menu_view);
        for (id, english, accelerator) in VIEWS {
            let item = MenuItemBuilder::with_id(format!("{NAVIGATE_PREFIX}{id}"), w.view(id).unwrap_or(english))
                .accelerator(accelerator)
                .build(app)?;
            view = view.item(&item);
        }
        let search = command_item(app, w, "search")?;
        let palette = command_item(app, w, "palette")?;
        view = view.separator().item(&search).item(&palette);
        menu.item(&view.build()?)
    };

    #[cfg(not(target_os = "linux"))]
    let menu = menu.item(&window_menu);

    /* HELP holds the shortcut sheet and nothing else. It is the sheet the client already draws
       for `?`, given a home in the bar because a keyboard-first product whose key list can only
       be found with a key is a product whose key list is not found. */
    #[cfg(feature = "local-engine")]
    let menu = {
        let sheet = command_item(app, w, "shortcuts")?;
        menu.item(&SubmenuBuilder::new(app, w.menu_help).item(&sheet).build()?)
    };

    app.set_menu(menu.build()?)?;
    Ok(())
}

// The page handles its own menus. WebKit still offers actions in scriptless letter frames.
#[cfg(all(target_os = "linux", feature = "local-engine"))]
pub fn keep_context_item(action: webkit2gtk::ContextMenuAction) -> bool {
    use webkit2gtk::ContextMenuAction::*;
    matches!(action, Copy | CopyLinkToClipboard | CopyImageToClipboard | CopyImageUrlToClipboard
        | Cut | Paste | PasteAsPlainText | Delete | SelectAll | InputMethods | Unicode | InsertEmoji
        | SpellingGuess | NoGuessesFound | IgnoreSpelling | LearnSpelling | IgnoreGrammar
        | FontMenu | Bold | Italic | Underline | Outline)
}

#[cfg(any(test, all(feature = "local-engine", target_os = "macos")))]
pub fn keep_mac_letter_item(id: &str) -> bool {
    matches!(id, "WKMenuItemIdentifierCopy" | "WKMenuItemIdentifierCopyLink" | "WKMenuItemIdentifierCopyImage")
}

#[cfg(test)]
#[path = "menu_tests.rs"]
mod tests;
