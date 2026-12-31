use crate::capture::PendingCapture;
use crate::clipboard::ClipboardRuntimeConfig;
use crate::models::{HubWindowState, Note, NoteBounds, NoteUpdatePayload};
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

#[derive(Debug, Clone)]
pub struct HubGeometryUpdate {
    /// Restored (unmaximized) logical bounds. `None` when the window is maximized so we preserve
    /// the previously known restored dimensions instead of clobbering them with screen size.
    pub restored_bounds: Option<(f64, f64, f64, f64)>,
    pub maximized: bool,
    pub monitor_name: Option<String>,
    pub monitor_x: Option<f64>,
    pub monitor_y: Option<f64>,
}

#[derive(Debug, Clone, PartialEq)]
pub struct MonitorRect {
    pub name: Option<String>,
    pub x: f64,
    pub y: f64,
    pub w: f64,
    pub h: f64,
    pub is_primary: bool,
}

#[derive(Debug, Clone, PartialEq)]
pub struct ResolvedHubPlacement {
    pub x: f64,
    pub y: f64,
    pub w: f64,
    pub h: f64,
    pub maximized: bool,
    pub fell_back_to_primary: bool,
}

pub struct AppState {
    pub storage: Arc<Mutex<StorageEngine>>,
    pub capture: Arc<Mutex<PendingCapture>>,
    pub boss_hidden_labels: Arc<Mutex<Vec<String>>>,
    pub boss_active: Arc<Mutex<bool>>,
    pub notes_visible: Arc<Mutex<bool>>,
    pub geom_tx: Sender<GeometryUpdate>,
    pub hub_geom_tx: Sender<HubGeometryUpdate>,
    pub last_hub_state: Arc<Mutex<Option<HubWindowState>>>,
    pub clipboard_cfg: Arc<ClipboardRuntimeConfig>,
    pub keep_awake: Arc<crate::win32::KeepAwakeController>,
    pub http_client: reqwest::Client,
    pub market_runtime: Arc<Mutex<crate::market::MarketRuntimeState>>,
    /// Serializes concurrent quote refreshes (background monitor vs manual click vs add-stock)
    /// so price alerts cannot be evaluated twice from stale state and fire duplicate notifications.
    pub market_refresh_lock: Arc<tokio::sync::Mutex<()>>,
}

fn merge_hub_geometry(
    prev: Option<&HubWindowState>,
    upd: &HubGeometryUpdate,
) -> HubWindowState {
    let (x, y, w, h) = match upd.restored_bounds {
        Some((rx, ry, rw, rh)) => (rx, ry, rw.max(760.0), rh.max(540.0)),
        None => prev
            .map(|p| (p.x, p.y, p.w.max(760.0), p.h.max(540.0)))
            .unwrap_or((120.0, 80.0, 1080.0, 740.0)),
    };
    HubWindowState {
        x,
        y,
        w,
        h,
        maximized: upd.maximized,
        monitor_name: upd
            .monitor_name
            .clone()
            .or_else(|| prev.and_then(|p| p.monitor_name.clone())),
        monitor_x: upd.monitor_x.or_else(|| prev.and_then(|p| p.monitor_x)),
        monitor_y: upd.monitor_y.or_else(|| prev.and_then(|p| p.monitor_y)),
    }
}

/// Spawns a debounced background worker for Hub window position/size/maximized/monitor persistence
/// so Win32 WndProc NEVER blocks on Mutex locks or config.json disk writes.
pub fn spawn_hub_geometry_saver(
    storage: Arc<Mutex<StorageEngine>>,
    last_hub_state: Arc<Mutex<Option<HubWindowState>>>,
) -> Sender<HubGeometryUpdate> {
    let (tx, rx) = mpsc::channel::<HubGeometryUpdate>();
    std::thread::spawn(move || {
        let mut pending: Option<(HubWindowState, Instant)> = None;
        loop {
            match rx.recv_timeout(Duration::from_millis(180)) {
                Ok(upd) => {
                    let merged = {
                        let mut slot = last_hub_state.lock().ok();
                        let prev = slot.as_ref().and_then(|g| g.as_ref());
                        let next = merge_hub_geometry(prev, &upd);
                        if let Some(ref mut g) = slot {
                            **g = Some(next.clone());
                        }
                        next
                    };
                    pending = Some((merged, Instant::now()));
                }
                Err(mpsc::RecvTimeoutError::Timeout) => {}
                Err(mpsc::RecvTimeoutError::Disconnected) => break,
            }

            if let Some((_, ts)) = &pending {
                if ts.elapsed() >= Duration::from_millis(300) {
                    if let Some((state_to_save, _)) = pending.take() {
                        if let Ok(guard) = storage.lock() {
                            let _ = guard.update_hub_window_state(state_to_save);
                        }
                    }
                }
            }
        }
    });
    tx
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
    if label == "hub" {
        let _ = capture_and_flush_hub_state(app);
        let _ = win.hide();
        return Ok(());
    }
    if matches!(label, "quick-capture" | "clipboard-panel") {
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

pub const DEFAULT_HUB_W: f64 = 1080.0;
pub const DEFAULT_HUB_H: f64 = 740.0;
pub const MIN_HUB_W: f64 = 760.0;
pub const MIN_HUB_H: f64 = 540.0;
const TASKBAR_RESERVE_H: f64 = 48.0;

pub fn collect_monitor_rects(app: &AppHandle) -> Vec<MonitorRect> {
    let primary_sig = app
        .primary_monitor()
        .ok()
        .flatten()
        .map(|m| (m.position().x, m.position().y, m.size().width, m.size().height));

    let mut rects: Vec<MonitorRect> = app
        .available_monitors()
        .unwrap_or_default()
        .into_iter()
        .map(|m| {
            let s = m.scale_factor().max(0.5);
            let sig = (m.position().x, m.position().y, m.size().width, m.size().height);
            MonitorRect {
                name: m.name().cloned(),
                x: m.position().x as f64 / s,
                y: m.position().y as f64 / s,
                w: m.size().width as f64 / s,
                h: m.size().height as f64 / s,
                is_primary: primary_sig.map(|p| p == sig).unwrap_or(false),
            }
        })
        .collect();

    if !rects.is_empty() && !rects.iter().any(|r| r.is_primary) {
        rects[0].is_primary = true;
    }
    rects
}

fn pick_primary_monitor(monitors: &[MonitorRect]) -> Option<&MonitorRect> {
    monitors
        .iter()
        .find(|m| m.is_primary)
        .or_else(|| monitors.first())
}

fn monitor_usable_area(m: &MonitorRect) -> (f64, f64, f64, f64) {
    let mw = m.w.max(320.0);
    let mh = (m.h - TASKBAR_RESERVE_H).max(240.0);
    (m.x, m.y, mw, mh)
}

fn clamp_hub_size_to_monitor(w: f64, h: f64, m: &MonitorRect) -> (f64, f64) {
    let (_, _, mw, mh) = monitor_usable_area(m);
    let pad = 24.0;
    let max_w = (mw - pad).max(320.0);
    let max_h = (mh - pad).max(240.0);
    let cw = w.clamp(MIN_HUB_W.min(max_w), max_w);
    let ch = h.clamp(MIN_HUB_H.min(max_h), max_h);
    (cw, ch)
}

fn center_in_monitor(w: f64, h: f64, m: &MonitorRect) -> (f64, f64, f64, f64) {
    let (mx, my, mw, mh) = monitor_usable_area(m);
    let (cw, ch) = clamp_hub_size_to_monitor(w, h, m);
    let cx = mx + ((mw - cw) / 2.0).max(0.0);
    let cy = my + ((mh - ch) / 2.0).max(0.0);
    (cx, cy, cw, ch)
}

fn clamp_hub_rect_to_monitor(x: f64, y: f64, w: f64, h: f64, m: &MonitorRect) -> (f64, f64, f64, f64) {
    let (mx, my, mw, mh) = monitor_usable_area(m);
    let (cw, ch) = clamp_hub_size_to_monitor(w, h, m);
    let max_x = (mx + mw - cw).max(mx);
    let max_y = (my + mh - ch).max(my);
    let cx = x.clamp(mx, max_x);
    let cy = y.clamp(my, max_y);
    (cx, cy, cw, ch)
}

fn find_matching_monitor<'a>(
    saved: &HubWindowState,
    monitors: &'a [MonitorRect],
) -> Option<&'a MonitorRect> {
    // 1. Prefer exact monitor identity when saved monitor coordinates / name match an active display.
    let has_monitor_hint = saved.monitor_name.is_some()
        || (saved.monitor_x.is_some() && saved.monitor_y.is_some());

    if has_monitor_hint {
        // Match by name + approximate origin first (handles multi-monitor setups with distinct names).
        if let (Some(ref name), Some(smx), Some(smy)) =
            (&saved.monitor_name, saved.monitor_x, saved.monitor_y)
        {
            if let Some(m) = monitors.iter().find(|m| {
                m.name.as_deref() == Some(name.as_str())
                    && (m.x - smx).abs() <= 96.0
                    && (m.y - smy).abs() <= 96.0
            }) {
                return Some(m);
            }
        }
        // Match by monitor name alone (e.g. resolution or scale changed on the same connected display).
        if let Some(ref name) = saved.monitor_name {
            if let Some(m) = monitors
                .iter()
                .find(|m| m.name.as_deref() == Some(name.as_str()))
            {
                return Some(m);
            }
        }
        // Match by saved monitor origin when names are unavailable or changed.
        if let (Some(smx), Some(smy)) = (saved.monitor_x, saved.monitor_y) {
            if let Some(m) = monitors
                .iter()
                .find(|m| (m.x - smx).abs() <= 96.0 && (m.y - smy).abs() <= 96.0)
            {
                return Some(m);
            }
        }
        // Saved monitor is explicitly gone (unplugged). Only stay if the window was non-maximized
        // AND its actual saved titlebar center still lands clearly inside a remaining monitor.
        if saved.maximized {
            return None;
        }
    }

    // 2. Fallback: find monitor containing the saved window's titlebar center.
    let title_cx = saved.x + saved.w * 0.5;
    let title_cy = saved.y + 22.0;
    monitors.iter().find(|m| {
        let (mx, my, mw, mh) = monitor_usable_area(m);
        title_cx >= mx && title_cx <= mx + mw && title_cy >= my && title_cy <= my + mh
    })
}

/// Resolves Hub window placement from persisted state and currently attached monitors.
/// Guarantees that when a saved secondary monitor is unplugged (or bounds are invalid/off-screen),
/// the Hub returns cleanly into the primary monitor's visible area with titlebar and close button usable.
pub fn resolve_hub_window_placement(
    saved: Option<&HubWindowState>,
    monitors: &[MonitorRect],
) -> ResolvedHubPlacement {
    let Some(primary) = pick_primary_monitor(monitors) else {
        if let Some(s) = saved.filter(|s| {
            s.x.is_finite()
                && s.y.is_finite()
                && s.w.is_finite()
                && s.h.is_finite()
                && s.w >= MIN_HUB_W
                && s.h >= MIN_HUB_H
        }) {
            return ResolvedHubPlacement {
                x: s.x,
                y: s.y,
                w: s.w,
                h: s.h,
                maximized: s.maximized,
                fell_back_to_primary: false,
            };
        }
        return ResolvedHubPlacement {
            x: 120.0,
            y: 80.0,
            w: DEFAULT_HUB_W,
            h: DEFAULT_HUB_H,
            maximized: false,
            fell_back_to_primary: false,
        };
    };

    let Some(s) = saved.filter(|s| {
        s.x.is_finite()
            && s.y.is_finite()
            && s.w.is_finite()
            && s.h.is_finite()
            && s.w > 100.0
            && s.h > 100.0
            && s.x > -10000.0
            && s.y > -10000.0
    }) else {
        let (x, y, w, h) = center_in_monitor(DEFAULT_HUB_W, DEFAULT_HUB_H, primary);
        return ResolvedHubPlacement {
            x,
            y,
            w,
            h,
            maximized: false,
            fell_back_to_primary: false,
        };
    };

    if let Some(target_mon) = find_matching_monitor(s, monitors) {
        let (x, y, w, h) = clamp_hub_rect_to_monitor(s.x, s.y, s.w, s.h, target_mon);
        ResolvedHubPlacement {
            x,
            y,
            w,
            h,
            maximized: s.maximized,
            fell_back_to_primary: false,
        }
    } else {
        // Saved monitor was disconnected or coordinates are completely off-screen:
        // return centered inside the primary monitor's visible area with titlebar & close button accessible.
        let (x, y, w, h) = center_in_monitor(s.w, s.h, primary);
        ResolvedHubPlacement {
            x,
            y,
            w,
            h,
            maximized: false,
            fell_back_to_primary: true,
        }
    }
}

/// Pure position resolver for sticky note windows: guarantees both titlebar top and right-side
/// close button stay inside an available monitor's visible area.
pub fn resolve_note_position(
    x: f64,
    y: f64,
    w: f64,
    h: f64,
    monitors: &[MonitorRect],
) -> (f64, f64) {
    if x.is_finite() && y.is_finite() && x > -10000.0 && y > -10000.0 {
        for m in monitors {
            let (mx, my, mw, mh) = monitor_usable_area(m);
            let right_edge = x + w;
            let close_btn_visible = right_edge >= mx + 96.0 && right_edge <= mx + mw + 8.0;
            let left_reasonable = x >= mx - (w - 160.0).max(0.0) && x <= mx + mw - 120.0;
            let top_visible = y >= my - 4.0 && y <= my + mh - 44.0;
            if close_btn_visible && left_reasonable && top_visible {
                return (x, y);
            }
        }
    }

    if let Some(primary) = pick_primary_monitor(monitors) {
        let (mx, my, mw, mh) = monitor_usable_area(primary);
        let max_x = (mx + mw - w).max(mx + 20.0);
        let max_y = (my + mh - h.min(mh)).max(my + 20.0);
        let cx = if x.is_finite() && x > -10000.0 {
            x.clamp(mx + 20.0, max_x)
        } else {
            mx + 100.0
        };
        let cy = if y.is_finite() && y > -10000.0 {
            y.clamp(my + 20.0, max_y)
        } else {
            my + 80.0
        };
        return (cx, cy);
    }

    (100.0, 80.0)
}

/// Ensures a note window opens with its title bar and close button inside an available monitor.
fn clamp_note_position(app: &AppHandle, x: f64, y: f64, w: f64, h: f64) -> (f64, f64) {
    let monitors = collect_monitor_rects(app);
    resolve_note_position(x, y, w, h, &monitors)
}

fn read_hub_geometry_update(win: &tauri::WebviewWindow) -> Option<HubGeometryUpdate> {
    if !win.is_visible().unwrap_or(false) || win.is_minimized().unwrap_or(false) {
        return None;
    }
    let maximized = win.is_maximized().unwrap_or(false);
    let mon = win.current_monitor().ok().flatten();
    let (monitor_name, monitor_x, monitor_y) = match mon {
        Some(m) => {
            let ms = m.scale_factor().max(0.5);
            (
                m.name().cloned(),
                Some(m.position().x as f64 / ms),
                Some(m.position().y as f64 / ms),
            )
        }
        None => (None, None, None),
    };

    let restored_bounds = if maximized {
        None
    } else {
        let pos = win.outer_position().ok()?;
        let size = win.inner_size().ok().or_else(|| win.outer_size().ok())?;
        let scale = win.scale_factor().unwrap_or(1.0).max(0.5);
        let lx = pos.x as f64 / scale;
        let ly = pos.y as f64 / scale;
        let lw = size.width as f64 / scale;
        let lh = size.height as f64 / scale;
        if !lx.is_finite()
            || !ly.is_finite()
            || !lw.is_finite()
            || !lh.is_finite()
            || lx < -10000.0
            || ly < -10000.0
            || lw < 200.0
            || lh < 160.0
        {
            return None;
        }
        Some((lx, ly, lw, lh))
    };

    Some(HubGeometryUpdate {
        restored_bounds,
        maximized,
        monitor_name,
        monitor_x,
        monitor_y,
    })
}

/// Immediately reads the Hub window's current geometry/maximized/monitor state and flushes it to config.json.
/// Call from off-WndProc contexts (async commands, close_window_safe, tray quit).
pub fn capture_and_flush_hub_state(app: &AppHandle) -> Result<Option<HubWindowState>, String> {
    let Some(state) = app.try_state::<AppState>() else {
        return Ok(None);
    };
    let Some(hub) = app.get_webview_window("hub") else {
        return Ok(None);
    };

    let next_state = if let Some(upd) = read_hub_geometry_update(&hub) {
        let mut slot = state.last_hub_state.lock().map_err(|e| e.to_string())?;
        let merged = merge_hub_geometry(slot.as_ref(), &upd);
        *slot = Some(merged.clone());
        Some(merged)
    } else {
        state
            .last_hub_state
            .lock()
            .map_err(|e| e.to_string())?
            .clone()
    };

    if let Some(ref to_save) = next_state {
        if let Ok(guard) = state.storage.lock() {
            let _ = guard.update_hub_window_state(to_save.clone());
        }
    }
    Ok(next_state)
}

/// Applies persisted Hub size/position/maximized state with multi-monitor safety fallback.
/// Must be called before showing Hub on startup so the window never flashes off-screen or jumps.
pub fn apply_hub_window_placement(app: &AppHandle, hub: &tauri::WebviewWindow) {
    let saved = app.try_state::<AppState>().and_then(|st| {
        st.storage
            .lock()
            .ok()
            .and_then(|g| g.load_config().hub_window)
    });
    let monitors = collect_monitor_rects(app);
    let placement = resolve_hub_window_placement(saved.as_ref(), &monitors);

    let _ = hub.unmaximize();
    let _ = hub.set_size(Size::Logical(LogicalSize::new(placement.w, placement.h)));
    let _ = hub.set_position(Position::Logical(LogicalPosition::new(
        placement.x,
        placement.y,
    )));
    if placement.maximized {
        let _ = hub.maximize();
    }

    // Seed in-memory last_hub_state so subsequent maximize/restore events always have valid restored bounds.
    let target_mon = if placement.fell_back_to_primary {
        pick_primary_monitor(&monitors)
    } else {
        saved
            .as_ref()
            .and_then(|s| find_matching_monitor(s, &monitors))
            .or_else(|| pick_primary_monitor(&monitors))
    };
    let seeded = HubWindowState {
        x: placement.x,
        y: placement.y,
        w: placement.w,
        h: placement.h,
        maximized: placement.maximized,
        monitor_name: target_mon.and_then(|m| m.name.clone()),
        monitor_x: target_mon.map(|m| m.x),
        monitor_y: target_mon.map(|m| m.y),
    };
    if let Some(st) = app.try_state::<AppState>() {
        if let Ok(mut slot) = st.last_hub_state.lock() {
            *slot = Some(seeded.clone());
        }
        if placement.fell_back_to_primary {
            if let Ok(guard) = st.storage.lock() {
                let _ = guard.update_hub_window_state(seeded);
            }
        }
    }
}

fn ensure_hub_on_visible_monitor(app: &AppHandle, hub: &tauri::WebviewWindow) {
    let monitors = collect_monitor_rects(app);
    if monitors.is_empty() {
        return;
    }
    let scale = hub.scale_factor().unwrap_or(1.0).max(0.5);
    let Ok(pos) = hub.outer_position() else {
        return;
    };
    let Ok(size) = hub.inner_size().or_else(|_| hub.outer_size()) else {
        return;
    };
    let lx = pos.x as f64 / scale;
    let ly = pos.y as f64 / scale;
    let lw = size.width as f64 / scale;
    let lh = size.height as f64 / scale;
    let title_cx = lx + lw * 0.5;
    let title_cy = ly + 22.0;
    let on_any_monitor = monitors.iter().any(|m| {
        let (mx, my, mw, mh) = monitor_usable_area(m);
        title_cx >= mx && title_cx <= mx + mw && title_cy >= my && title_cy <= my + mh
    });
    if !on_any_monitor || lx < -10000.0 || ly < -10000.0 {
        let Some(primary) = pick_primary_monitor(&monitors) else {
            return;
        };
        let (rx, ry, rw, rh) = center_in_monitor(
            if lw >= MIN_HUB_W { lw } else { DEFAULT_HUB_W },
            if lh >= MIN_HUB_H { lh } else { DEFAULT_HUB_H },
            primary,
        );
        let _ = hub.unmaximize();
        let _ = hub.set_size(Size::Logical(LogicalSize::new(rw, rh)));
        let _ = hub.set_position(Position::Logical(LogicalPosition::new(rx, ry)));
    }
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

/// Attaches non-blocking close + move/resize handlers to the Hub window so closing hides to tray
/// and window geometry/maximized/monitor changes are debounced to disk without touching Mutexes on WndProc.
pub fn attach_hub_window_handlers(app: &AppHandle, win: &tauri::WebviewWindow) {
    let win_clone = win.clone();
    let hub_geom_tx = app.state::<AppState>().hub_geom_tx.clone();
    win.on_window_event(move |event| match event {
        WindowEvent::CloseRequested { api, .. } => {
            api.prevent_close();
            if let Some(upd) = read_hub_geometry_update(&win_clone) {
                let _ = hub_geom_tx.send(upd);
            }
            let _ = win_clone.hide();
        }
        WindowEvent::Moved(_) | WindowEvent::Resized(_) => {
            if let Some(upd) = read_hub_geometry_update(&win_clone) {
                let _ = hub_geom_tx.send(upd);
            }
        }
        _ => {}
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
        ensure_hub_on_visible_monitor(app, &hub);
        let _ = hub.set_focus();
        return Ok(());
    }
    let saved = app.try_state::<AppState>().and_then(|st| {
        st.storage
            .lock()
            .ok()
            .and_then(|g| g.load_config().hub_window)
    });
    let monitors = collect_monitor_rects(app);
    let placement = resolve_hub_window_placement(saved.as_ref(), &monitors);

    let win = WebviewWindowBuilder::new(app, "hub", WebviewUrl::App("index.html#hub".into()))
        .title("BQ 便携便签")
        .inner_size(placement.w, placement.h)
        .min_inner_size(MIN_HUB_W, MIN_HUB_H)
        .position(placement.x, placement.y)
        .decorations(false)
        .transparent(true)
        .visible(false)
        .build()
        .map_err(|e| format!("Failed to open hub window: {e}"))?;
    apply_windows_window_polish(&win);
    apply_hub_window_placement(app, &win);
    attach_hub_window_handlers(app, &win);
    let _ = win.show();
    let _ = win.set_focus();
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

#[cfg(test)]
mod tests {
    use super::*;

    fn primary_1080p() -> MonitorRect {
        MonitorRect {
            name: Some("DISPLAY1".into()),
            x: 0.0,
            y: 0.0,
            w: 1920.0,
            h: 1080.0,
            is_primary: true,
        }
    }

    fn secondary_right_1440p() -> MonitorRect {
        MonitorRect {
            name: Some("DISPLAY2".into()),
            x: 1920.0,
            y: 0.0,
            w: 2560.0,
            h: 1440.0,
            is_primary: false,
        }
    }

    fn secondary_left_1080p() -> MonitorRect {
        MonitorRect {
            name: Some("DISPLAY_LEFT".into()),
            x: -1920.0,
            y: 0.0,
            w: 1920.0,
            h: 1080.0,
            is_primary: false,
        }
    }

    #[test]
    fn hub_restores_maximized_on_connected_secondary_monitor() {
        let saved = HubWindowState {
            x: 2100.0,
            y: 120.0,
            w: 1200.0,
            h: 820.0,
            maximized: true,
            monitor_name: Some("DISPLAY2".into()),
            monitor_x: Some(1920.0),
            monitor_y: Some(0.0),
        };
        let monitors = vec![primary_1080p(), secondary_right_1440p()];
        let placement = resolve_hub_window_placement(Some(&saved), &monitors);
        assert!(!placement.fell_back_to_primary);
        assert!(placement.maximized);
        assert_eq!(placement.x, 2100.0);
        assert_eq!(placement.y, 120.0);
        assert_eq!(placement.w, 1200.0);
        assert_eq!(placement.h, 820.0);
    }

    #[test]
    fn hub_falls_back_to_primary_when_secondary_monitor_unplugged() {
        let saved = HubWindowState {
            x: 2100.0,
            y: 120.0,
            w: 1200.0,
            h: 820.0,
            maximized: true,
            monitor_name: Some("DISPLAY2".into()),
            monitor_x: Some(1920.0),
            monitor_y: Some(0.0),
        };
        // Secondary display unplugged -> only primary remains.
        let monitors = vec![primary_1080p()];
        let placement = resolve_hub_window_placement(Some(&saved), &monitors);
        assert!(placement.fell_back_to_primary);
        assert!(!placement.maximized);
        // Titlebar top and right-side close button must be strictly inside primary visible area.
        assert!(placement.x >= 0.0);
        assert!(placement.y >= 0.0);
        assert!(placement.x + placement.w <= 1920.0);
        assert!(placement.y + placement.h <= 1080.0 - TASKBAR_RESERVE_H);
    }

    #[test]
    fn hub_falls_back_when_negative_left_secondary_monitor_unplugged() {
        let saved = HubWindowState {
            x: -1600.0,
            y: 80.0,
            w: 1080.0,
            h: 740.0,
            maximized: true,
            monitor_name: Some("DISPLAY_LEFT".into()),
            monitor_x: Some(-1920.0),
            monitor_y: Some(0.0),
        };
        // Connected first: stays on left monitor.
        let with_left = resolve_hub_window_placement(
            Some(&saved),
            &[primary_1080p(), secondary_left_1080p()],
        );
        assert!(!with_left.fell_back_to_primary);
        assert!(with_left.maximized);
        assert!(with_left.x < 0.0);

        // Unplugged: returns to primary visible region.
        let unplugged = resolve_hub_window_placement(Some(&saved), &[primary_1080p()]);
        assert!(unplugged.fell_back_to_primary);
        assert!(!unplugged.maximized);
        assert!(unplugged.x >= 0.0 && unplugged.x + unplugged.w <= 1920.0);
        assert!(unplugged.y >= 0.0 && unplugged.y + unplugged.h <= 1080.0 - TASKBAR_RESERVE_H);
    }

    #[test]
    fn hub_clamps_oversized_saved_bounds_to_smaller_primary() {
        let laptop = MonitorRect {
            name: Some("LAPTOP".into()),
            x: 0.0,
            y: 0.0,
            w: 1280.0,
            h: 720.0,
            is_primary: true,
        };
        let saved = HubWindowState {
            x: 2000.0,
            y: 400.0,
            w: 1600.0,
            h: 1000.0,
            maximized: false,
            monitor_name: Some("4K_EXT".into()),
            monitor_x: Some(1280.0),
            monitor_y: Some(0.0),
        };
        let placement = resolve_hub_window_placement(Some(&saved), &[laptop]);
        assert!(placement.fell_back_to_primary);
        assert!(placement.w <= 1280.0 - 24.0);
        assert!(placement.h <= 720.0 - TASKBAR_RESERVE_H - 24.0);
        assert!(placement.x >= 0.0 && placement.x + placement.w <= 1280.0);
        assert!(placement.y >= 0.0 && placement.y + placement.h <= 720.0 - TASKBAR_RESERVE_H);
    }

    #[test]
    fn merge_hub_geometry_preserves_restored_bounds_when_maximized() {
        let prev = HubWindowState {
            x: 2200.0,
            y: 140.0,
            w: 1120.0,
            h: 760.0,
            maximized: false,
            monitor_name: Some("DISPLAY2".into()),
            monitor_x: Some(1920.0),
            monitor_y: Some(0.0),
        };
        let upd = HubGeometryUpdate {
            restored_bounds: None,
            maximized: true,
            monitor_name: Some("DISPLAY2".into()),
            monitor_x: Some(1920.0),
            monitor_y: Some(0.0),
        };
        let merged = merge_hub_geometry(Some(&prev), &upd);
        assert!(merged.maximized);
        assert_eq!((merged.x, merged.y, merged.w, merged.h), (2200.0, 140.0, 1120.0, 760.0));
        assert_eq!(merged.monitor_name.as_deref(), Some("DISPLAY2"));
    }

    #[test]
    fn note_position_keeps_close_button_visible_and_falls_back_from_unplugged_monitor() {
        let monitors = vec![primary_1080p()];
        // Note left on unplugged secondary monitor -> returned inside primary with close button visible.
        let (nx, ny) = resolve_note_position(2300.0, 180.0, 380.0, 420.0, &monitors);
        assert!(nx >= 20.0 && nx + 380.0 <= 1920.0);
        assert!(ny >= 20.0 && ny <= 1080.0 - TASKBAR_RESERVE_H - 44.0);

        // Note pushed past right edge so close button is off-screen -> pulled back in.
        let (rx, _) = resolve_note_position(1820.0, 120.0, 380.0, 420.0, &monitors);
        assert!(rx + 380.0 <= 1920.0);
    }
}
