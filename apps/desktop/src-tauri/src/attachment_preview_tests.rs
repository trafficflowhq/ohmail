//! The preview's staging and its scheme, against the stand-in engine (`engine_tests.rs`, mode
//! `stage`), which writes the part into the file the shell named exactly as the real one does.

use super::*;
use crate::engine::tests::{quick, wait_for, Fixture};
use crate::engine::EngineState;
use std::time::Duration;

const ID: &str = "0b5e8d3c-1f2a-4c3b-9d8e-7f6a5b4c3d2e";
const MIB: usize = 1024 * 1024;

fn staging_engine(f: &Fixture, bytes: usize, status: Option<u16>) -> Engine {
    let mut launch = f.launch("stage");
    launch.env.push(("FAKE_STAGE_BYTES".into(), bytes.to_string().into()));
    if let Some(s) = status {
        launch.env.push(("FAKE_STAGE_STATUS".into(), s.to_string().into()));
    }
    let engine = Engine::spawn_with(launch, quick());
    wait_for(|| matches!(engine.state(), EngineState::Serving { .. }), Duration::from_secs(10), "Serving");
    engine
}

fn root_of(f: &Fixture) -> PathBuf {
    let root = f.dir.join("opened");
    fs::create_dir_all(&root).expect("root");
    root
}

fn pattern(n: usize) -> Vec<u8> {
    (0..n).map(|i| (i.wrapping_mul(31) & 255) as u8).collect()
}

fn parts_in(root: &Path) -> usize {
    fs::read_dir(root).map(|d| d.flatten().count()).unwrap_or(0)
}

/// The file as held, `size` long by the engine's word.
fn opened(path: &Path, size: u64) -> HeldFile {
    HeldFile::open(path.parent().expect("a folder"), path, size).expect("opened")
}

fn owner(window: &str, generation: u64) -> PreviewWindow {
    PreviewWindow { window: window.into(), generation }
}

fn main_owner() -> PreviewWindow {
    owner("main", 1)
}

fn token_of(v: &serde_json::Value) -> String {
    v["token"].as_str().expect("token").to_string()
}

/// AN 8 AND A 40 MiB PICTURE ARE STAGED AND SERVED WHOLE, by token, as the type staged.
#[test]
fn an_8_and_a_40_mib_image_preview_is_served_whole() {
    for n in [8 * MIB, 40 * MIB] {
        let f = Fixture::new("preview-image");
        let engine = staging_engine(&f, n, None);
        let root = root_of(&f);
        let previews = Previews::default();
        let staged = stage_preview(&engine, &root, &previews, &main_owner(), ID, "image/png").expect("staged");
        assert_eq!(staged["size"], n as u64);
        let token = token_of(&staged);
        assert_eq!(staged["url"], preview_url(&token));
        assert!(staged.get("text64").is_none(), "an image's bytes came back to the window");
        let res = answer(&previews, &main_owner(), "GET", &format!("/{token}"));
        assert_eq!(res.status(), StatusCode::OK);
        assert_eq!(res.headers()[header::CONTENT_TYPE], "image/png");
        assert_eq!(res.headers()["x-content-type-options"], "nosniff");
        assert_eq!(res.headers()["content-security-policy"], "default-src 'none'; sandbox");
        assert!(res.body() == &pattern(n), "the {n}-byte picture was not served whole");
        engine.stop(crate::engine::Leaving::Quit);
    }
}

/// TEXT COMES BACK INLINE UNDER THE CAP, AND ABOVE IT ONLY AS "TOO LARGE"; THE FILE IS HELD FOR A SAVE EITHER WAY.
#[test]
fn text_comes_back_inline_under_the_cap_and_not_above_it() {
    use base64::Engine as _;
    // The value is the measured one (38 MiB of renderer at 2 MiB, 51 at 4), pinned as a number.
    assert_eq!(TEXT_PREVIEW_MAX_BYTES, 2 * 1024 * 1024);
    let cap = TEXT_PREVIEW_MAX_BYTES as usize;
    for (n, inline) in [(MIB, true), (cap, true), (cap + 1, false), (2 * MIB + 1, false), (4 * MIB, false), (40 * MIB, false)] {
        let f = Fixture::new("preview-text");
        let engine = staging_engine(&f, n, None);
        let root = root_of(&f);
        let previews = Previews::default();
        let got = stage_preview(&engine, &root, &previews, &main_owner(), ID, "text/plain; charset=utf-8").expect("staged");
        if inline {
            let text = base64::engine::general_purpose::STANDARD.decode(got["text64"].as_str().expect("text64")).expect("b64");
            assert!(text == pattern(n), "the {n}-byte text did not come back whole");
        } else {
            assert_eq!(got["tooLarge"], true, "{n} bytes came back as text, not as too large");
            assert!(got.get("text64").is_none(), "{n} bytes of text crossed to the window");
        }
        let token = token_of(&got);
        assert!(got.get("url").is_none(), "a text has an address in the window");
        assert_eq!(answer(&previews, &main_owner(), "GET", &format!("/{token}")).status(), StatusCode::NOT_FOUND);
        assert_eq!(parts_in(&root), 1, "the text a save would copy is not held");
        previews.release(&main_owner(), &token);
        assert_eq!((parts_in(&root), previews.len()), (0, 0), "a text let go left its staged file");
        engine.stop(crate::engine::Leaving::Quit);
    }
}

/// A REQUEST FOR ANYTHING BUT A TOKEN THIS PROCESS STAGED IN ITS OWN FOLDER IS REFUSED.
#[test]
fn a_request_outside_the_staging_folder_is_refused() {
    let f = Fixture::new("preview-scope");
    let root = root_of(&f);
    let outside = f.dir.join("outside");
    fs::create_dir_all(&outside).expect("outside");
    let secret = outside.join("secret.png");
    fs::write(&secret, b"not yours").expect("secret");
    let previews = Previews::default();
    let good = "0123456789abcdef0123456789abcdef";
    let inside = root.join(format!("{}.part", "a".repeat(32)));
    fs::write(&inside, b"pixels").expect("inside");
    previews.insert(Staged { owner: main_owner(), token: good.into(), attachment_id: ID.into(), file: opened(&inside, 6), path: inside.clone(), mime: Some("image/png") });
    // A file outside the folder is not opened to be held, nor by a link inside it.
    assert!(HeldFile::open(&root, &secret, 9).is_err(), "a file outside the staging folder was opened");
    #[cfg(any(unix, windows))]
    {
        let link = root.join(format!("{}.part", "c".repeat(32)));
        #[cfg(unix)]
        std::os::unix::fs::symlink(&secret, &link).expect("link");
        // The CI runner is elevated, which creating one needs.
        #[cfg(windows)]
        std::os::windows::fs::symlink_file(&secret, &link).expect("link (needs an elevated or Developer Mode session)");
        assert!(HeldFile::open(&root, &link, 9).is_err(), "what a link leads to was opened");
        fs::remove_file(&link).expect("rm link");
    }
    assert_eq!(answer(&previews, &main_owner(), "GET", &format!("/{good}")).status(), StatusCode::OK);

    let secret_path = secret.to_string_lossy().into_owned();
    for path in [
        "/../../etc/passwd".to_string(),
        "/..%2f..%2fetc%2fpasswd".to_string(),
        "/etc/passwd".to_string(),
        secret_path.clone(),
        format!("/{secret_path}"),
        format!("/{}", good.to_uppercase()),
        format!("/{good}/x"),
        format!("/{good}/../{good}"),
        format!("//{good}"),
        "/00000000000000000000000000000000".to_string(),
        String::new(),
        "/".to_string(),
    ] {
        let res = answer(&previews, &main_owner(), "GET", &path);
        assert_eq!(res.status(), StatusCode::NOT_FOUND, "{path:?} was served");
        assert!(res.body().is_empty(), "{path:?} answered with a body");
    }
    assert_eq!(answer(&previews, &owner("updater", 1), "GET", &format!("/{good}")).status(), StatusCode::FORBIDDEN);
    assert_eq!(answer(&previews, &main_owner(), "POST", &format!("/{good}")).status(), StatusCode::METHOD_NOT_ALLOWED);

    // A staged file grown since is refused too.
    fs::write(&inside, b"pixels and more").expect("grown");
    assert_eq!(answer(&previews, &main_owner(), "GET", &format!("/{good}")).status(), StatusCode::NOT_FOUND);
    assert_eq!(fs::read(&secret).expect("secret"), b"not yours");
}

/// THE STAGED FILE GOES WHEN THE PREVIEW CLOSES, WHEN IT IS EVICTED, AND WHEN THE APP EXITS.
#[test]
fn the_staged_file_is_removed_on_release_eviction_and_exit() {
    let f = Fixture::new("preview-cleanup");
    let engine = staging_engine(&f, 4096, None);
    let root = root_of(&f);
    let previews = Previews::default();
    let a = token_of(&stage_preview(&engine, &root, &previews, &main_owner(), ID, "image/jpeg").expect("a"));
    let b = token_of(&stage_preview(&engine, &root, &previews, &main_owner(), ID, "image/webp").expect("b"));
    assert_eq!(parts_in(&root), 2);
    previews.release(&main_owner(), &a);
    assert_eq!(parts_in(&root), 1, "the closed preview's file stayed");
    assert_eq!(answer(&previews, &main_owner(), "GET", &format!("/{a}")).status(), StatusCode::NOT_FOUND);
    assert_eq!(answer(&previews, &main_owner(), "GET", &format!("/{b}")).status(), StatusCode::OK);
    previews.release(&main_owner(), "0123456789abcdef0123456789abcdef");
    previews.release(&main_owner(), &a);
    assert_eq!(parts_in(&root), 1);
    let more: Vec<String> = (0..PREVIEWS_KEPT)
        .map(|_| token_of(&stage_preview(&engine, &root, &previews, &main_owner(), ID, "image/gif").expect("more")))
        .collect();
    assert_eq!(previews.len(), PREVIEWS_KEPT);
    assert_eq!(parts_in(&root), PREVIEWS_KEPT, "an evicted preview left its file");
    assert_eq!(answer(&previews, &main_owner(), "GET", &format!("/{b}")).status(), StatusCode::NOT_FOUND);
    assert_eq!(answer(&previews, &main_owner(), "GET", &format!("/{}", more[0])).status(), StatusCode::OK);
    previews.release_all();
    assert_eq!(parts_in(&root), 0, "the exit left staged files");
    assert_eq!(previews.len(), 0);
    engine.stop(crate::engine::Leaving::Quit);
}

/// A REFUSED PART IS THE ENGINE'S REFUSAL AND LEAVES NO FILE; A TYPE WITH NO PREVIEW IS HELD AND NEVER SERVED.
#[test]
fn a_refusal_leaves_nothing_and_other_types_are_held_but_never_served() {
    let f = Fixture::new("preview-refused");
    let engine = staging_engine(&f, 4096, Some(413));
    let root = root_of(&f);
    let previews = Previews::default();
    let err = stage_preview(&engine, &root, &previews, &main_owner(), ID, "image/png").expect_err("refused");
    assert_eq!(err["status"], 413);
    assert_eq!(err["code"], "payload_too_large");
    assert_eq!(parts_in(&root), 0);
    engine.stop(crate::engine::Leaving::Quit);

    let f = Fixture::new("preview-types");
    let engine = staging_engine(&f, 4096, None);
    let root = root_of(&f);
    for mime in ["image/svg+xml", "application/pdf", "text/html-ish/../x", "application/octet-stream", ""] {
        let staged = stage_preview(&engine, &root, &previews, &main_owner(), ID, mime).expect("held");
        assert!(staged.get("url").is_none(), "{mime} got an address the window can load");
        let token = token_of(&staged);
        let served = answer(&previews, &main_owner(), "GET", &format!("/{token}"));
        assert_eq!(served.status(), StatusCode::NOT_FOUND, "{mime} was served as a picture");
        assert!(served.body().is_empty());
        let (read, _) = whole(&previews, &main_owner(), &token).expect("the window reads its own held file");
        assert!(read == pattern(4096), "{mime} was not read whole");
        assert!(whole(&previews, &owner("main", 2), &token).is_none(), "another session read the file");
        previews.release(&main_owner(), &token);
        assert!(whole(&previews, &main_owner(), &token).is_none(), "a file let go was read");
    }
    assert!(stage_preview(&engine, &root, &previews, &main_owner(), "../../etc/passwd", "image/png").is_err());
    assert_eq!(parts_in(&root), 0);
    assert_eq!(previews.len(), 0);
    engine.stop(crate::engine::Leaving::Quit);
}

/// A FILE LOOKED AT IS THE FILE SAVED: one stage, then as many saves as are pressed, each the exact bytes under
/// its own name; only for the window, the session and the part it is held for, and never half a file.
#[test]
fn a_save_copies_the_held_file_and_fetches_nothing() {
    let f = Fixture::new("preview-save");
    let engine = staging_engine(&f, 4096, None);
    let root = root_of(&f);
    let downloads = f.dir.join("Downloads");
    fs::create_dir_all(&downloads).expect("downloads");
    let previews = Previews::default();
    let token = token_of(&stage_preview(&engine, &root, &previews, &main_owner(), ID, "image/png").expect("staged"));
    engine.stop(crate::engine::Leaving::Quit);
    // The engine is gone: whatever a save writes now came from the held file.
    let save = |window: &str, generation: u64, id: &str|
        crate::engine::save_held(&previews, window, generation, id, "kiln.png", || Ok(downloads.clone()));
    for name in ["kiln.png", "kiln (2).png"] {
        assert_eq!(save("main", 1, ID).expect("saved"), downloads.join(name).to_string_lossy());
        assert!(fs::read(downloads.join(name)).expect("read") == pattern(4096), "{name} is not the file");
    }
    assert_eq!(answer(&previews, &main_owner(), "GET", &format!("/{token}")).status(), StatusCode::OK, "a save took the picture off the screen");
    for (window, generation, id) in [
        ("secondary-reader-1-one", 1, ID), ("main", 2, ID), ("main", 1, "0b5e8d3c-1f2a-4c3b-9d8e-7f6a5b4c3d2f"),
    ] {
        assert!(save(window, generation, id).is_err(), "{window} {generation} {id} saved a file that is not its own");
    }
    let path = fs::read_dir(&root).expect("staging").flatten().next().expect("one file").path();
    fs::write(&path, b"short").expect("short");
    assert!(save("main", 1, ID).is_err(), "a file cut short was saved");
    assert!(crate::engine::save_held(&previews, "main", 1, ID, "a.png", || Err("no folder".into())).is_err());
    previews.release(&main_owner(), &token);
    assert!(save("main", 1, ID).is_err(), "a file let go was saved");
    assert_eq!(parts_in(&downloads), 2, "a refused save left something in Downloads");
    assert_eq!(parts_in(&root), 0);
}

/// WHAT IS HELD IS THE FILE THAT WAS STAGED, not whatever lies under its name later: a file put in its place, a link
/// or one of its own of the same size, is neither shown nor saved, the staged one still is; and one written over is
/// not given out at all.
#[cfg(unix)]
#[test]
fn a_file_put_in_the_place_of_a_held_one_is_neither_shown_nor_saved() {
    let f = Fixture::new("preview-swapped");
    let engine = staging_engine(&f, 4096, None);
    let root = root_of(&f);
    let downloads = f.dir.join("Downloads");
    fs::create_dir_all(&downloads).expect("downloads");
    let other = f.dir.join("elsewhere");
    fs::write(&other, vec![7u8; 4096]).expect("written");
    let previews = Previews::default();
    let token = token_of(&stage_preview(&engine, &root, &previews, &main_owner(), ID, "image/png").expect("staged"));
    engine.stop(crate::engine::Leaving::Quit);
    let path = fs::read_dir(&root).expect("staging").flatten().next().expect("one file").path();
    let save = || crate::engine::save_held(&previews, "main", 1, ID, "kiln.png", || Ok(downloads.clone()));
    let shown = || answer(&previews, &main_owner(), "GET", &format!("/{token}"));

    fs::remove_file(&path).expect("removed");
    std::os::unix::fs::symlink(&other, &path).expect("linked");
    assert!(shown().body() == &pattern(4096), "what a link leads to was shown");
    assert!(fs::read(save().expect("saved")).expect("read") == pattern(4096), "what a link leads to was saved");
    fs::remove_file(&path).expect("removed");
    fs::copy(&other, &path).expect("replaced");
    assert!(shown().body() == &pattern(4096), "another file of the same size was shown");
    assert!(fs::read(save().expect("saved")).expect("read") == pattern(4096), "another file of the same size was saved");

    let token = {
        let engine = staging_engine(&f, 4096, None);
        let staged = stage_preview(&engine, &root, &previews, &main_owner(), ID, "image/png").expect("staged");
        engine.stop(crate::engine::Leaving::Quit);
        token_of(&staged)
    };
    std::thread::sleep(std::time::Duration::from_millis(30));
    for file in fs::read_dir(&root).expect("staging").flatten() {
        fs::write(file.path(), vec![7u8; 4096]).expect("written over");
    }
    assert_eq!(answer(&previews, &main_owner(), "GET", &format!("/{token}")).status(), StatusCode::NOT_FOUND, "a file written over was shown");
    let before = parts_in(&downloads);
    assert!(save().is_err(), "a file written over was saved");
    assert_eq!(parts_in(&downloads), before, "a refused save left something in Downloads");
}

/// THE BACKSTOP HOLDS A BYTE BOUND TOO: past 512 MiB staged the oldest goes, never the newest.
#[test]
fn the_backstop_evicts_by_bytes_as_well_as_by_count() {
    let f = Fixture::new("preview-bytes");
    let root = root_of(&f);
    let previews = Previews::default();
    let mut paths = Vec::new();
    for i in 0..3u8 {
        let path = root.join(format!("{}.part", format!("{i:x}").repeat(32)));
        fs::write(&path, b"x").expect("staged");
        previews.insert(Staged { owner: main_owner(), token: format!("{i:x}").repeat(32), attachment_id: ID.into(), file: opened(&path, 200 * 1024 * 1024), path: path.clone(), mime: Some("image/png") });
        paths.push(path);
    }
    assert_eq!(previews.len(), 2, "600 MiB staged is over the byte bound");
    assert!(!paths[0].exists() && paths[1].exists() && paths[2].exists(), "the wrong file went");
    let huge = root.join(format!("{}.part", "f".repeat(32)));
    fs::write(&huge, b"x").expect("huge");
    previews.insert(Staged { owner: main_owner(), token: "f".repeat(32), attachment_id: ID.into(), file: opened(&huge, 600 * 1024 * 1024), path: huge.clone(), mime: Some("image/png") });
    assert_eq!(previews.len(), 1, "the newest is kept even alone over the bound");
    assert!(huge.exists());
}

/// THE TOKEN IS 128 BITS FROM THE OS SOURCE: 32 lowercase hex, fresh each time, every position
/// moving (a counter or a clock would hold its leading characters still).
#[test]
fn a_token_is_sixteen_random_bytes() {
    let tokens: Vec<String> = (0..64).map(|_| token().expect("token")).collect();
    let distinct: std::collections::HashSet<&String> = tokens.iter().collect();
    assert_eq!(distinct.len(), tokens.len(), "a token repeated");
    for t in &tokens {
        assert!(t.len() == 32 && t.bytes().all(|b| b.is_ascii_digit() || (b'a'..=b'f').contains(&b)), "{t}");
    }
    for at in 0..32 {
        let seen: std::collections::HashSet<u8> = tokens.iter().map(|t| t.as_bytes()[at]).collect();
        assert!(seen.len() > 1, "position {at} never changed over 64 tokens");
    }
}

/// AT LAUNCH THE STAGED FILES A CRASH OR AN UPDATE LEFT ARE REMOVED, AND NOTHING ELSE.
#[test]
fn the_launch_sweep_takes_only_staged_files() {
    let f = Fixture::new("preview-sweep");
    let root = root_of(&f);
    let left = [root.join(format!("{}.part", "a".repeat(32))), root.join(format!("{}.part", "0123456789abcdef".repeat(2)))];
    for p in &left {
        fs::write(p, b"left").expect("left");
    }
    let other = root.join("notes.txt");
    fs::write(&other, b"keep").expect("other");
    let dir = root.join(format!("{}.part", "b".repeat(32)));
    fs::create_dir_all(&dir).expect("dir");
    // Upper-case hex is not a staged name. A letter no other entry uses: on a case-insensitive
    // filesystem (macOS, Windows) `A…` and `a…` are one file.
    let upper = root.join(format!("{}.part", "C".repeat(32)));
    fs::write(&upper, b"keep").expect("upper");
    sweep_staged(&root);
    assert!(left.iter().all(|p| !p.exists()), "a staged file survived the launch sweep");
    assert!(other.exists() && dir.exists() && upper.exists(), "the sweep took something it never staged");
    sweep_staged(&f.dir.join("absent"));
}

/// THE URL IS THE PLATFORM'S SPELLING OF THIS SCHEME AND CARRIES NOTHING BUT THE TOKEN.
#[test]
fn the_preview_url_names_only_the_token() {
    let t = "0123456789abcdef0123456789abcdef";
    let url = preview_url(t);
    if cfg!(windows) {
        assert_eq!(url, format!("http://attachment-preview.localhost/{t}"));
    } else {
        assert_eq!(url, format!("attachment-preview://localhost/{t}"));
    }
}

#[test]
fn a_secondary_image_is_only_served_and_released_by_its_own_live_window() {
    let f = Fixture::new("preview-two-windows");
    let engine = staging_engine(&f, 4096, None);
    let root = root_of(&f);
    let previews = Previews::default();
    let reader = owner("secondary-reader-4-one", 4);
    let other = owner("secondary-reader-4-two", 4);
    let next = owner("secondary-reader-4-one", 5);
    let staged = stage_preview(&engine, &root, &previews, &reader, ID, "image/png").expect("staged");
    let token = token_of(&staged);
    let path = format!("/{token}");
    for attempt in [other, next, main_owner()] {
        previews.release(&attempt, &token);
        assert_eq!(answer(&previews, &attempt, "GET", &path).status(), StatusCode::NOT_FOUND);
    }
    assert_eq!(answer(&previews, &reader, "GET", &path).status(), StatusCode::OK);
    previews.release_window(&reader.window);
    assert_eq!(answer(&previews, &reader, "GET", &path).status(), StatusCode::NOT_FOUND);
    assert_eq!(parts_in(&root), 0);
    engine.stop(crate::engine::Leaving::Quit);
}
