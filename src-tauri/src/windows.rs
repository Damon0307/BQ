use crate::capture::PendingCapture;
use crate::models::Note;
use crate::storage::StorageEngine;
use crate::win32::{apply_windows_window_polish, set_click_through};
use std::sync::{Arc, Mutex};
use tauri::{
    AppHandle, Emitter, LogicalPosition, LogicalSize, Manager, Position, Size, WebviewUrl,
    WebviewWindowBuilder,
};
use uuid::Uuid;

pub struct AppState {
    pub storage: Arc<Mutex<StorageEngine>>,
    pub capture: Arc<Mutex<PendingCapture>>,
    pub boss_hidden_labels: Arc<Mutex<Vec<String>>>,
    pub boss_active: Arc<Mutex<bool>>,
    pub notes_visible: Arc<Mutex<bool>>,
}

pub fn note_window_label(note_id: &str) -> String {
    let safe: String = note_id
        .chars()
        .filter(|c| c.is_ascii_alphanumeric() || *c == '-' || *c == '_')
        .collect();
    format!("note-{safe}")
}

pub fn open_or_focus_note_window(app: &AppHandle, note: &Note) -> Result<(), String> {
    let label = note_window_label(&note.id);
    if let Some(existing) = app.get_webview_window(&label) {
        let _ = existing.show();
        let _ = existing.unminimize();
        let _ = existing.set_focus();
        return Ok(());
    }

    let url = WebviewUrl::App(format!("index.html#note/{}", note.id).into());
    let height = if note.collapsed { 42.0 } else { note.bounds.h.max(200.0) };
    let width = note.bounds.w.max(240.0);

    let win = WebviewWindowBuilder::new(app, &label, url)
        .title(&note.title)
        .inner_size(width, height)
        .min_inner_size(240.0, 42.0)
        .position(note.bounds.x, note.bounds.y)
        .decorations(false)
        .transparent(true)
        .resizable(true)
        .always_on_top(note.pinned)
        .skip_taskbar(true)
        .shadow(true)
        .build()
        .map_err(|e| format!("Failed to create note window: {e}"))?;

    apply_windows_window_polish(&win);
    if note.click_through {
        let _ = set_click_through(&win, true);
    }
    Ok(())
}

pub fn open_or_focus_hub(app: &AppHandle) -> Result<(), String> {
    if let Some(hub) = app.get_webview_window("hub") {
        let _ = hub.show();
        let _ = hub.unminimize();
        let _ = hub.set_focus();
        return Ok(());
    }
    let win = WebviewWindowBuilder::new(app, "hub", WebviewUrl::App("index.html#hub".into()))
        .title("BQ 便携便签")
        .inner_size(980.0, 680.0)
        .min_inner_size(720.0, 500.0)
        .decorations(false)
        .transparent(true)
        .center()
        .build()
        .map_err(|e| format!("Failed to open hub window: {e}"))?;
    apply_windows_window_polish(&win);
    Ok(())
}

pub fn open_or_focus_clipboard(app: &AppHandle) -> Result<(), String> {
    if let Some(win) = app.get_webview_window("clipboard-panel") {
        let _ = win.show();
        let _ = win.unminimize();
        let _ = win.set_focus();
        return Ok(());
    }
    let win = WebviewWindowBuilder::new(
        app,
        "clipboard-panel",
        WebviewUrl::App("index.html#clipboard".into()),
    )
    .title("BQ 剪贴板历史")
    .inner_size(420.0, 540.0)
    .min_inner_size(340.0, 380.0)
    .decorations(false)
    .transparent(true)
    .always_on_top(true)
    .center()
    .build()
    .map_err(|e| format!("Failed to open clipboard panel: {e}"))?;
    apply_windows_window_polish(&win);
    Ok(())
}

pub fn open_pin_image_window(
    app: &AppHandle,
    asset_rel: &str,
    width: f64,
    height: f64,
    x: f64,
    y: f64,
) -> Result<String, String> {
    let id = Uuid::new_v4().to_string();
    let short: String = id.chars().take(8).collect();
    let label = format!("pin-{short}");
    let encoded_asset = url_encode(asset_rel);
    let url = WebviewUrl::App(format!("index.html#pin-image?asset={encoded_asset}").into());

    let win = WebviewWindowBuilder::new(app, &label, url)
        .title("BQ 贴图")
        .inner_size(width.max(120.0), height.max(90.0))
        .position(x, y)
        .decorations(false)
        .transparent(true)
        .resizable(true)
        .always_on_top(true)
        .skip_taskbar(true)
        .shadow(true)
        .build()
        .map_err(|e| format!("Failed to open pin image window: {e}"))?;

    apply_windows_window_polish(&win);
    Ok(label)
}

pub fn start_screen_capture(app: &AppHandle, state: &AppState) -> Result<(), String> {
    if let Some(existing) = app.get_webview_window("capture-overlay") {
        let _ = existing.close();
    }

    let meta = {
        let mut cap = state.capture.lock().map_err(|e| e.to_string())?;
        cap.capture_now()?
    };

    let win = WebviewWindowBuilder::new(
        app,
        "capture-overlay",
        WebviewUrl::App("index.html#capture".into()),
    )
    .title("BQ 截图贴图")
    .position(meta.origin_x as f64, meta.origin_y as f64)
    .inner_size(meta.width as f64, meta.height as f64)
    .decorations(false)
    .transparent(true)
    .always_on_top(true)
    .skip_taskbar(true)
    .resizable(false)
    .build()
    .map_err(|e| format!("Failed to create capture overlay: {e}"))?;

    let _ = win.set_focus();
    Ok(())
}

/// Boss Key: hides every open BQ window instantly; calling again restores all previously visible windows.
pub fn toggle_boss_key(app: &AppHandle, state: &AppState) -> Result<bool, String> {
    let mut is_active = state.boss_active.lock().map_err(|e| e.to_string())?;
    let mut hidden_list = state.boss_hidden_labels.lock().map_err(|e| e.to_string())?;

    if !*is_active {
        hidden_list.clear();
        for (label, win) in app.webview_windows() {
            if win.is_visible().unwrap_or(false) {
                hidden_list.push(label);
                let _ = win.hide();
            }
        }
        *is_active = true;
        Ok(true)
    } else {
        for label in hidden_list.drain(..) {
            if let Some(win) = app.get_webview_window(&label) {
                let _ = win.show();
            }
        }
        *is_active = false;
        Ok(false)
    }
}

/// Shows or hides all desktop note windows (leaving hub unaffected).
pub fn toggle_all_notes(app: &AppHandle, state: &AppState) -> Result<bool, String> {
    let mut visible = state.notes_visible.lock().map_err(|e| e.to_string())?;
    let next = !*visible;
    for (label, win) in app.webview_windows() {
        if label.starts_with("note-") || label.starts_with("pin-") {
            if next {
                let _ = win.show();
            } else {
                let _ = win.hide();
            }
        }
    }
    *visible = next;
    Ok(next)
}

/// Disables click-through on all open note windows so the user can always reclaim interaction.
pub fn unlock_all_click_through(app: &AppHandle, state: &AppState) -> Result<usize, String> {
    let mut count = 0usize;
    for (label, win) in app.webview_windows() {
        if label.starts_with("note-") {
            let _ = set_click_through(&win, false);
            count += 1;
        }
    }
    if let Ok(mut guard) = state.storage.lock() {
        if let Ok(notes) = guard.list_notes(false) {
            for note in notes {
                if note.click_through {
                    let _ = guard.update_note(crate::models::NoteUpdatePayload {
                        id: note.id,
                        title: None,
                        content: None,
                        skin: None,
                        paper_color: None,
                        ink_variant: None,
                        ink_watermark: None,
                        tags: None,
                        pinned: None,
                        collapsed: None,
                        click_through: Some(false),
                        edge_dock: None,
                        opacity: None,
                        font_size: None,
                        bounds: None,
                        archived: None,
                    });
                }
            }
        }
    }
    let _ = app.emit("bq://notes-changed", ());
    Ok(count)
}

/// Snaps or hides a note window against a screen edge (top / left / right).
pub fn apply_edge_dock(app: &AppHandle, note_id: &str, edge: &str, peek: bool) -> Result<(), String> {
    let label = note_window_label(note_id);
    let Some(win) = app.get_webview_window(&label) else {
        return Ok(());
    };
    let Some(monitor) = win.current_monitor().map_err(|e| e.to_string())? else {
        return Ok(());
    };
    let scale = monitor.scale_factor();
    let mon_w = monitor.size().width as f64 / scale;
    let mon_x = monitor.position().x as f64 / scale;
    let mon_y = monitor.position().y as f64 / scale;
    let cur_pos = win.outer_position().map_err(|e| e.to_string())?;
    let cur_size = win.outer_size().map_err(|e| e.to_string())?;
    let cur_x = cur_pos.x as f64 / scale;
    let cur_y = cur_pos.y as f64 / scale;
    let cur_w = cur_size.width as f64 / scale;
    let cur_h = cur_size.height as f64 / scale;

    let (nx, ny) = match edge {
        "top" => {
            if peek {
                (cur_x, mon_y - cur_h + 10.0)
            } else {
                (cur_x, mon_y)
            }
        }
        "left" => {
            if peek {
                (mon_x - cur_w + 10.0, cur_y)
            } else {
                (mon_x, cur_y)
            }
        }
        "right" => {
            if peek {
                (mon_x + mon_w - 10.0, cur_y)
            } else {
                (mon_x + mon_w - cur_w, cur_y)
            }
        }
        _ => (cur_x, cur_y),
    };

    let _ = win.set_position(Position::Logical(LogicalPosition::new(nx, ny)));
    Ok(())
}

pub fn set_note_window_collapsed(
    app: &AppHandle,
    note_id: &str,
    collapsed: bool,
    expanded_height: f64,
) -> Result<(), String> {
    let label = note_window_label(note_id);
    if let Some(win) = app.get_webview_window(&label) {
        let scale = win.scale_factor().unwrap_or(1.0);
        let size = win.outer_size().map_err(|e| e.to_string())?;
        let cur_w = size.width as f64 / scale;
        let next_h = if collapsed { 44.0 } else { expanded_height.max(240.0) };
        let _ = win.set_size(Size::Logical(LogicalSize::new(cur_w, next_h)));
    }
    Ok(())
}

fn url_encode(input: &str) -> String {
    let mut out = String::with_capacity(input.len());
    for b in input.bytes() {
        match b {
            b'A'..=b'Z' | b'a'..=b'z' | b'0'..=b'9' | b'-' | b'_' | b'.' | b'~' => {
                out.push(b as char);
            }
            _ => out.push_str(&format!("%{b:02X}")),
        }
    }
    out
}
