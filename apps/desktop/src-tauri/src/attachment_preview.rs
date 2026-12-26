//! A LETTER'S FILE, HELD FOR THE WINDOW THAT ASKED FOR IT, ONCE FOR EVERYTHING DONE WITH IT.
//!
//! The window names the part by id; the engine streams it into the staging folder, and this process
//! holds it there until the window lets it go: the preview shows it, a save copies it, and neither
//! fetches it again. An image is loaded from this scheme by a random token (a 40 MiB picture handed
//! over in a command's answer once grew the renderer by 1.3 GiB); the scheme maps a token to a file
//! this process staged, never a path to a file, and serves pictures only. A text part comes back
//! inline up to [`TEXT_PREVIEW_MAX_BYTES`]. What must be parsed in the window (a PDF, a picture drawn
//! in the letter) is read by its token, as raw bytes ([`read_attachment_preview`]).

use crate::engine::{
    attachment_dir, is_attachment_id, stage_attachment, staging_path, sweep_attachments, Engine, Shell,
    ATTACHMENT_KEEP,
};
use std::collections::VecDeque;
use std::fs;
use std::io::{self, Read, Seek, SeekFrom};
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};
use std::time::SystemTime;
use tauri::http::{header, Response, StatusCode};

#[cfg(test)]
#[path = "attachment_preview_tests.rs"]
mod tests;

/// The webview scheme the window loads a staged image from. Never registered with the OS.
pub(crate) const PREVIEW_SCHEME: &str = "attachment-preview";

/// The most text this process hands the window inline. Measured in WebKitGTK: 2 MiB of text
/// grows the renderer by 38 MiB (the 512 Ki-char `<pre>` is most of it), 4 MiB by 51, 8 MiB by 82.
pub(crate) const TEXT_PREVIEW_MAX_BYTES: u64 = 2 * 1024 * 1024;

/// The BACKSTOP on held files: past 128 files or 512 MiB the oldest goes. The window owns the
/// real eviction (`STAGED_PREVIEWS_KEPT` in client-engine, 8, beside the small pictures its open letters
/// draw) and resets what it lets go, so a revisit stages again; this bound only holds a window that lost
/// track (a renderer reload).
const PREVIEWS_KEPT: usize = 128;
const PREVIEW_BYTES_KEPT: u64 = 512 * 1024 * 1024;

/// The only types the scheme serves: the raster images an `<img>` draws and never runs.
const IMAGE_TYPES: [&str; 4] = ["image/png", "image/jpeg", "image/gif", "image/webp"];

#[derive(Clone, PartialEq, Eq)]
struct PreviewWindow {
    window: String,
    generation: u64,
}

struct Staged {
    owner: PreviewWindow,
    token: String,
    attachment_id: String,
    /// Its name in the staging folder, only to remove it by.
    path: PathBuf,
    file: HeldFile,
    /// The picture type the scheme serves it as; none for every other file.
    mime: Option<&'static str>,
}

/// A STAGED FILE, OPENED ONCE: it is shown, read and saved through this handle, never by its name again, so nothing put
/// in its place is given out, and a release meanwhile takes nothing from who reads it.
#[derive(Clone)]
pub(crate) struct HeldFile {
    file: Arc<Mutex<fs::File>>,
    /// The size the engine said it wrote.
    pub(crate) size: u64,
    /// When it was last written, as it was opened: one written to since is not the file any more.
    written: Option<SystemTime>,
}

impl HeldFile {
    /// Only the file itself in the staging folder, never what a link in its place leads to.
    fn open(root: &Path, path: &Path, size: u64) -> io::Result<Self> {
        let real = fs::canonicalize(path)?;
        if real != fs::canonicalize(root)?.join(path.file_name().unwrap_or_default()) {
            return Err(io::Error::other("the staged file is not in the staging folder"));
        }
        let file = fs::File::open(&real)?;
        let written = file.metadata()?.modified().ok();
        Ok(HeldFile { file: Arc::new(Mutex::new(file)), size, written })
    }

    /// Read it from its start: one reader at a time, for they share the place in it.
    pub(crate) fn read<T>(&self, how: impl FnOnce(&fs::File) -> io::Result<T>) -> io::Result<T> {
        let mut file = self.file.lock().map_err(|_| io::Error::other("the staged file's lock is gone"))?;
        let now = file.metadata()?;
        if now.len() != self.size || now.modified().ok() != self.written {
            return Err(io::Error::other("the staged file was written to"));
        }
        file.seek(SeekFrom::Start(0))?;
        how(&file)
    }

    fn whole(&self) -> io::Result<Vec<u8>> {
        self.read(|file| {
            let mut body = Vec::with_capacity(self.size as usize);
            file.take(self.size + 1).read_to_end(&mut body)?;
            if body.len() as u64 == self.size { Ok(body) } else { Err(io::Error::other("the staged file is not the size it was")) }
        })
    }
}

/// The files held for the windows, by token. Managed app state; emptied at exit.
#[derive(Clone, Default)]
pub(crate) struct Previews(Arc<Mutex<VecDeque<Staged>>>);

impl Previews {
    fn insert(&self, staged: Staged) {
        let evicted: Vec<Staged> = match self.0.lock() {
            Ok(mut held) => {
                held.push_back(staged);
                let mut out = Vec::new();
                while held.len() > 1
                    && (held.len() > PREVIEWS_KEPT || held.iter().map(|s| s.file.size).sum::<u64>() > PREVIEW_BYTES_KEPT)
                {
                    out.extend(held.pop_front());
                }
                out
            }
            Err(_) => vec![staged],
        };
        for old in evicted {
            let _ = fs::remove_file(&old.path);
        }
    }

    fn find(&self, owner: &PreviewWindow, token: &str) -> Option<(HeldFile, Option<&'static str>)> {
        let held = self.0.lock().ok()?;
        held.iter().find(|s| s.token == token && s.owner == *owner).map(|s| (s.file.clone(), s.mime))
    }

    /// The part as this window's session holds it.
    pub(crate) fn held(&self, window: &str, generation: u64, attachment_id: &str) -> Option<HeldFile> {
        let held = self.0.lock().ok()?;
        let staged = held.iter().rev().find(|s| {
            s.attachment_id == attachment_id && s.owner.window == window && s.owner.generation == generation
        })?;
        Some(staged.file.clone())
    }

    fn release_matching(&self, matches: impl Fn(&Staged) -> bool) {
        let all: VecDeque<Staged> = self.0.lock().map(|mut held| {
            let kept = std::mem::take(&mut *held);
            let (gone, keep) = kept.into_iter().partition(matches);
            *held = keep;
            gone
        }).unwrap_or_default();
        for staged in all {
            let _ = fs::remove_file(&staged.path);
        }
    }

    /// Forget one held part and remove its file. Unknown tokens are a no-op.
    fn release(&self, owner: &PreviewWindow, token: &str) {
        self.release_matching(|staged| staged.token == token && staged.owner == *owner);
    }

    pub(crate) fn release_window(&self, window: &str) {
        self.release_matching(|staged| staged.owner.window == window);
    }

    /// Remove every staged file: the app is leaving.
    pub(crate) fn release_all(&self) {
        let all: Vec<Staged> = self.0.lock().map(|mut held| held.drain(..).collect()).unwrap_or_default();
        for staged in all {
            let _ = fs::remove_file(&staged.path);
        }
    }

    #[cfg(test)]
    fn len(&self) -> usize {
        self.0.lock().map(|h| h.len()).unwrap_or(0)
    }
}

/// Remove every staged file (`<32 hex>.part`) left in the staging folder: at launch nothing is
/// staged yet, so whatever is there was left by a crash, a kill or an update install.
pub(crate) fn sweep_staged(root: &Path) {
    let Ok(entries) = fs::read_dir(root) else { return };
    for entry in entries.flatten() {
        let name = entry.file_name();
        let Some(name) = name.to_str() else { continue };
        let staged = name.len() == 37
            && name.ends_with(".part")
            && name[..32].bytes().all(|b| b.is_ascii_digit() || (b'a'..=b'f').contains(&b));
        if staged && entry.file_type().is_ok_and(|t| t.is_file()) {
            let _ = fs::remove_file(entry.path());
        }
    }
}

/// [`sweep_staged`] over this shell's own staging folder (`engine::manage`, after the build, so a
/// second copy the single-instance rule sends away never reaches it).
pub(crate) fn sweep_at_launch(shell: &Shell) {
    if let Ok(root) = attachment_dir(shell) {
        sweep_staged(&root);
    }
}

/// What a declared type previews as: one of the four raster images, text, or nothing.
fn image_type(mime: &str) -> Option<&'static str> {
    let essence = mime.split(';').next().unwrap_or("").trim().to_ascii_lowercase();
    IMAGE_TYPES.iter().copied().find(|t| *t == essence)
}
fn is_text(mime: &str) -> bool {
    mime.split(';').next().unwrap_or("").trim().to_ascii_lowercase().starts_with("text/")
}

/// A fresh token: 32 lowercase hex characters from the system's random source. Also the held link
/// press's (`engine::LinkAskHeld`).
pub(crate) fn token() -> Result<String, String> {
    let mut raw = [0u8; 16];
    getrandom::fill(&mut raw).map_err(|err| format!("ohmail: this computer would not supply random bytes ({err})"))?;
    Ok(raw.iter().map(|b| format!("{b:02x}")).collect())
}

/// The URL the window loads a token from, in this platform's spelling of a webview scheme.
pub(crate) fn preview_url(token: &str) -> String {
    if cfg!(windows) {
        format!("http://{PREVIEW_SCHEME}.localhost/{token}")
    } else {
        format!("{PREVIEW_SCHEME}://localhost/{token}")
    }
}

/// Stage one attachment, hold it and answer what the window needs of it, always with `{token, size}`:
/// `url` for an image, never its bytes; `text64` for text under the cap, `tooLarge` above it. A refusal of
/// the part is the engine's `{status, code, message, retryable}`.
fn stage_preview(
    engine: &Engine,
    root: &Path,
    previews: &Previews,
    owner: &PreviewWindow,
    attachment_id: &str,
    mime_type: &str,
) -> Result<serde_json::Value, serde_json::Value> {
    let refuse = |text: &str| serde_json::Value::String(format!("ohmail: {text}"));
    if !is_attachment_id(attachment_id) {
        return Err(refuse("this is not an attachment this app can fetch"));
    }
    sweep_attachments(root, ATTACHMENT_KEEP);
    let staged = staging_path(root).map_err(serde_json::Value::String)?;
    let size = match stage_attachment(engine, &staged, attachment_id) {
        Ok(size) => size,
        Err(err) => {
            let _ = fs::remove_file(&staged);
            return Err(err);
        }
    };
    let mime = image_type(mime_type);
    let held = HeldFile::open(root, &staged, size)
        .map_err(|err| refuse(&format!("the staged file could not be opened ({err})")))
        .and_then(|file| {
            let shown = if is_text(mime_type) { text_answer(&file)? } else { serde_json::json!({ "size": size }) };
            Ok((file, shown, token().map_err(serde_json::Value::String)?))
        });
    let (file, mut answer, token) = match held {
        Ok(both) => both,
        Err(err) => {
            let _ = fs::remove_file(&staged);
            return Err(err);
        }
    };
    answer["token"] = token.clone().into();
    if mime.is_some() {
        answer["url"] = preview_url(&token).into();
    }
    previews.insert(Staged {
        owner: owner.clone(), token, attachment_id: attachment_id.to_owned(), path: staged, file, mime,
    });
    Ok(answer)
}

fn text_answer(staged: &HeldFile) -> Result<serde_json::Value, serde_json::Value> {
    use base64::Engine as _;
    let size = staged.size;
    if size > TEXT_PREVIEW_MAX_BYTES {
        return Ok(serde_json::json!({ "size": size, "tooLarge": true }));
    }
    let text = staged.whole()
        .map_err(|err| serde_json::Value::String(format!("ohmail: the staged file could not be read ({err})")))?;
    Ok(serde_json::json!({ "size": size, "text64": base64::engine::general_purpose::STANDARD.encode(&text) }))
}

fn refused(status: StatusCode) -> Response<Vec<u8>> {
    Response::builder().status(status).body(Vec::new()).unwrap_or_default()
}

/// The whole of a held file, only to the window and session it is held for.
fn whole(previews: &Previews, owner: &PreviewWindow, token: &str) -> Option<(Vec<u8>, Option<&'static str>)> {
    if token.len() != 32 || !token.bytes().all(|b| b.is_ascii_digit() || (b'a'..=b'f').contains(&b)) {
        return None;
    }
    let (file, mime) = previews.find(owner, token)?;
    file.whole().ok().map(|body| (body, mime))
}

/// A staged token serves only its window and session, for GET of a picture.
fn answer(previews: &Previews, owner: &PreviewWindow, method: &str, path: &str) -> Response<Vec<u8>> {
    if owner.window != "main" && crate::secondary_window::session(&owner.window).is_none() {
        return refused(StatusCode::FORBIDDEN);
    }
    if method != "GET" {
        return refused(StatusCode::METHOD_NOT_ALLOWED);
    }
    let token = path.strip_prefix('/').unwrap_or("");
    let Some((body, Some(mime))) = whole(previews, owner, token) else { return refused(StatusCode::NOT_FOUND) };
    Response::builder()
        .status(StatusCode::OK)
        .header(header::CONTENT_TYPE, mime)
        .header("X-Content-Type-Options", "nosniff")
        .header(header::CACHE_CONTROL, "no-store")
        .header("Content-Security-Policy", "default-src 'none'; sandbox")
        .body(body)
        .unwrap_or_else(|_| refused(StatusCode::INTERNAL_SERVER_ERROR))
}

/// The scheme's handler (`engine::attach`). The file is read off the UI thread.
pub(crate) fn serve<R: tauri::Runtime>(
    ctx: tauri::UriSchemeContext<'_, R>,
    request: tauri::http::Request<Vec<u8>>,
    responder: tauri::UriSchemeResponder,
) {
    use tauri::Manager;
    let app = ctx.app_handle().clone();
    let label = ctx.webview_label().to_string();
    let method = request.method().as_str().to_string();
    let path = request.uri().path().to_string();
    std::thread::spawn(move || {
        let response = (|| {
            let shell = app.try_state::<Arc<Shell>>()?;
            let (engine, generation) = shell.with_attachment_window(&label, |engine, generation|
                (Arc::clone(engine), generation))?;
            let previews = app.try_state::<Previews>()?;
            let owner = PreviewWindow { window: label.clone(), generation };
            let response = answer(&previews, &owner, &method, &path);
            shell.with_attachment_window(&label, |current, live| {
                (live == generation && Arc::ptr_eq(current, &engine)).then_some(response)
            }).flatten()
        })().unwrap_or_else(|| refused(StatusCode::FORBIDDEN));
        responder.respond(response);
    });
}

/// Stage one attachment and hold it for the calling window. See [`stage_preview`].
#[tauri::command(async)]
pub(crate) async fn stage_attachment_preview<R: tauri::Runtime>(
    window: tauri::WebviewWindow<R>,
    shell: tauri::State<'_, Arc<Shell>>,
    previews: tauri::State<'_, Previews>,
    attachment_id: String,
    mime_type: String,
) -> Result<serde_json::Value, serde_json::Value> {
    let label = window.label();
    let session_ended = || serde_json::Value::String("the attachment session changed".into());
    let (engine, generation) = shell.with_attachment_window(label, |engine, generation|
        (Arc::clone(engine), generation)).ok_or_else(session_ended)?;
    let root = attachment_dir(&shell).map_err(serde_json::Value::String)?;
    let owner = PreviewWindow { window: label.into(), generation };
    let shell = Arc::clone(&shell);
    let previews = previews.inner().clone();
    crate::engine::blocking_engine_call(move || {
        let answer = stage_preview(&engine, &root, &previews, &owner, &attachment_id, &mime_type);
        let current = shell.with_attachment_window(&owner.window, |current, live|
            live == generation && Arc::ptr_eq(current, &engine));
        if current != Some(true) {
            if let Some(token) = answer.as_ref().ok().and_then(|v| v["token"].as_str()) {
                previews.release(&owner, token);
            }
            return Err(session_ended());
        }
        answer
    }).await?
}

/// The bytes of a part held for the calling window, raw: a PDF it parses, a picture it draws in the letter.
#[tauri::command(async)]
pub(crate) async fn read_attachment_preview<R: tauri::Runtime>(
    window: tauri::WebviewWindow<R>,
    shell: tauri::State<'_, Arc<Shell>>,
    previews: tauri::State<'_, Previews>,
    token: String,
) -> Result<tauri::ipc::Response, String> {
    let label = window.label().to_owned();
    let gone = || "ohmail: this file is not held any more".to_string();
    let generation = shell.with_attachment_window(&label, |_, generation| generation).ok_or_else(gone)?;
    let shell = Arc::clone(&shell);
    let previews = previews.inner().clone();
    crate::engine::blocking_engine_call(move || {
        let owner = PreviewWindow { window: label, generation };
        let (body, _) = whole(&previews, &owner, &token).ok_or_else(gone)?;
        let live = shell.with_attachment_window(&owner.window, |_, live| live == generation);
        if live == Some(true) { Ok(tauri::ipc::Response::new(body)) } else { Err(gone()) }
    }).await.map_err(|_| gone())?
}

/// The window lets a part go: remove only its own staged file.
#[tauri::command]
pub(crate) fn release_attachment_preview<R: tauri::Runtime>(
    window: tauri::WebviewWindow<R>,
    shell: tauri::State<'_, Arc<Shell>>,
    previews: tauri::State<'_, Previews>,
    token: String,
) {
    let label = window.label();
    let _ = shell.with_attachment_window(label, |_, generation| {
        previews.release(&PreviewWindow { window: label.into(), generation }, &token);
    });
}
