use crate::markdown::content_hash;
use crate::storage::StorageEngine;
use image::{ImageBuffer, Rgba};
use std::io::Cursor;
use std::sync::atomic::{AtomicBool, AtomicUsize, Ordering};
use std::sync::{Arc, Mutex};
use tauri::{AppHandle, Emitter};

/// Lock-free runtime settings shared between `save_config` and the clipboard monitor thread.
pub struct ClipboardRuntimeConfig {
    pub enabled: AtomicBool,
    pub max_items: AtomicUsize,
}

impl ClipboardRuntimeConfig {
    pub fn new(enabled: bool, max_items: usize) -> Self {
        Self {
            enabled: AtomicBool::new(enabled),
            max_items: AtomicUsize::new(max_items.max(20)),
        }
    }

    pub fn update(&self, enabled: bool, max_items: usize) {
        self.enabled.store(enabled, Ordering::Relaxed);
        self.max_items.store(max_items.max(20), Ordering::Relaxed);
    }
}

#[cfg(target_os = "windows")]
fn clipboard_sequence_number() -> Option<u32> {
    let seq = unsafe { windows::Win32::System::DataExchange::GetClipboardSequenceNumber() };
    if seq == 0 {
        None
    } else {
        Some(seq)
    }
}

#[cfg(not(target_os = "windows"))]
fn clipboard_sequence_number() -> Option<u32> {
    None
}

/// Polls system clipboard changes (text and images) in a low-overhead background thread
/// and stores deduplicated history in portable SQLite so items can be pinned to the desktop in one click.
pub fn spawn_clipboard_monitor(
    app: AppHandle,
    storage: Arc<Mutex<StorageEngine>>,
    cfg: Arc<ClipboardRuntimeConfig>,
) {
    std::thread::spawn(move || {
        let mut last_sig = String::new();
        // Record initial sequence number so we don't ingest stale clipboard data on startup.
        let mut last_seq = clipboard_sequence_number();

        loop {
            std::thread::sleep(std::time::Duration::from_millis(900));

            if !cfg.enabled.load(Ordering::Relaxed) {
                continue;
            }

            if let Some(seq) = clipboard_sequence_number() {
                if Some(seq) == last_seq {
                    continue;
                }
                last_seq = Some(seq);
            }

            let max_items = cfg.max_items.load(Ordering::Relaxed);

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
