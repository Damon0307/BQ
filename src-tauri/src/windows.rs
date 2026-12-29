use crate::capture::PendingCapture;
use crate::clipboard::ClipboardRuntimeConfig;
use crate::models::{Note, NoteBounds, NoteUpdatePayload};
use crate::storage::StorageEngine;
use crate::win32::{apply_windows_window_polish, set_click_through};
use std::collections::HashMap;
use std::sync::mpsc::{self, Sender};
use std::sync::{Arc, Mutex, OnceLock};
use std::time::{Duration, Instant};
use tauri::{
    AppHandle, Emitter, LogicalPosition, LogicalSize, Manager, Position, Size, WebviewUrl,
    WebviewWindowBuilder, WindowEvent,
};
use uuid::Uuid;

pub struct GeometryUpdate {
    pub note_id: String,
    pub x: f64,
    pub y: f64,
    pub w: f64,
    pub h: f64,
    pub edge: Option<String>,
}

pub struct AppState {
    pub storage: Arc<Mutex<StorageEngine>>,
    pub capture: Arc<Mutex<PendingCapture>>,
    pub boss_hidden_labels: Arc<Mutex<Vec<String>>>,
    pub boss_active: Arc<Mutex<bool>>,
    pub notes_visible: Arc<Mutex<bool>>,
    pub geom_tx: Sender<GeometryUpdate>,
    pub clipboard_cfg: Arc<ClipboardRuntimeConfig>,
    pub http_client: reqwest::Client,
    pub market_runtime: Arc<Mutex<crate::market::MarketRuntimeState>>,
    /// Serializes concurrent quote refreshes (background monitor vs manual click vs add-stock)
    /// so price alerts cannot be evaluated twice from stale state and fire duplicate notifications.
    pub market_refresh_lock: Arc<tokio::sync::Mutex<()>>,
}

/// Spawns a lightweight background worker that debounces window move/resize events
/// so Win32 WndProc NEVER blocks on SQLite or Mutex locks.
pub fn spawn_geometry_saver(
    app_handle_slot: Arc<OnceLock<AppHandle>>,
    storage: Arc<Mutex<StorageEngine>>,
) -> Sender<GeometryUpdate> {
    let (tx, rx) = mpsc::channel::<GeometryUpdate>();
    std::thread::spawn(move || {
        let mut pending: HashMap<String, (GeometryUpdate, Instant)> = HashMap::new();
        loop {
            match rx.recv_timeout(Duration::from_millis(200)) {
                Ok(upd) => {
                    pending.insert(upd.note_id.clone(), (upd, Instant::now()));
                }
                Err(mpsc::RecvTimeoutError::Timeout) => {}
                Err(mpsc::RecvTimeoutError::Disconnected) => break,
            }

            let ready_ids: Vec<String> = pending
                .iter()
                .filter(|(_, (_, ts))| ts.elapsed() >= Duration::from_millis(350))
                .map(|(k, _)| k.clone())
                .collect();

            if ready_ids.is_empty() {
                continue;
            }
            let mut cleared_edge_notes: Vec<Note> = Vec::new();
            if let Ok(mut guard) = storage.lock() {
                for id in ready_ids {
                    if let Some((upd, _)) = pending.remove(&id) {
                        let existing = guard.get_note(&upd.note_id).ok().flatten();
                        let existing_h = existing
                            .as_ref()
                            .map(|n| if n.collapsed { n.bounds.h } else { upd.h })
                            .unwrap_or(upd.h);
                        let was_docked = existing
                            .as_ref()
                            .map(|n| n.edge_dock != "none")
                            .unwrap_or(false);
                        let effective_edge = match upd.edge.as_deref() {
                            Some("none") if was_docked => Some("none"),
                            _ => None,
                        };
                        let _ = guard.save_window_geometry_light(
                            &upd.note_id,
                            NoteBounds {
                                x: upd.x,
                                y: upd.y,
                                w: upd.w.max(360.0),
                                h: existing_h.max(200.0),
                            },
                            effective_edge,
                        );
                        if effective_edge == Some("none") {
                            if let Ok(Some(updated)) = guard.get_note(&upd.note_id) {
                                cleared_edge_notes.push(updated);
                            }
                        }
                    }
                }
            }
            if !cleared_edge_notes.is_empty() {
                if let Some(app_handle) = app_handle_slot.get() {
                    for note in cleared_edge_notes {
                        let _ = app_handle.emit("bq://note-updated", &note);
                    }
                }
            }
        }
    });
    tx
}

pub fn note_window_label(note_id: &str) -> String {
    let safe: String = note_id
        .chars()
        .filter(|c| c.is_ascii_alphanumeric() || *c == '-' || *c == '_')
        .collect();
    format!("note-{safe}")
}

/// Safely closes or hides a window without hitting WebView2 IPC close deadlocks on Windows.
/// Main/reusable panels are hidden immediately; ephemeral windows hide in <1ms and destroy async.
pub fn close_window_safe(app: &AppHandle, label: &str) -> Result<(), String> {
    let Some(win) = app.get_webview_window(label) else {
        return Ok(());
    };
    if matches!(label, "hub" | "quick-capture" | "clipboard-panel") {
        let _ = win.hide();
        return Ok(());
    }

    let _ = set_click_through(&win, false);
    let _ = win.hide();

    let app_clone = app.clone();
    let label_owned = label.to_string();
    std::thread::spawn(move || {
        std::thread::sleep(Duration::from_millis(60));
        let app_for_destroy = app_clone.clone();
        let _ = app_clone.run_on_main_thread(move || {
            if let Some(w) = app_for_destroy.get_webview_window(&label_owned) {
                // Guard against destroying a window that the user re-opened within 60ms.
                if !w.is_visible().unwrap_or(false) {
                    let _ = w.destroy();
                }
            }
        });
    });

    Ok(())
}

/// Ensures a note window opens with at least 80px of its title bar inside an available monitor.
fn clamp_note_position(app: &AppHandle, x: f64, y: f64, w: f64, h: f64) -> (f64, f64) {
    if x.is_finite() && y.is_finite() {
        if let Ok(monitors) = app.available_monitors() {
            for m in monitors {
                let s = m.scale_factor();
                let mx = m.position().x as f64 / s;
                let my = m.position().y as f64 / s;
                let mw = m.size().width as f64 / s;
                let mh = m.size().height as f64 / s;
                let horiz_visible = x + w > mx + 80.0 && x < mx + mw - 80.0;
                let top_visible = y >= my - 8.0 && y < my + mh - 48.0;
                if horiz_visible && top_visible {
                    return (x, y);
                }
            }
        }
    }

    if let Ok(Some(m)) = app.primary_monitor() {
        let s = m.scale_factor();
        let mx = m.position().x as f64 / s;
        let my = m.position().y as f64 / s;
        let mw = m.size().width as f64 / s;
        let mh = (m.size().height as f64 / s) - 48.0;
        let max_x = (mx + mw - w).max(mx + 20.0);
        let max_y = (my + mh - h.min(mh)).max(my + 20.0);
        let cx = if x.is_finite() {
            x.clamp(mx + 20.0, max_x)
        } else {
            mx + 100.0
        };
        let cy = if y.is_finite() {
            y.clamp(my + 20.0, max_y)
        } else {
            my + 80.0
        };
        return (cx, cy);
    }

    (100.0, 80.0)
}

pub fn open_or_focus_note_window(app: &AppHandle, note: &Note) -> Result<(), String> {
    let label = note_window_label(&note.id);
    if let Some(existing) = app.get_webview_window(&label) {
        let _ = set_click_through(&existing, note.click_through);
        let _ = existing.set_always_on_top(note.pinned);
        let _ = existing.show();
        let _ = existing.unminimize();
        let _ = existing.set_focus();
        return Ok(());
    }

    let url = WebviewUrl::App(format!("index.html#note/{}", note.id).into());
    let height = if note.collapsed { 44.0 } else { note.bounds.h.max(200.0) };
    let width = note.bounds.w.max(360.0);
    let (safe_x, safe_y) = clamp_note_position(app, note.bounds.x, note.bounds.y, width, height);

    let win = WebviewWindowBuilder::new(app, &label, url)
        .title(&note.title)
        .inner_size(width, height)
        .min_inner_size(360.0, 44.0)
        .position(safe_x, safe_y)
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

    // Non-blocking geometry dispatch (zero Mutex locks on Win32 WndProc thread!).
    // Edge-docking is only activated explicitly by the user; dragging away resets it cleanly.
    let app_clone = app.clone();
    let note_id = note.id.clone();
    let label_clone = label.clone();
    let geom_tx = app.state::<AppState>().geom_tx.clone();
    win.on_window_event(move |event| match event {
        WindowEvent::Moved(_) | WindowEvent::Resized(_) => {
            let Some(w) = app_clone.get_webview_window(&label_clone) else {
                return;
            };
            let Ok(pos) = w.outer_position() else { return };
            let Ok(size) = w.outer_size() else { return };
            let scale = w.scale_factor().unwrap_or(1.0);
            let lx = pos.x as f64 / scale;
            let ly = pos.y as f64 / scale;
            let lw = size.width as f64 / scale;
            let lh = size.height as f64 / scale;

            let mut detected_edge: Option<String> = None;
            if let Ok(Some(mon)) = w.current_monitor() {
                let mscale = mon.scale_factor();
                let mx = mon.position().x as f64 / mscale;
                let my = mon.position().y as f64 / mscale;
                let mw = mon.size().width as f64 / mscale;
                let is_peeking = ly < my - 20.0 || lx < mx - 20.0 || lx > mx + mw - 40.0;
                if is_peeking {
                    // Never persist peeked off-screen coordinates as the window's resting position.
                    return;
                }
                if (ly - my) > 48.0 && (lx - mx) > 48.0 && ((mx + mw) - (lx + lw)) > 48.0 {
                    detected_edge = Some("none".into());
                }
            }

            let _ = geom_tx.send(GeometryUpdate {
                note_id: note_id.clone(),
                x: lx,
                y: ly,
                w: lw,
                h: lh,
                edge: detected_edge,
            });
        }
        _ => {}
    });

    Ok(())
}

pub fn attach_hub_close_handler(win: &tauri::WebviewWindow) {
    let win_clone = win.clone();
    win.on_window_event(move |event| {
        if let WindowEvent::CloseRequested { api, .. } = event {
            api.prevent_close();
            let _ = win_clone.hide();
        }
    });
}

pub fn open_or_focus_hub(app: &AppHandle) -> Result<(), String> {
    if let Some(hub) = app.get_webview_window("hub") {
        if let Some(state) = app.try_state::<AppState>() {
            if let Ok(mut active) = state.boss_active.lock() {
                *active = false;
            }
        }
        let _ = hub.show();
        let _ = hub.unminimize();
        let _ = hub.set_focus();
        return Ok(());
    }
    let win = WebviewWindowBuilder::new(app, "hub", WebviewUrl::App("index.html#hub".into()))
        .title("BQ 财务便签")
        .inner_size(1080.0, 740.0)
        .min_inner_size(760.0, 540.0)
        .decorations(false)
        .transparent(true)
        .center()
        .build()
        .map_err(|e| format!("Failed to open hub window: {e}"))?;
    apply_windows_window_polish(&win);
    attach_hub_close_handler(&win);
    Ok(())
}

pub fn open_or_focus_quick_capture(app: &AppHandle) -> Result<(), String> {
    if let Some(win) = app.get_webview_window("quick-capture") {
        let _ = win.show();
        let _ = win.unminimize();
        let _ = win.center();
        let _ = win.set_focus();
        let _ = app.emit("bq://quick-capture-focus", ());
        return Ok(());
    }
    let win = WebviewWindowBuilder::new(
        app,
        "quick-capture",
        WebviewUrl::App("index.html#quick-capture".into()),
    )
    .title("BQ 快速记一条")
    .inner_size(580.0, 128.0)
    .resizable(false)
    .decorations(false)
    .transparent(true)
    .always_on_top(true)
    .skip_taskbar(true)
    .center()
    .build()
    .map_err(|e| format!("Failed to open quick capture window: {e}"))?;
    apply_windows_window_polish(&win);
    let _ = win.set_focus();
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
        let _ = existing.hide();
        let _ = existing.destroy();
        for _ in 0..15 {
            if app.get_webview_window("capture-overlay").is_none() {
                break;
            }
            std::thread::sleep(Duration::from_millis(20));
        }
    }

    let meta = {
        let mut cap = state.capture.lock().map_err(|e| e.to_string())?;
        cap.capture_now()?
    };

    let scale = app
        .primary_monitor()
        .ok()
        .flatten()
        .map(|m| m.scale_factor())
        .unwrap_or(1.0);
    let logical_x = meta.origin_x as f64 / scale;
    let logical_y = meta.origin_y as f64 / scale;
    let logical_w = (meta.width as f64 / scale).max(1.0);
    let logical_h = (meta.height as f64 / scale).max(1.0);

    let win = WebviewWindowBuilder::new(
        app,
        "capture-overlay",
        WebviewUrl::App("index.html#capture".into()),
    )
    .title("BQ 截图贴图")
    .position(logical_x, logical_y)
    .inner_size(logical_w, logical_h)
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

/// Arranges all currently open desktop note windows into a clean right-column, left-column, or grid layout.
pub fn arrange_desktop_notes(app: &AppHandle, state: &AppState, layout: &str) -> Result<usize, String> {
    let mut note_wins: Vec<(String, tauri::WebviewWindow)> = app
        .webview_windows()
        .into_iter()
        .filter(|(label, _)| label.starts_with("note-"))
        .collect();
    note_wins.sort_by(|a, b| a.0.cmp(&b.0));

    if note_wins.is_empty() {
        return Ok(0);
    }

    let monitor = note_wins[0]
        .1
        .current_monitor()
        .ok()
        .flatten()
        .or_else(|| app.primary_monitor().ok().flatten());
    let (mon_x, mon_y, mon_w, mon_h) = if let Some(m) = monitor {
        let s = m.scale_factor();
        (
            m.position().x as f64 / s,
            m.position().y as f64 / s,
            m.size().width as f64 / s,
            (m.size().height as f64 / s) - 56.0, // reserve taskbar height
        )
    } else {
        (0.0, 0.0, 1440.0, 840.0)
    };

    let gap = 16.0;
    let card_w = 380.0;
    let card_h = 360.0;

    for (idx, (_label, win)) in note_wins.iter().enumerate() {
        let (x, y) = match layout {
            "left" => {
                let per_col = ((mon_h - gap) / (card_h + gap)).floor().max(1.0) as usize;
                let col = idx / per_col;
                let row = idx % per_col;
                (
                    mon_x + gap + col as f64 * (card_w + gap),
                    mon_y + gap + row as f64 * (card_h + gap),
                )
            }
            "grid" => {
                let cols = ((mon_w - gap) / (card_w + gap)).floor().max(1.0) as usize;
                let col = idx % cols;
                let row = idx / cols;
                (
                    mon_x + gap + col as f64 * (card_w + gap),
                    mon_y + gap + row as f64 * (card_h + gap),
                )
            }
            _ => {
                // default: neatly tiled along the right edge
                let per_col = ((mon_h - gap) / (card_h + gap)).floor().max(1.0) as usize;
                let col = idx / per_col;
                let row = idx % per_col;
                (
                    mon_x + mon_w - gap - card_w - col as f64 * (card_w + gap),
                    mon_y + gap + row as f64 * (card_h + gap),
                )
            }
        };
        let _ = win.set_size(Size::Logical(LogicalSize::new(card_w, card_h)));
        let _ = win.set_position(Position::Logical(LogicalPosition::new(x, y)));
        let _ = win.show();
    }

    let _ = state;
    let _ = app.emit("bq://notes-changed", ());
    Ok(note_wins.len())
}

/// Switches the active desktop workspace: shows notes belonging to the selected workspace
/// and hides open note windows belonging to other workspaces.
pub fn switch_desktop_workspace(
    app: &AppHandle,
    state: &AppState,
    workspace: &str,
) -> Result<usize, String> {
    let notes = {
        let guard = state.storage.lock().map_err(|e| e.to_string())?;
        let mut cfg = guard.load_config();
        cfg.active_workspace = workspace.to_string();
        let _ = guard.save_config(&cfg);
        guard.list_notes(false)?
    };

    let mut shown = 0usize;
    for note in notes {
        if note.archived {
            continue;
        }
        let label = note_window_label(&note.id);
        let matches = workspace == "全部" || note.workspace == workspace;
        if matches {
            if let Some(win) = app.get_webview_window(&label) {
                let _ = win.show();
                shown += 1;
            }
        } else if let Some(win) = app.get_webview_window(&label) {
            let _ = win.hide();
        }
    }

    let _ = app.emit("bq://notes-changed", ());
    Ok(shown)
}

/// Boss Key: hides every open BQ window instantly; calling again restores all previously visible windows.
pub fn toggle_boss_key(app: &AppHandle, state: &AppState) -> Result<bool, String> {
    let mut is_active = state.boss_active.lock().map_err(|e| e.to_string())?;
    let mut hidden_list = state.boss_hidden_labels.lock().map_err(|e| e.to_string())?;

    let any_visible = app
        .webview_windows()
        .values()
        .any(|w| w.is_visible().unwrap_or(false));

    if !*is_active || any_visible {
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
                    let _ = guard.update_note(NoteUpdatePayload {
                        id: note.id,
                        title: None,
                        content: None,
                        skin: None,
                        paper_color: None,
                        celadon_watermark: None,
                        ink_variant: None,
                        ink_watermark: None,
                        workspace: None,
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
