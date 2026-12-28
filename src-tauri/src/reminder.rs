use crate::storage::StorageEngine;
use std::sync::{Arc, Mutex};
use tauri::{AppHandle, Emitter};
use tauri_plugin_notification::NotificationExt;

/// Background scheduler that checks due note reminders every 10 seconds,
/// fires native Windows notifications, and notifies the frontend to highlight the note.
pub fn spawn_reminder_scheduler(app: AppHandle, storage: Arc<Mutex<StorageEngine>>) {
    std::thread::spawn(move || loop {
        std::thread::sleep(std::time::Duration::from_secs(10));

        let due = if let Ok(mut guard) = storage.lock() {
            guard.pop_due_reminders().unwrap_or_default()
        } else {
            Vec::new()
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
    });
}
