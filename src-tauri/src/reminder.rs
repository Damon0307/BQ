use crate::storage::StorageEngine;
use std::sync::{Arc, Mutex};
use tauri::{AppHandle, Emitter};
use tauri_plugin_notification::NotificationExt;

/// Background scheduler ticking every 10 seconds to:
/// 1. Fire due note reminders via Windows notifications & live highlight events.
/// 2. Auto-relock idle unlocked encrypted notes after `config.auto_lock_minutes`.
pub fn spawn_reminder_scheduler(app: AppHandle, storage: Arc<Mutex<StorageEngine>>) {
    std::thread::spawn(move || loop {
        std::thread::sleep(std::time::Duration::from_secs(10));

        let (due, relocked_notes) = if let Ok(mut guard) = storage.lock() {
            let due_list = guard.pop_due_reminders().unwrap_or_default();
            let expired = guard.relock_expired_notes();
            (due_list, expired)
        } else {
            (Vec::new(), Vec::new())
        };

        for rem in due {
            let _ = app
                .notification()
                .builder()
                .title("BQ 便签提醒")
                .body(&format!("「{}」定时提醒已到", rem.note_title))
                .show();
            let _ = app.emit("bq://reminder-fired", &rem);
        }

        if !relocked_notes.is_empty() {
            for note in relocked_notes {
                let _ = app.emit("bq://note-updated", &note);
            }
            let _ = app.emit("bq://notes-changed", ());
        }
    });
}
