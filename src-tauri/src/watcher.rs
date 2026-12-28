use crate::storage::StorageEngine;
use notify::{Config, EventKind, RecommendedWatcher, RecursiveMode, Watcher};
use std::path::PathBuf;
use std::sync::{Arc, Mutex};
use tauri::{AppHandle, Emitter};

fn is_relevant_event(event: &notify::Event) -> bool {
    if !matches!(
        event.kind,
        EventKind::Modify(_) | EventKind::Create(_) | EventKind::Remove(_)
    ) {
        return false;
    }
    if event.paths.is_empty() {
        return true;
    }
    event
        .paths
        .iter()
        .any(|p| p.extension().and_then(|e| e.to_str()) != Some("tmp"))
}

/// Watches `./data/notes/` for external edits (e.g. from Obsidian, VS Code, or OneDrive sync)
/// and syncs changes cleanly into SQLite and open frontend windows.
pub fn spawn_notes_watcher(
    app: AppHandle,
    storage: Arc<Mutex<StorageEngine>>,
    notes_dir: PathBuf,
) {
    std::thread::spawn(move || {
        let (tx, rx) = std::sync::mpsc::channel();
        let Ok(mut watcher) = RecommendedWatcher::new(tx, Config::default()) else {
            return;
        };
        if watcher
            .watch(&notes_dir, RecursiveMode::NonRecursive)
            .is_err()
        {
            return;
        }

        while let Ok(res) = rx.recv() {
            let Ok(event) = res else { continue };
            if !is_relevant_event(&event) {
                continue;
            }
            // Debounce and drain burst events from atomic temp-and-rename saves.
            std::thread::sleep(std::time::Duration::from_millis(250));
            while rx.try_recv().is_ok() {}
            let changed = if let Ok(mut guard) = storage.lock() {
                guard.sync_from_disk().unwrap_or(0)
            } else {
                0
            };
            if changed > 0 {
                let _ = app.emit("bq://notes-changed", ());
            }
        }
    });
}
