//! The renderer queue uses the shell's locks because custom-scheme webviews do not all expose Web Locks.
use std::collections::HashMap;
use std::sync::{Arc, Condvar, Mutex};
use std::time::{Duration, Instant};
use tauri::{Runtime, WebviewWindow};

use crate::alerts::Live;
use crate::engine::Shell;
use crate::secondary_window;

const OWNER: &str = "ohmail.engine.";
const WRITE: &str = "write";

#[derive(Default)]
struct Table {
    documents: HashMap<String, u64>,
    last_document: u64,
    held: HashMap<(u64, String), u64>,
}

impl Table {
    fn next_document(&mut self, label: &str) {
        self.last_document += 1;
        self.documents.insert(label.into(), self.last_document);
    }

    fn forget_claims(&mut self, document: u64) -> bool {
        let before = self.held.len();
        self.held.retain(|_, owner| *owner != document);
        before != self.held.len()
    }
}

#[derive(Default)]
pub struct WindowOutboxLocks {
    table: Mutex<Table>,
    changed: Condvar,
}

impl WindowOutboxLocks {
    pub fn register(&self, label: &str) {
        self.table.lock().expect("outbox locks").next_document(label);
    }

    pub fn document(&self, label: &str) -> Option<u64> {
        self.table.lock().expect("outbox locks").documents.get(label).copied()
    }

    /// Reload replaces the renderer while the window label stays the same.
    pub fn start_document(&self, label: &str) -> bool {
        let mut table = self.table.lock().expect("outbox locks");
        let Some(old) = table.documents.get(label).copied() else { return false; };
        table.next_document(label);
        let released = table.forget_claims(old);
        self.changed.notify_all();
        released
    }

    pub fn forget(&self, label: &str) {
        let mut table = self.table.lock().expect("outbox locks");
        if let Some(old) = table.documents.remove(label) {
            table.forget_claims(old);
            self.changed.notify_all();
        }
    }

    fn claim(&self, generation: u64, name: String, label: &str, document: u64) -> Result<(), &'static str> {
        let key = (generation, name);
        let deadline = Instant::now() + Duration::from_secs(5);
        let mut table = self.table.lock().expect("outbox locks");
        while table.documents.get(label) == Some(&document) {
            if !table.held.contains_key(&key) {
                table.held.insert(key, document);
                return Ok(());
            }
            let left = deadline.saturating_duration_since(Instant::now());
            if key.1 != WRITE || left.is_zero() {
                return Err("the outbox is busy");
            }
            (table, _) = self.changed.wait_timeout(table, left).expect("outbox locks");
        }
        Err("the window document ended")
    }

    fn release(&self, generation: u64, name: String, document: u64) {
        let mut table = self.table.lock().expect("outbox locks");
        let key = (generation, name);
        if table.held.get(&key) == Some(&document) {
            table.held.remove(&key);
            self.changed.notify_all();
        }
    }

    fn owners(&self, generation: u64) -> Vec<String> {
        self.table.lock().expect("outbox locks").held.keys()
            .filter(|(session, name)| *session == generation && name.starts_with(OWNER))
            .map(|(_, name)| name.clone()).collect()
    }
}

#[tauri::command(async)]
pub async fn window_outbox_lock<R: Runtime>(
    window: WebviewWindow<R>,
    shell: tauri::State<'_, Arc<Shell>>,
    locks: tauri::State<'_, Arc<WindowOutboxLocks>>,
    scope: String,
    action: String,
    name: Option<String>,
    document: u64,
) -> Result<Vec<String>, &'static str> {
    let label = window.label().to_owned();
    let current = || match shell.live_mailbox() {
        Live::Mailbox(mailbox, generation)
            if mailbox == scope && (label == "main" || secondary_window::session(&label) == Some(generation)) => Some(generation),
        _ => None,
    };
    let generation = current().ok_or("the session ended")?;
    if locks.document(&label) != Some(document) {
        return Err("the window document ended");
    }
    if action == "owners" {
        return Ok(locks.owners(generation));
    }
    let scope_prefix = format!("{OWNER}desktop.{scope}.");
    let name = name.filter(|key| key == WRITE || key.strip_prefix(&scope_prefix).is_some_and(|id|
        id.len() == 36 && id.bytes().all(|c| c.is_ascii_hexdigit() || c == b'-')))
        .ok_or("invalid outbox lock")?;
    match action.as_str() {
        "claim" => {
            let held = Arc::clone(&locks);
            let key = name.clone();
            let window_label = label.clone();
            tauri::async_runtime::spawn_blocking(move || held.claim(generation, key, &window_label, document))
                .await.map_err(|_| "the outbox is unavailable")??;
            if current() != Some(generation) {
                locks.release(generation, name, document);
                return Err("the session ended");
            }
            if locks.document(&label) != Some(document) {
                return Err("the window document ended");
            }
        }
        "release" => locks.release(generation, name, document),
        _ => return Err("invalid outbox action"),
    }
    Ok(Vec::new())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn reload_with_a_surviving_window(reloading: &str, surviving: &str) {
        let locks = WindowOutboxLocks::default();
        let owner = format!("{OWNER}old-document");
        let other_owner = format!("{OWNER}surviving-document");
        locks.register(reloading);
        locks.register(surviving);
        let old = locks.document(reloading).unwrap();
        let survivor = locks.document(surviving).unwrap();
        locks.claim(7, owner.clone(), reloading, old).unwrap();
        locks.claim(7, other_owner.clone(), surviving, survivor).unwrap();
        locks.claim(7, WRITE.into(), reloading, old).unwrap();

        // The same window label serves a new renderer. A write from the survivor can proceed.
        assert!(locks.start_document(reloading));
        assert_eq!(locks.owners(7), vec![other_owner]);
        locks.claim(7, WRITE.into(), surviving, survivor).unwrap();
        locks.claim(7, owner.clone(), surviving, survivor).unwrap();
        locks.release(7, WRITE.into(), survivor);

        let new = locks.document(reloading).unwrap();
        locks.claim(7, WRITE.into(), reloading, new).unwrap();
        locks.release(7, WRITE.into(), old);
        assert!(locks.claim(7, owner, reloading, old).is_err());
        assert_eq!(locks.table.lock().unwrap().held.get(&(7, WRITE.into())), Some(&new));
    }

    #[test]
    fn reloading_main_releases_the_old_documents_queue_and_write_lock() {
        reload_with_a_surviving_window("main", "secondary-mail-7-other");
    }

    #[test]
    fn reloading_a_companion_releases_the_old_documents_queue_and_write_lock() {
        reload_with_a_surviving_window("secondary-mail-7-other", "main");
    }

    #[test]
    fn a_closed_window_releases_its_pending_changes_and_cannot_claim_again() {
        let locks = WindowOutboxLocks::default();
        let name = format!("{OWNER}composer");
        locks.register("composer");
        locks.register("main");
        let writer = locks.document("composer").unwrap();
        let main = locks.document("main").unwrap();
        locks.claim(1, name.clone(), "composer", writer).unwrap();
        locks.release(1, name.clone(), main);
        assert_eq!(locks.owners(1), vec![name.clone()]);
        assert!(locks.owners(2).is_empty());
        locks.forget("composer");
        assert!(locks.owners(1).is_empty());
        assert!(locks.claim(1, name.clone(), "composer", writer).is_err());
        assert!(locks.claim(1, name, "main", main).is_ok());
    }
}
