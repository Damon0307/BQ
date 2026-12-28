use crate::markdown::content_hash;
use crate::storage::StorageEngine;
use image::{ImageBuffer, Rgba};
use std::io::Cursor;
use std::sync::{Arc, Mutex};
use tauri::{AppHandle, Emitter};

/// Polls system clipboard changes (text and images) in a low-overhead background thread
/// and stores deduplicated history in portable SQLite so items can be pinned to the desktop in one click.
pub fn spawn_clipboard_monitor(app: AppHandle, storage: Arc<Mutex<StorageEngine>>) {
    std::thread::spawn(move || {
        let mut last_sig = String::new();

        loop {
            std::thread::sleep(std::time::Duration::from_millis(900));

            let (enabled, max_items) = if let Ok(guard) = storage.lock() {
                let cfg = guard.load_config();
                (cfg.clipboard_monitor_enabled, cfg.clipboard_max_items)
            } else {
                (false, 100)
            };

            if !enabled {
                continue;
            }

            let Ok(mut clipboard) = arboard::Clipboard::new() else {
                // Headless or display-less environment: back off gently.
                std::thread::sleep(std::time::Duration::from_secs(5));
                continue;
            };

            if let Ok(text) = clipboard.get_text() {
                let trimmed = text.trim();
                if !trimmed.is_empty() {
                    let sig = content_hash(&format!("t:{text}"));
                    if sig != last_sig {
                        last_sig = sig;
                        if let Ok(mut guard) = storage.lock() {
                            if let Ok(Some(item)) = guard.add_clipboard_text(&text, max_items) {
                                let _ = app.emit("bq://clipboard-updated", &item);
                            }
                        }
                        continue;
                    }
                }
            }

            if let Ok(img) = clipboard.get_image() {
                let sig = content_hash(&format!(
                    "i:{}x{}:{}",
                    img.width,
                    img.height,
                    img.bytes.len()
                ));
                if sig != last_sig && img.width > 0 && img.height > 0 {
                    last_sig = sig;
                    if let Some(buf) = ImageBuffer::<Rgba<u8>, Vec<u8>>::from_raw(
                        img.width as u32,
                        img.height as u32,
                        img.bytes.into_owned(),
                    ) {
                        let mut png_bytes = Vec::new();
                        if buf
                            .write_to(&mut Cursor::new(&mut png_bytes), image::ImageFormat::Png)
                            .is_ok()
                        {
                            if let Ok(mut guard) = storage.lock() {
                                if let Ok(Some(item)) =
                                    guard.add_clipboard_image(&png_bytes, max_items)
                                {
                                    let _ = app.emit("bq://clipboard-updated", &item);
                                }
                            }
                        }
                    }
                }
            }
        }
    });
}
