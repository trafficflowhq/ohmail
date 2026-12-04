//! Native calendar-file opening. The webview receives bounded text, never a filesystem path.

use std::fs;
use std::io::Read;
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};

use tauri::{Emitter, Manager};

pub(crate) const EVENT: &str = "calendar:file";
const MAX_BYTES: u64 = 512 * 1024;

#[derive(Default)]
pub(crate) struct Pending(Arc<Mutex<Vec<String>>>);

fn is_calendar_path(path: &Path) -> bool {
    matches!(path.extension().and_then(|e| e.to_str()).map(|e| e.to_ascii_lowercase()).as_deref(), Some("ics" | "ical"))
}

fn text_of(path: &Path) -> Option<String> {
    if !is_calendar_path(path) {
        return None;
    }
    let mut options = fs::OpenOptions::new();
    options.read(true);
    #[cfg(unix)]
    {
        use std::os::unix::fs::OpenOptionsExt;
        options.custom_flags(libc::O_NOFOLLOW | libc::O_NONBLOCK | libc::O_NOCTTY);
    }
    #[cfg(windows)]
    {
        use std::os::windows::fs::OpenOptionsExt;
        // Inspect the selection itself if it is a reparse point.
        const FILE_FLAG_OPEN_REPARSE_POINT: u32 = 0x0020_0000;
        options.custom_flags(FILE_FLAG_OPEN_REPARSE_POINT);
    }
    let file = options.open(path).ok()?;
    let meta = file.metadata().ok()?;
    if !meta.is_file() {
        return Some(String::new());
    }
    if meta.len() > MAX_BYTES {
        return Some(too_large());
    }
    let mut bytes = Vec::new();
    if file.take(MAX_BYTES + 1).read_to_end(&mut bytes).is_err() {
        return Some(String::new());
    }
    if bytes.len() as u64 > MAX_BYTES {
        return Some(too_large());
    }
    Some(String::from_utf8(bytes).unwrap_or_default())
}

fn too_large() -> String {
    "x".repeat(MAX_BYTES as usize + 1)
}

fn path_of_arg(raw: &str) -> Option<PathBuf> {
    let path = Path::new(raw);
    if path.is_relative() {
        if let Ok(url) = tauri::Url::parse(raw) {
            if url.scheme() != "file" {
                return None;
            }
            return url.to_file_path().ok();
        }
    }
    Some(path.to_path_buf())
}

pub(crate) fn announce_path<R: tauri::Runtime>(app: &tauri::AppHandle<R>, raw: &str) {
    let Some(path) = path_of_arg(raw) else { return };
    let Some(text) = text_of(&path) else { return };
    announce_text(app, text);
}

pub(crate) fn announce_paths<R: tauri::Runtime>(app: &tauri::AppHandle<R>, paths: &[PathBuf]) {
    for path in paths {
        if let Some(text) = text_of(path) {
            announce_text(app, text);
        }
    }
}

fn announce_text<R: tauri::Runtime>(app: &tauri::AppHandle<R>, text: String) {
    let pending = app.state::<Pending>();
    if let Ok(mut held) = pending.0.lock() {
        held.push(text.clone());
        held.truncate(4);
    }
    let _ = app.emit_to("main", EVENT, serde_json::json!({ "text": text }));
}

pub(crate) fn settle_startup<R: tauri::Runtime>(app: &tauri::AppHandle<R>) {
    for path in calendar_paths(std::env::args().skip(1)) {
        if let Some(text) = text_of(&path) {
            announce_text(app, text);
        }
    }
}

fn calendar_paths<I, S>(args: I) -> Vec<PathBuf>
where
    I: IntoIterator<Item = S>,
    S: AsRef<str>,
{
    args.into_iter()
        .filter_map(|arg| path_of_arg(arg.as_ref()))
        .filter(|path| is_calendar_path(path))
        .collect()
}

fn claim(pending: &Pending) -> Option<String> {
    pending.0.lock().ok()?.pop()
}

#[tauri::command]
pub(crate) fn calendar_file_claim(pending: tauri::State<'_, Pending>) -> Option<String> {
    claim(&pending)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_calendar_extensions_are_opened() {
        assert!(is_calendar_path(Path::new("meeting.ics")));
        assert!(is_calendar_path(Path::new("meeting.ICAL")));
        assert!(!is_calendar_path(Path::new("meeting.txt")));
    }

    #[test]
    fn startup_and_single_instance_arguments_route_only_calendar_files() {
        let paths = calendar_paths(["ohmail", "meeting.ics", "notes.txt", "other.ICAL", "ohmail:meeting.ics"]);
        assert_eq!(paths, vec![PathBuf::from("meeting.ics"), PathBuf::from("other.ICAL")]);
    }
}
