//! OPENED AGAIN WHILE IT STILL CLOSES: started once more as the last act.
//!
//! The windows of a closing app go at once, and the process stays for the seconds its editors and its engine need. A
//! second start in that time hands its arguments to this copy and ends itself. Showing the window then showed it for a
//! moment, and the mail link or the calendar file went with the process. So this copy keeps what it was handed and, once
//! the engine has left, starts the app with it: the new one meets no engine and no lock of this one.

use std::sync::{Mutex, MutexGuard};

pub struct Reopen(Mutex<Going>);

struct Going {
    closing: bool,
    /// What the new copy is started with, once somebody asked for it.
    args: Option<Vec<String>>,
}

pub static REOPEN: Reopen = Reopen::new();

impl Reopen {
    const fn new() -> Reopen {
        Reopen(Mutex::new(Going { closing: false, args: None }))
    }

    fn lock(&self) -> MutexGuard<'_, Going> {
        self.0.lock().unwrap_or_else(|poisoned| poisoned.into_inner())
    }

    /// The app is on its way out, and does not come back from it.
    pub fn closing(&self) {
        self.lock().closing = true;
    }

    /// Somebody wants the app, with a link, with a file or with nothing. `true` while it closes: kept, and there is
    /// nothing to show here. The newest link or file counts; a plain start takes none away.
    pub fn keep<A: ToString>(&self, args: impl IntoIterator<Item = A>) -> bool {
        let mut going = self.lock();
        if !going.closing {
            return false;
        }
        let args: Vec<String> = args.into_iter().map(|arg| arg.to_string()).collect();
        if going.args.is_none() || !args.is_empty() {
            going.args = Some(args);
        }
        true
    }

    pub fn asked(&self) -> bool {
        self.lock().args.is_some()
    }

    fn take(&self) -> Option<Vec<String>> {
        self.lock().args.take()
    }
}

/// The last act of a copy that was asked for while it closed, as Tauri's own restart starts the next one.
pub fn start_again() {
    let Some(args) = REOPEN.take() else { return };
    crate::inherited_fds::withhold_from_the_restart();
    let started = tauri::process::current_binary(&tauri::Env::default())
        .and_then(|app| std::process::Command::new(app).args(args).spawn());
    // Never what it was started with: a mail link names people.
    crate::engine::log_line(format_args!(
        "opened again while closing: {}",
        if started.is_ok() { "started once more" } else { "the new copy did not start" }
    ));
}

#[cfg(test)]
#[path = "reopen_tests.rs"]
mod tests;
