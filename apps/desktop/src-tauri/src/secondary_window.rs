//! Product windows load the bundled UI and use the serving shell's engine and session.
use std::hash::{DefaultHasher, Hash, Hasher};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::Arc;
use tauri::{Emitter, Manager, Runtime, WebviewUrl, WebviewWindow, WebviewWindowBuilder};

use crate::alerts::Live;
use crate::engine::Shell;

use crate::window_outbox_locks::WindowOutboxLocks;

static WINDOW_NUMBER: AtomicU64 = AtomicU64::new(0);

pub const PREFIX: &str = "secondary-";
pub const ENGINE_CHANGED: &str = "shell://engine-changed";
const CALENDAR_LETTER_FORM: &str = "/cal/week?panel=new&from=letter";

pub fn session(label: &str) -> Option<u64> {
    label.strip_prefix(PREFIX)?.split('-').nth(1)?.parse().ok()
}

#[derive(Clone, Copy, Debug, Hash, PartialEq, Eq)]
enum Kind {
    Mail,
    Cal,
    Reader,
    Compose,
    Settings,
}

impl Kind {
    fn word(self) -> &'static str {
        match self {
            Self::Mail => "mail",
            Self::Cal => "cal",
            Self::Reader => "reader",
            Self::Compose => "compose",
            Self::Settings => "settings",
        }
    }
}

#[derive(Debug, Hash)]
struct Target {
    kind: Kind,
    owner: String,
    id: Option<String>,
    files: bool,
    route: Option<String>,
}

impl Target {
    fn parse(value: serde_json::Value) -> Option<Self> {
        let fields = value.as_object()?;
        if fields.keys().any(|key| !matches!(key.as_str(), "kind" | "owner" | "id" | "files" | "route")) {
            return None;
        }
        let kind = match fields.get("kind")?.as_str()? {
            "mail" => Kind::Mail,
            "cal" => Kind::Cal,
            "reader" => Kind::Reader,
            "compose" => Kind::Compose,
            "settings" => Kind::Settings,
            _ => return None,
        };
        let owner = fields.get("owner")?.as_str()?.to_owned();
        let id = match fields.get("id") {
            Some(value) => Some(value.as_str()?.to_owned()),
            None => None,
        };
        let files = match fields.get("files") {
            Some(value) if kind == Kind::Compose => value.as_bool()?,
            Some(_) => return None,
            None => false,
        };
        let route = fields.get("route").map(|value| value.as_str().map(str::to_owned));
        let route = match route {
            Some(Some(route)) => Some(route),
            Some(None) => return None,
            None => None,
        };
        let target = Self { kind, owner, id, files, route };
        target.valid().then_some(target)
    }

    fn valid(&self) -> bool {
        if self.owner.is_empty() || self.owner.len() > 180 || self.owner.chars().any(char::is_control) {
            return false;
        }
        if let Some(route) = &self.route {
            let belongs = match self.kind {
                Kind::Mail => !route.starts_with("#/cal/"),
                Kind::Cal => route.starts_with("#/cal/"),
                Kind::Settings => {
                    let path = route.split('?').next().unwrap_or("");
                    matches!(path, "#/settings" | "#/cal/calendars" | "#/cal/cal-setup")
                        || path.starts_with("#/settings/") || path.starts_with("#/cal/calendars/")
                },
                Kind::Reader => route == "#/trash" && self.id.is_some(),
                Kind::Compose => false,
            };
            if !belongs || (self.kind != Kind::Reader && self.id.is_some()) || route.len() > 2048
                || !route.starts_with("#/") || route.chars().any(char::is_control) {
                return false;
            }
        }
        match (self.kind, self.id.as_deref()) {
            (Kind::Mail | Kind::Cal | Kind::Settings, None) => true,
            (Kind::Reader | Kind::Cal, Some(id)) => !id.is_empty() && id.len() <= 180 && !id.chars().any(char::is_control),
            (Kind::Compose, Some(id)) => !id.is_empty() && id.len() <= 64
                && id.bytes().all(|b| b.is_ascii_alphanumeric() || matches!(b, b'-' | b'_')),
            _ => false,
        }
    }

    fn document(&self) -> WebviewUrl {
        let mut url = tauri::Url::parse("tauri://localhost/index.html").expect("the bundled document");
        url.query_pairs_mut().append_pair("window", self.kind.word()).append_pair("windowOwner", &self.owner);
        if let Some(id) = &self.id {
            url.query_pairs_mut().append_pair("windowId", id);
        }
        if self.files {
            url.query_pairs_mut().append_pair("windowFiles", "1");
        }
        let hash = self.route.as_deref().map(|route| &route[1..]).unwrap_or_else(|| match (self.kind, self.id.is_some()) {
            (Kind::Cal, true) => CALENDAR_LETTER_FORM,
            (Kind::Cal, false) => "/cal/week",
            _ => "/ohbox",
        });
        WebviewUrl::App(format!("index.html?{}#{hash}", url.query().unwrap_or_default()).into())
    }

    fn matches<R: Runtime>(&self, window: &WebviewWindow<R>, title: &str) -> bool {
        if !matches!(self.kind, Kind::Mail | Kind::Cal) {
            return true;
        }
        let Ok(url) = window.url() else { return false };
        let fragment = url.fragment().unwrap_or("");
        if let Some(route) = &self.route {
            return fragment == &route[1..];
        }
        if self.id.is_some() {
            return fragment == CALENDAR_LETTER_FORM;
        }
        if fragment.is_empty() {
            return window.title().is_ok_and(|actual| actual == title);
        }
        fragment.starts_with("/cal/") == (self.kind == Kind::Cal)
    }

    fn label(&self, session: u64) -> String {
        let mut hash = DefaultHasher::new();
        // Attachment transfer is part of launch, independent of the editor’s window identity.
        (&self.kind, &self.owner, &self.id, &self.route).hash(&mut hash);
        format!("{PREFIX}{}-{session}-{:016x}", self.kind.word(), hash.finish())
    }
}

#[tauri::command(async)]
pub async fn open_secondary_window<R: Runtime>(
    window: WebviewWindow<R>,
    shell: tauri::State<'_, Arc<Shell>>,
    target: serde_json::Value,
    focus_only: Option<bool>,
) -> Result<bool, &'static str> {
    let target = Target::parse(target).ok_or("invalid window target")?;
    if focus_only == Some(true) && target.kind != Kind::Compose {
        return Err("invalid focus target");
    }
    let Live::Mailbox(mailbox, live_session) = shell.live_mailbox() else {
        return Err("the session ended");
    };
    if mailbox != target.owner || session(window.label()).is_some_and(|held| held != live_session) {
        return Err("the session changed");
    }
    let app = window.app_handle();
    if target.kind == Kind::Settings {
        crate::menu::open_main_settings(app, target.route.as_deref());
        return Ok(true);
    }
    let base = target.label(live_session);
    let companions = app.webview_windows();
    let (title, width, height) = match target.kind {
        Kind::Mail => ("ohmail", 1100., 760.),
        Kind::Cal => ("ohcal", 1100., 760.),
        Kind::Reader | Kind::Compose => ("ohmail", 760., 720.),
        Kind::Settings => unreachable!("settings opens in main"),
    };
    let prefix = format!("{base}-");
    if let Some(found) = companions.iter()
        .filter(|(label, _)| label.as_str() != window.label() && label.starts_with(&prefix))
        .find_map(|(_, found)| target.matches(found, title).then_some(found)) {
        let _ = found.unminimize();
        let _ = found.set_focus();
        return Ok(true);
    }
    if focus_only == Some(true) {
        return Ok(false);
    }
    let label = format!("{prefix}{}", WINDOW_NUMBER.fetch_add(1, Ordering::Relaxed));
    let locks = app.state::<Arc<WindowOutboxLocks>>();
    locks.register(&label);
    let builder = crate::navigation::lock(
        WebviewWindowBuilder::new(app, &label, target.document()),
        app.config(),
    )
    .title(title)
    .inner_size(width, height)
    .min_inner_size(390., 400.)
    .decorations(crate::frame::decide_from_env().decorations())
    .disable_drag_drop_handler();
    #[cfg(target_os = "macos")]
    let builder = {
        let builder = builder.on_new_window(crate::engine::on_new_window(app.clone()));
        match crate::link_gate::configuration() {
            Some(configuration) => builder.with_webview_configuration(configuration),
            None => builder,
        }
    };
    let child = builder.build().map_err(|_| {
        locks.forget(&label);
        "the window could not open"
    })?;
    crate::link_gate::arm_window(&child);
    #[cfg(target_os = "linux")]
    crate::dropped_files::arm_window(&child);
    Ok(true)
}

pub fn wake_other_windows<R: Runtime>(app: &tauri::AppHandle<R>, label: &str, live_session: u64) {
    for (other, _) in app.webview_windows() {
        if other != label && (other == "main" || session(&other) == Some(live_session)) {
            let _ = app.emit_to(other, ENGINE_CHANGED, ());
        }
    }
}

#[tauri::command]
pub fn title_secondary_window<R: Runtime>(window: WebviewWindow<R>, title: String) {
    let label = window.label();
    let reading_or_writing = label.starts_with("secondary-reader-") || label.starts_with("secondary-compose-");
    let product = label.starts_with("secondary-mail-") || label.starts_with("secondary-cal-");
    if reading_or_writing || (product && matches!(title.as_str(), "ohmail" | "ohcal")) {
        let title: String = title.chars().filter(|c| !c.is_control()).take(300).collect();
        let _ = window.set_title(&title);
    }
}

#[tauri::command]
pub fn close_secondary_window<R: Runtime>(window: WebviewWindow<R>, show_main: Option<bool>) {
    if session(window.label()).is_some() {
        if show_main == Some(true) {
            crate::host::show_main_window(window.app_handle());
        }
        let _ = window.close();
    }
}

/// Tell the other renderers to pull through their existing sync scheduler after a write.
pub fn writes_mail_or_calendar(method: &str, url: &str) -> bool {
    matches!(method, "POST" | "PUT" | "PATCH" | "DELETE")
        && (url.split('?').next() == Some("/messages") || url.starts_with("/messages/") || url.starts_with("/drafts") || url.starts_with("/send")
            || url.starts_with("/calendar/") || url.starts_with("/rules") || url.starts_with("/tags"))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_closed_window_targets_can_open_the_bundled_document() {
        use serde_json::json;
        for value in [
            json!({"kind": "unknown", "owner": "account"}),
            json!({"kind": "mail", "owner": "account", "url": "anything"}),
            json!({"kind": "mail", "owner": "account", "id": "not-allowed"}),
            json!({"kind": "compose", "owner": "account", "id": "../write"}),
            json!({"kind": "reader", "owner": "account"}),
        ] {
            assert!(Target::parse(value).is_none());
        }
        let target =
            Target::parse(json!({"kind": "reader", "owner": "account", "id": "id#/?&"})).unwrap();
        let WebviewUrl::App(path) = target.document() else {
            panic!("the reader must open the packaged application");
        };
        let path = path.to_str().unwrap();
        assert!(path.starts_with("index.html?window=reader&"));
        assert!(path.contains("windowId=id%23%2F%3F%26"));
        assert_eq!(session(&target.label(4)), Some(4));
        assert_eq!(session("main"), None);
    }

    #[test]
    fn a_reader_can_keep_only_the_trash_origin_for_its_letter() {
        use serde_json::json;
        let target = Target::parse(json!({"kind": "reader", "owner": "account", "id": "letter", "route": "#/trash"})).unwrap();
        let WebviewUrl::App(path) = target.document() else { panic!("a bundled reader window"); };
        assert!(path.to_str().unwrap().ends_with("#/trash"));
        for route in ["#/ohbox", "#/settings", "#/trash/m/another", "#/trash?view=live"] {
            assert!(Target::parse(json!({"kind": "reader", "owner": "account", "id": "letter", "route": route})).is_none());
        }
    }

    #[test]
    fn settings_targets_keep_the_subsection_without_accepting_other_destinations() {
        use serde_json::json;
        for route in ["#/settings/away", "#/settings/calaccounts", "#/settings/mailboxes?mailbox=workshop",
                      "#/cal/calendars/calaccounts?account=workshop", "#/cal/cal-setup?way=icloud"] {
            let target = Target::parse(json!({"kind": "settings", "owner": "account", "route": route})).unwrap();
            assert_eq!(target.route.as_deref(), Some(route));
        }
        for route in ["#/ohbox", "#/settings-elsewhere", "#/cal/calendars-elsewhere", "#/cal/week",
                      "https://example.invalid/#/settings/away"] {
            assert!(Target::parse(json!({"kind": "settings", "owner": "account", "route": route})).is_none());
        }
    }

    #[test]
    fn calendar_windows_start_in_week_and_message_events_open_the_form() {
        for (value, fragment) in [
            (serde_json::json!({"kind": "cal", "owner": "account"}), "#/cal/week"),
            (serde_json::json!({"kind": "cal", "owner": "account", "id": "letter"}), "#/cal/week?panel=new&from=letter"),
        ] {
            let target = Target::parse(value).unwrap();
            let WebviewUrl::App(path) = target.document() else { panic!("a bundled calendar window"); };
            assert!(path.to_str().unwrap().ends_with(fragment));
        }
    }

    #[test]
    fn only_mail_and_calendar_writes_wake_other_windows() {
        assert!(writes_mail_or_calendar("POST", "/messages/id/move"));
        assert!(writes_mail_or_calendar("PATCH", "/messages"));
        assert!(writes_mail_or_calendar("PATCH", "/messages?view=unread"));
        assert!(writes_mail_or_calendar("PUT", "/drafts/id"));
        assert!(writes_mail_or_calendar("POST", "/calendar/writes"));
        assert!(!writes_mail_or_calendar("GET", "/messages/id"));
        assert!(!writes_mail_or_calendar("POST", "/local/window/outbox"));
    }
}
