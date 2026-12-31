use crate::models::{
    AppConfig, BackupInfo, ClipboardItem, HubWindowState, MarketSnapshot, Note, NoteRevision,
    NoteUpdatePayload, PriceAlert, PriceAlertPayload, QuoteSourceHealth, RecoveryDraft, Reminder,
    ScreenCaptureResult, SkinId, StockIntraday, StockSearchResult, TodoItem, WatchStock,
};
use crate::portable::set_windows_autostart;
use crate::win32::set_click_through;
use crate::windows::{
    apply_edge_dock, arrange_desktop_notes, capture_and_flush_hub_state, close_window_safe,
    note_window_label, open_or_focus_clipboard, open_or_focus_hub, open_or_focus_note_window,
    open_or_focus_quick_capture, open_pin_image_window, set_note_window_collapsed,
    start_screen_capture, switch_desktop_workspace, toggle_all_notes, toggle_boss_key,
    unlock_all_click_through, AppState,
};
use base64::{engine::general_purpose::STANDARD as B64, Engine};
use tauri::{AppHandle, Emitter, Manager};

/// Runs command logic off the Win32/WebView2 main thread so creating or manipulating
/// windows never deadlocks WebView2 COM calls on Windows.
async fn run_blocking<T, F>(f: F) -> Result<T, String>
where
    T: Send + 'static,
    F: FnOnce() -> Result<T, String> + Send + 'static,
{
    tauri::async_runtime::spawn_blocking(f)
        .await
        .map_err(|e| format!("后台任务执行失败: {e}"))?
}

#[tauri::command]
pub async fn close_current_window(
    app: AppHandle,
    window: tauri::WebviewWindow,
) -> Result<(), String> {
    let label = window.label().to_string();
    run_blocking(move || close_window_safe(&app, &label)).await
}

#[tauri::command]
pub async fn list_notes(
    app: AppHandle,
    include_deleted: Option<bool>,
) -> Result<Vec<Note>, String> {
    run_blocking(move || {
        let state = app.state::<AppState>();
        let guard = state.storage.lock().map_err(|e| e.to_string())?;
        guard.list_notes(include_deleted.unwrap_or(false))
    })
    .await
}

#[tauri::command]
pub async fn get_note(app: AppHandle, id: String) -> Result<Option<Note>, String> {
    run_blocking(move || {
        let state = app.state::<AppState>();
        let guard = state.storage.lock().map_err(|e| e.to_string())?;
        guard.get_note(&id)
    })
    .await
}

#[tauri::command]
pub async fn create_note(
    app: AppHandle,
    skin: Option<SkinId>,
    title: Option<String>,
    content: Option<String>,
    open_window: Option<bool>,
) -> Result<Note, String> {
    run_blocking(move || {
        let note = {
            let state = app.state::<AppState>();
            let mut guard = state.storage.lock().map_err(|e| e.to_string())?;
            guard.create_note(skin, title, content)?
        };
        if open_window.unwrap_or(true) {
            open_or_focus_note_window(&app, &note)?;
        }
        let _ = app.emit("bq://notes-changed", ());
        Ok(note)
    })
    .await
}

#[tauri::command]
pub async fn update_note(app: AppHandle, payload: NoteUpdatePayload, expected: Option<RecoveryDraft>) -> Result<Note, String> {
    run_blocking(move || {
        let pinned_changed = payload.pinned;
        let click_through_changed = payload.click_through;
        let collapsed_changed = payload.collapsed;
        let note_id = payload.id.clone();

        let updated = {
            let state = app.state::<AppState>();
            let mut guard = state.storage.lock().map_err(|e| e.to_string())?;
            if let Some(draft) = expected { guard.check_recovery(&note_id, &draft, true)?; }
            guard.update_note(payload)?
        };

        let label = note_window_label(&note_id);
        if let Some(win) = app.get_webview_window(&label) {
            if let Some(pin) = pinned_changed {
                let _ = win.set_always_on_top(pin);
            }
            if let Some(ct) = click_through_changed {
                let _ = set_click_through(&win, ct);
            }
            if let Some(col) = collapsed_changed {
                let _ = set_note_window_collapsed(&app, &note_id, col, updated.bounds.h);
            }
        }

        let _ = app.emit("bq://note-updated", &updated);
        let _ = app.emit("bq://notes-changed", ());
        Ok(updated)
    })
    .await
}

#[tauri::command]
pub async fn soft_delete_note(app: AppHandle, id: String) -> Result<(), String> {
    run_blocking(move || {
        {
            let state = app.state::<AppState>();
            let mut guard = state.storage.lock().map_err(|e| e.to_string())?;
            guard.soft_delete_note(&id)?;
        }
        let label = note_window_label(&id);
        let _ = close_window_safe(&app, &label);
        let _ = app.emit("bq://notes-changed", ());
        Ok(())
    })
    .await
}

#[tauri::command]
pub async fn restore_note(app: AppHandle, id: String) -> Result<Note, String> {
    run_blocking(move || {
        let note = {
            let state = app.state::<AppState>();
            let mut guard = state.storage.lock().map_err(|e| e.to_string())?;
            guard.restore_note(&id)?
        };
        let _ = app.emit("bq://notes-changed", ());
        Ok(note)
    })
    .await
}

#[tauri::command]
pub async fn permanent_delete_note(app: AppHandle, id: String) -> Result<(), String> {
    run_blocking(move || {
        {
            let state = app.state::<AppState>();
            let mut guard = state.storage.lock().map_err(|e| e.to_string())?;
            guard.permanent_delete_note(&id)?;
        }
        let _ = app.emit("bq://notes-changed", ());
        Ok(())
    })
    .await
}

#[tauri::command]
pub async fn empty_trash(app: AppHandle) -> Result<usize, String> {
    run_blocking(move || {
        let count = {
            let state = app.state::<AppState>();
            let mut guard = state.storage.lock().map_err(|e| e.to_string())?;
            guard.empty_trash()?
        };
        let _ = app.emit("bq://notes-changed", ());
        Ok(count)
    })
    .await
}

#[tauri::command]
pub async fn search_notes(app: AppHandle, query: String) -> Result<Vec<Note>, String> {
    run_blocking(move || {
        let state = app.state::<AppState>();
        let guard = state.storage.lock().map_err(|e| e.to_string())?;
        guard.search_notes(&query)
    })
    .await
}

#[tauri::command]
pub async fn open_note_window(app: AppHandle, id: String) -> Result<(), String> {
    run_blocking(move || {
        let note = {
            let state = app.state::<AppState>();
            let guard = state.storage.lock().map_err(|e| e.to_string())?;
            guard.get_note(&id)?.ok_or("未找到该便签")?
        };
        open_or_focus_note_window(&app, &note)
    })
    .await
}

#[tauri::command]
pub async fn open_hub_window(app: AppHandle) -> Result<(), String> {
    run_blocking(move || open_or_focus_hub(&app)).await
}

#[tauri::command]
pub async fn open_clipboard_panel(app: AppHandle) -> Result<(), String> {
    run_blocking(move || open_or_focus_clipboard(&app)).await
}

#[tauri::command]
pub async fn dock_note_window(
    app: AppHandle,
    note_id: String,
    edge: String,
    peek: bool,
) -> Result<(), String> {
    run_blocking(move || apply_edge_dock(&app, &note_id, &edge, peek)).await
}

#[tauri::command]
pub async fn trigger_boss_key(app: AppHandle) -> Result<bool, String> {
    run_blocking(move || {
        let state = app.state::<AppState>();
        toggle_boss_key(&app, &state)
    })
    .await
}

#[tauri::command]
pub async fn trigger_toggle_all_notes(app: AppHandle) -> Result<bool, String> {
    run_blocking(move || {
        let state = app.state::<AppState>();
        toggle_all_notes(&app, &state)
    })
    .await
}

#[tauri::command]
pub async fn unlock_click_through_all(app: AppHandle) -> Result<usize, String> {
    run_blocking(move || {
        let state = app.state::<AppState>();
        unlock_all_click_through(&app, &state)
    })
    .await
}

// ---- Todos ----
#[tauri::command]
pub async fn list_todos(app: AppHandle) -> Result<Vec<TodoItem>, String> {
    run_blocking(move || {
        let state = app.state::<AppState>();
        let guard = state.storage.lock().map_err(|e| e.to_string())?;
        guard.list_todos()
    })
    .await
}

#[tauri::command]
pub async fn toggle_todo(
    app: AppHandle,
    note_id: String,
    line_number: usize,
    checked: bool,
) -> Result<Note, String> {
    run_blocking(move || {
        let updated = {
            let state = app.state::<AppState>();
            let mut guard = state.storage.lock().map_err(|e| e.to_string())?;
            guard.toggle_todo(&note_id, line_number, checked)?
        };
        let _ = app.emit("bq://note-updated", &updated);
        let _ = app.emit("bq://notes-changed", ());
        Ok(updated)
    })
    .await
}

// ---- Revisions ----
#[tauri::command]
pub async fn list_revisions(app: AppHandle, note_id: String) -> Result<Vec<NoteRevision>, String> {
    run_blocking(move || {
        let state = app.state::<AppState>();
        let guard = state.storage.lock().map_err(|e| e.to_string())?;
        guard.list_revisions(&note_id)
    })
    .await
}

#[tauri::command]
pub async fn restore_revision(
    app: AppHandle,
    note_id: String,
    revision_id: i64,
) -> Result<Note, String> {
    run_blocking(move || {
        let updated = {
            let state = app.state::<AppState>();
            let mut guard = state.storage.lock().map_err(|e| e.to_string())?;
            guard.restore_revision(&note_id, revision_id)?
        };
        let _ = app.emit("bq://note-updated", &updated);
        let _ = app.emit("bq://notes-changed", ());
        Ok(updated)
    })
    .await
}

// ---- Encryption Lock ----
#[tauri::command]
pub async fn lock_note(app: AppHandle, note_id: String, password: String) -> Result<Note, String> {
    run_blocking(move || {
        let note = {
            let state = app.state::<AppState>();
            let mut guard = state.storage.lock().map_err(|e| e.to_string())?;
            guard.lock_note(&note_id, &password)?
        };
        let _ = app.emit("bq://note-updated", &note);
        let _ = app.emit("bq://notes-changed", ());
        Ok(note)
    })
    .await
}

#[tauri::command]
pub async fn relock_note(app: AppHandle, note_id: String) -> Result<Note, String> {
    run_blocking(move || {
        let note = {
            let state = app.state::<AppState>();
            let mut guard = state.storage.lock().map_err(|e| e.to_string())?;
            guard.relock_note(&note_id)?
        };
        let _ = app.emit("bq://note-updated", &note);
        let _ = app.emit("bq://notes-changed", ());
        Ok(note)
    })
    .await
}

#[tauri::command]
pub async fn unlock_note(
    app: AppHandle,
    note_id: String,
    password: String,
) -> Result<Note, String> {
    run_blocking(move || {
        let note = {
            let state = app.state::<AppState>();
            let mut guard = state.storage.lock().map_err(|e| e.to_string())?;
            guard.unlock_note(&note_id, &password)?
        };
        let _ = app.emit("bq://note-updated", &note);
        let _ = app.emit("bq://notes-changed", ());
        Ok(note)
    })
    .await
}

#[tauri::command]
pub async fn remove_note_lock(
    app: AppHandle,
    note_id: String,
    password: String,
) -> Result<Note, String> {
    run_blocking(move || {
        let note = {
            let state = app.state::<AppState>();
            let mut guard = state.storage.lock().map_err(|e| e.to_string())?;
            guard.remove_note_lock(&note_id, &password)?
        };
        let _ = app.emit("bq://note-updated", &note);
        let _ = app.emit("bq://notes-changed", ());
        Ok(note)
    })
    .await
}

// ---- Assets & Backup ----
#[tauri::command]
pub async fn save_pasted_image(
    app: AppHandle,
    data_base64: String,
    ext: Option<String>,
) -> Result<String, String> {
    run_blocking(move || {
        let raw_b64 = data_base64
            .split_once(',')
            .map(|(_, b)| b)
            .unwrap_or(&data_base64);
        let bytes = B64
            .decode(raw_b64)
            .map_err(|e| format!("图片 base64 解码失败: {e}"))?;
        let state = app.state::<AppState>();
        let guard = state.storage.lock().map_err(|e| e.to_string())?;
        guard.save_asset_bytes(&bytes, ext.as_deref().unwrap_or("png"))
    })
    .await
}

#[tauri::command]
pub async fn read_asset_data_url(app: AppHandle, asset_ref: String) -> Result<String, String> {
    run_blocking(move || {
        let path = {
            let state = app.state::<AppState>();
            let guard = state.storage.lock().map_err(|e| e.to_string())?;
            guard.resolve_asset_abs_path(&asset_ref)?
        };
        let bytes = std::fs::read(&path).map_err(|e| format!("读取附件失败: {e}"))?;
        let mime = match path.extension().and_then(|e| e.to_str()).unwrap_or("png") {
            "jpg" | "jpeg" => "image/jpeg",
            "webp" => "image/webp",
            "gif" => "image/gif",
            _ => "image/png",
        };
        Ok(format!("data:{mime};base64,{}", B64.encode(bytes)))
    })
    .await
}

#[tauri::command]
pub async fn stock_memos(app: AppHandle, symbol: Option<String>, values: Option<[String;3]>)
    -> Result<std::collections::HashMap<String,[String;3]>, String> {
    run_blocking(move || {
        let state = app.state::<AppState>();
        let guard = state.storage.lock().map_err(|e| e.to_string())?;
        guard.stock_memos(symbol, values)
    }).await
}

#[tauri::command]
pub async fn import_backup(app: AppHandle, path: String, mode: String, token: Option<String>)
    -> Result<serde_json::Value, String> {
    run_blocking(move || {
        let state = app.state::<AppState>();
        let mut guard = state.storage.lock().map_err(|e| e.to_string())?;
        guard.transfer(&path, &mode, token.as_deref(), |id| app.get_webview_window(&note_window_label(id)).is_some())
    }).await
}

#[tauri::command]
pub async fn create_backup(app: AppHandle) -> Result<BackupInfo, String> {
    run_blocking(move || {
        let state = app.state::<AppState>();
        let guard = state.storage.lock().map_err(|e| e.to_string())?;
        guard.create_backup_zip()
    })
    .await
}

#[tauri::command]
pub async fn list_backups(app: AppHandle) -> Result<Vec<BackupInfo>, String> {
    run_blocking(move || {
        let state = app.state::<AppState>();
        let guard = state.storage.lock().map_err(|e| e.to_string())?;
        Ok(guard.list_backups())
    })
    .await
}

// ---- Reminders ----
#[tauri::command]
pub async fn list_reminders(app: AppHandle) -> Result<Vec<Reminder>, String> {
    run_blocking(move || {
        let state = app.state::<AppState>();
        let guard = state.storage.lock().map_err(|e| e.to_string())?;
        guard.list_reminders()
    })
    .await
}

#[tauri::command]
pub async fn upsert_reminder(app: AppHandle, reminder: Reminder) -> Result<Reminder, String> {
    run_blocking(move || {
        let saved = {
            let state = app.state::<AppState>();
            let mut guard = state.storage.lock().map_err(|e| e.to_string())?;
            guard.upsert_reminder(reminder)?
        };
        let _ = app.emit("bq://reminders-changed", ());
        Ok(saved)
    })
    .await
}

#[tauri::command]
pub async fn delete_reminder(app: AppHandle, id: String) -> Result<(), String> {
    run_blocking(move || {
        {
            let state = app.state::<AppState>();
            let mut guard = state.storage.lock().map_err(|e| e.to_string())?;
            guard.delete_reminder(&id)?;
        }
        let _ = app.emit("bq://reminders-changed", ());
        Ok(())
    })
    .await
}

// ---- Clipboard ----
#[tauri::command]
pub async fn list_clipboard(app: AppHandle) -> Result<Vec<ClipboardItem>, String> {
    run_blocking(move || {
        let state = app.state::<AppState>();
        let guard = state.storage.lock().map_err(|e| e.to_string())?;
        guard.list_clipboard()
    })
    .await
}

#[tauri::command]
pub async fn delete_clipboard_item(app: AppHandle, id: String) -> Result<(), String> {
    run_blocking(move || {
        let state = app.state::<AppState>();
        let mut guard = state.storage.lock().map_err(|e| e.to_string())?;
        guard.delete_clipboard_item(&id)
    })
    .await
}

#[tauri::command]
pub async fn clear_clipboard(app: AppHandle) -> Result<(), String> {
    run_blocking(move || {
        let state = app.state::<AppState>();
        let mut guard = state.storage.lock().map_err(|e| e.to_string())?;
        guard.clear_clipboard()
    })
    .await
}

#[tauri::command]
pub async fn copy_text_to_clipboard(text: String) -> Result<(), String> {
    run_blocking(move || {
        let mut cb = arboard::Clipboard::new().map_err(|e| format!("剪贴板不可用: {e}"))?;
        cb.set_text(text).map_err(|e| format!("写入剪贴板失败: {e}"))
    })
    .await
}

#[tauri::command]
pub async fn clipboard_item_to_note(app: AppHandle, item: ClipboardItem) -> Result<Note, String> {
    run_blocking(move || {
        let title = if item.kind == "image" {
            "剪贴板图片便签".to_string()
        } else {
            let first_line = item
                .content
                .lines()
                .find(|l| !l.trim().is_empty())
                .unwrap_or("剪贴板便签")
                .trim();
            let truncated: String = first_line.chars().take(24).collect();
            truncated
        };
        let note = {
            let state = app.state::<AppState>();
            let mut guard = state.storage.lock().map_err(|e| e.to_string())?;
            guard.create_note(None, Some(title), Some(item.content))?
        };
        open_or_focus_note_window(&app, &note)?;
        let _ = app.emit("bq://notes-changed", ());
        Ok(note)
    })
    .await
}

// ---- Screenshot Pin ----
#[tauri::command]
pub async fn start_capture_pin(app: AppHandle) -> Result<(), String> {
    run_blocking(move || {
        let state = app.state::<AppState>();
        start_screen_capture(&app, &state)
    })
    .await
}

#[tauri::command]
pub async fn get_pending_capture(app: AppHandle) -> Result<Option<ScreenCaptureResult>, String> {
    run_blocking(move || {
        let state = app.state::<AppState>();
        let guard = state.capture.lock().map_err(|e| e.to_string())?;
        Ok(guard.meta.clone())
    })
    .await
}

#[tauri::command]
pub async fn finish_capture_pin(
    app: AppHandle,
    x: u32,
    y: u32,
    w: u32,
    h: u32,
    screen_x: f64,
    screen_y: f64,
    logical_w: Option<f64>,
    logical_h: Option<f64>,
) -> Result<String, String> {
    run_blocking(move || {
        let state = app.state::<AppState>();
        let png_bytes = {
            let cap = state.capture.lock().map_err(|e| e.to_string())?;
            cap.crop_region(x, y, w, h)?
        };
        let asset_rel = {
            let guard = state.storage.lock().map_err(|e| e.to_string())?;
            guard.save_asset_bytes(&png_bytes, "png")?
        };
        if let Ok(mut cap) = state.capture.lock() {
            cap.clear();
        }
        let _ = close_window_safe(&app, "capture-overlay");
        open_pin_image_window(
            &app,
            &asset_rel,
            logical_w.unwrap_or(w as f64),
            logical_h.unwrap_or(h as f64),
            screen_x,
            screen_y,
        )?;
        Ok(asset_rel)
    })
    .await
}

#[tauri::command]
pub async fn cancel_capture_pin(app: AppHandle) -> Result<(), String> {
    run_blocking(move || {
        let state = app.state::<AppState>();
        if let Ok(mut cap) = state.capture.lock() {
            cap.clear();
        }
        let _ = close_window_safe(&app, "capture-overlay");
        Ok(())
    })
    .await
}

#[tauri::command]
pub async fn pin_image_to_note(app: AppHandle, asset_rel: String) -> Result<Note, String> {
    run_blocking(move || {
        let content = format!("![]({asset_rel})\n\n");
        let note = {
            let state = app.state::<AppState>();
            let mut guard = state.storage.lock().map_err(|e| e.to_string())?;
            guard.create_note(None, Some("截图贴图便签".into()), Some(content))?
        };
        open_or_focus_note_window(&app, &note)?;
        let _ = app.emit("bq://notes-changed", ());
        Ok(note)
    })
    .await
}

// ---- Config & Portable Explorer ----
#[tauri::command]
pub async fn get_config(app: AppHandle) -> Result<AppConfig, String> {
    run_blocking(move || {
        let state = app.state::<AppState>();
        let guard = state.storage.lock().map_err(|e| e.to_string())?;
        Ok(guard.load_config())
    })
    .await
}

#[tauri::command]
pub async fn save_config(app: AppHandle, config: AppConfig) -> Result<AppConfig, String> {
    run_blocking(move || {
        let state = app.state::<AppState>();
        let prev = {
            let guard = state.storage.lock().map_err(|e| e.to_string())?;
            guard.load_config()
        };

        // Validate new shortcuts BEFORE persisting config.json: if registration fails (e.g. taken
        // by another app or two fields bound to the same combo), roll back to previous shortcuts
        // and reject the config write so broken hotkeys never get stuck on disk.
        if config.shortcuts != prev.shortcuts {
            if let Err(err) = crate::apply_shortcut_config(&app, &config.shortcuts) {
                let _ = crate::apply_shortcut_config(&app, &prev.shortcuts);
                return Err(err);
            }
        }

        let mut next_config = config;
        if let Ok(latest) = state.last_hub_state.lock() {
            if latest.is_some() {
                next_config.hub_window = latest.clone();
            } else if next_config.hub_window.is_none() {
                next_config.hub_window = prev.hub_window.clone();
            }
        }

        let saved = match {
            let guard = state.storage.lock().map_err(|e| e.to_string())?;
            guard.save_config(&next_config)
        } {
            Ok(s) => s,
            Err(err) => {
                if next_config.shortcuts != prev.shortcuts {
                    let _ = crate::apply_shortcut_config(&app, &prev.shortcuts);
                }
                return Err(err);
            }
        };

        if saved.break_reminder_enabled != prev.break_reminder_enabled {
            crate::reminder::configure_break(&app, saved.break_reminder_enabled);
        }
        if saved.prevent_sleep != prev.prevent_sleep {
            state.keep_awake.set_enabled(saved.prevent_sleep);
        }
        if saved.auto_start != prev.auto_start {
            let _ = set_windows_autostart(saved.auto_start);
        }
        state
            .clipboard_cfg
            .update(saved.clipboard_monitor_enabled, saved.clipboard_max_items);
        let _ = app.emit("bq://config-changed", &saved);
        Ok(saved)
    })
    .await
}

#[tauri::command]
pub async fn open_portable_dir(app: AppHandle) -> Result<String, String> {
    run_blocking(move || {
        let dir = {
            let state = app.state::<AppState>();
            let guard = state.storage.lock().map_err(|e| e.to_string())?;
            guard.paths.data_dir.clone()
        };
        #[cfg(target_os = "windows")]
        {
            let _ = std::process::Command::new("explorer").arg(&dir).spawn();
        }
        #[cfg(target_os = "linux")]
        {
            let _ = std::process::Command::new("xdg-open").arg(&dir).spawn();
        }
        #[cfg(target_os = "macos")]
        {
            let _ = std::process::Command::new("open").arg(&dir).spawn();
        }
        Ok(dir.to_string_lossy().to_string())
    })
    .await
}

// ---- v0.3.0: Quick Capture, Desktop Tiling, Workspaces, Wikilinks & Card Export ----
#[tauri::command]
pub async fn open_quick_capture(app: AppHandle) -> Result<(), String> {
    run_blocking(move || open_or_focus_quick_capture(&app)).await
}

#[tauri::command]
pub async fn quick_capture_submit(
    app: AppHandle,
    text: String,
    as_new_note: bool,
    open_window: Option<bool>,
) -> Result<Note, String> {
    run_blocking(move || {
        let note = {
            let state = app.state::<AppState>();
            let mut guard = state.storage.lock().map_err(|e| e.to_string())?;
            guard.quick_capture_submit(&text, as_new_note)?
        };
        if open_window.unwrap_or(as_new_note) {
            open_or_focus_note_window(&app, &note)?;
        }
        if let Some(win) = app.get_webview_window("quick-capture") {
            let _ = win.hide();
        }
        let _ = app.emit("bq://note-updated", &note);
        let _ = app.emit("bq://notes-changed", ());
        Ok(note)
    })
    .await
}

#[tauri::command]
pub async fn arrange_notes(app: AppHandle, layout: String) -> Result<usize, String> {
    run_blocking(move || {
        let state = app.state::<AppState>();
        arrange_desktop_notes(&app, &state, &layout)
    })
    .await
}

#[tauri::command]
pub async fn switch_workspace(app: AppHandle, workspace: String) -> Result<usize, String> {
    run_blocking(move || {
        let state = app.state::<AppState>();
        switch_desktop_workspace(&app, &state, &workspace)
    })
    .await
}

#[tauri::command]
pub async fn open_note_by_title(app: AppHandle, title: String) -> Result<Note, String> {
    run_blocking(move || {
        let note = {
            let state = app.state::<AppState>();
            let mut guard = state.storage.lock().map_err(|e| e.to_string())?;
            guard.find_or_create_by_title(&title)?
        };
        open_or_focus_note_window(&app, &note)?;
        let _ = app.emit("bq://notes-changed", ());
        Ok(note)
    })
    .await
}

#[tauri::command]
pub async fn save_exported_card_png(
    app: AppHandle,
    title: String,
    data_base64: String,
) -> Result<String, String> {
    run_blocking(move || {
        let raw_b64 = data_base64
            .split_once(',')
            .map(|(_, b)| b)
            .unwrap_or(&data_base64);
        let bytes = B64
            .decode(raw_b64)
            .map_err(|e| format!("长图 base64 解码失败: {e}"))?;
        let state = app.state::<AppState>();
        let guard = state.storage.lock().map_err(|e| e.to_string())?;
        guard.save_exported_png(&title, &bytes)
    })
    .await
}

#[tauri::command]
pub async fn apply_font_size_to_all_notes(
    app: AppHandle,
    font_size: u16,
) -> Result<usize, String> {
    run_blocking(move || {
        let updated_notes = {
            let state = app.state::<AppState>();
            let mut guard = state.storage.lock().map_err(|e| e.to_string())?;
            guard.apply_font_size_to_all_notes(font_size)?
        };
        let count = updated_notes.len();
        for note in updated_notes {
            let _ = app.emit("bq://note-updated", &note);
        }
        let _ = app.emit("bq://notes-changed", ());
        Ok(count)
    })
    .await
}

// ---- 自命不凡 (A-Share Market Watch & Price Alerts) ----

#[tauri::command]
pub async fn get_market_snapshot(app: AppHandle) -> Result<MarketSnapshot, String> {
    run_blocking(move || crate::market::build_market_snapshot(&app)).await
}

#[tauri::command]
pub async fn refresh_market_quotes(app: AppHandle) -> Result<MarketSnapshot, String> {
    crate::market::refresh_market_now(&app).await
}

#[tauri::command]
pub async fn test_market_sources(app: AppHandle) -> Result<Vec<QuoteSourceHealth>, String> {
    let (client, runtime) = {
        let state = app.state::<AppState>();
        (
            state.http_client.clone(),
            std::sync::Arc::clone(&state.market_runtime),
        )
    };
    let health = crate::market::probe_all_sources(&client, &runtime).await;
    if let Ok(snap) = crate::market::build_market_snapshot(&app) {
        let _ = app.emit("bq://market-updated", &snap);
    }
    Ok(health)
}

#[tauri::command]
pub async fn search_a_shares(
    app: AppHandle,
    query: String,
) -> Result<Vec<StockSearchResult>, String> {
    let client = {
        let state = app.state::<AppState>();
        state.http_client.clone()
    };
    crate::market::search_a_shares(&client, &query).await
}

#[tauri::command]
pub async fn add_watch_stock(
    app: AppHandle,
    symbol: String,
    name: Option<String>,
) -> Result<WatchStock, String> {
    let normalized = crate::market::normalize_a_share_symbol(&symbol)?;
    let app_for_add = app.clone();
    let sym_for_add = normalized.clone();
    let stock = run_blocking(move || {
        let state = app_for_add.state::<AppState>();
        let guard = state.storage.lock().map_err(|e| e.to_string())?;
        guard.add_watch_stock(&sym_for_add, name.as_deref().unwrap_or(&sym_for_add))
    })
    .await?;

    // Best-effort immediate quote fetch so the newly added row populates right away
    let _ = crate::market::refresh_market_now(&app).await;
    let updated_stock = run_blocking({
        let app_c = app.clone();
        let sym_c = normalized;
        move || {
            let state = app_c.state::<AppState>();
            let guard = state.storage.lock().map_err(|e| e.to_string())?;
            Ok(guard
                .list_watchlist()?
                .into_iter()
                .find(|s| s.symbol == sym_c)
                .unwrap_or(stock))
        }
    })
    .await?;
    Ok(updated_stock)
}

#[tauri::command]
pub async fn remove_watch_stock(app: AppHandle, symbol: String) -> Result<(), String> {
    run_blocking(move || {
        let state = app.state::<AppState>();
        {
            let guard = state.storage.lock().map_err(|e| e.to_string())?;
            guard.remove_watch_stock(&symbol)?;
        }
        if let Ok(mut rt) = state.market_runtime.lock() {
            rt.quotes.remove(&symbol);
            rt.intraday.remove(&symbol);
            rt.intraday_fetched_at.remove(&symbol);
            rt.session_ticks.remove(&symbol);
        }
        if let Ok(snap) = crate::market::build_market_snapshot(&app) {
            let _ = app.emit("bq://market-updated", &snap);
        }
        Ok(())
    })
    .await
}

#[tauri::command]
pub async fn set_watch_stock_hidden(
    app: AppHandle,
    symbol: String,
    hidden: bool,
) -> Result<WatchStock, String> {
    run_blocking(move || {
        let state = app.state::<AppState>();
        let updated = {
            let guard = state.storage.lock().map_err(|e| e.to_string())?;
            guard.set_watch_stock_hidden(&symbol, hidden)?
        };
        if let Ok(snap) = crate::market::build_market_snapshot(&app) {
            let _ = app.emit("bq://market-updated", &snap);
        }
        Ok(updated)
    })
    .await
}

#[tauri::command]
pub async fn cleanup_inactive_hidden_stocks(app: AppHandle) -> Result<Vec<String>, String> {
    run_blocking(move || {
        let state = app.state::<AppState>();
        let removed = {
            let guard = state.storage.lock().map_err(|e| e.to_string())?;
            guard.cleanup_inactive_hidden_stocks()?
        };
        if !removed.is_empty() {
            if let Ok(mut rt) = state.market_runtime.lock() {
                for sym in &removed {
                    rt.quotes.remove(sym);
                    rt.intraday.remove(sym);
                    rt.intraday_fetched_at.remove(sym);
                    rt.session_ticks.remove(sym);
                }
            }
        }
        if let Ok(snap) = crate::market::build_market_snapshot(&app) {
            let _ = app.emit("bq://market-updated", &snap);
        }
        Ok(removed)
    })
    .await
}

#[tauri::command]
pub async fn get_stock_intraday(
    app: AppHandle,
    symbol: String,
    force: Option<bool>,
) -> Result<StockIntraday, String> {
    crate::market::fetch_stock_intraday(&app, &symbol, force.unwrap_or(false)).await
}

#[tauri::command]
pub async fn get_market_intraday_batch(
    app: AppHandle,
    symbols: Vec<String>,
) -> Result<std::collections::HashMap<String, StockIntraday>, String> {
    crate::market::fetch_market_intraday_batch(&app, symbols).await
}

#[tauri::command]
pub async fn toggle_pin_watch_stock(app: AppHandle, symbol: String) -> Result<WatchStock, String> {
    run_blocking(move || {
        let state = app.state::<AppState>();
        let updated = {
            let guard = state.storage.lock().map_err(|e| e.to_string())?;
            guard.toggle_pin_watch_stock(&symbol)?
        };
        if let Ok(snap) = crate::market::build_market_snapshot(&app) {
            let _ = app.emit("bq://market-updated", &snap);
        }
        Ok(updated)
    })
    .await
}

#[tauri::command]
pub async fn upsert_price_alert(
    app: AppHandle,
    payload: PriceAlertPayload,
) -> Result<PriceAlert, String> {
    run_blocking(move || {
        let state = app.state::<AppState>();
        let saved = {
            let guard = state.storage.lock().map_err(|e| e.to_string())?;
            guard.upsert_price_alert(payload)?
        };
        if let Ok(snap) = crate::market::build_market_snapshot(&app) {
            let _ = app.emit("bq://market-updated", &snap);
        }
        Ok(saved)
    })
    .await
}

#[tauri::command]
pub async fn delete_price_alert(app: AppHandle, id: String) -> Result<(), String> {
    run_blocking(move || {
        let state = app.state::<AppState>();
        {
            let guard = state.storage.lock().map_err(|e| e.to_string())?;
            guard.delete_price_alert(&id)?;
        }
        if let Ok(snap) = crate::market::build_market_snapshot(&app) {
            let _ = app.emit("bq://market-updated", &snap);
        }
        Ok(())
    })
    .await
}

#[tauri::command]
pub async fn reset_price_alert(app: AppHandle, id: String) -> Result<PriceAlert, String> {
    run_blocking(move || {
        let state = app.state::<AppState>();
        let reset = {
            let guard = state.storage.lock().map_err(|e| e.to_string())?;
            guard.reset_price_alert(&id)?
        };
        if let Ok(snap) = crate::market::build_market_snapshot(&app) {
            let _ = app.emit("bq://market-updated", &snap);
        }
        Ok(reset)
    })
    .await
}

#[tauri::command]
pub async fn mark_market_alerts_read(app: AppHandle) -> Result<(), String> {
    run_blocking(move || {
        let state = app.state::<AppState>();
        {
            let guard = state.storage.lock().map_err(|e| e.to_string())?;
            guard.mark_all_market_alerts_read()?;
        }
        if let Ok(snap) = crate::market::build_market_snapshot(&app) {
            let _ = app.emit("bq://market-updated", &snap);
        }
        Ok(())
    })
    .await
}

#[tauri::command]
pub async fn clear_market_alert_logs(app: AppHandle) -> Result<(), String> {
    run_blocking(move || {
        let state = app.state::<AppState>();
        {
            let guard = state.storage.lock().map_err(|e| e.to_string())?;
            guard.clear_market_alert_logs()?;
        }
        if let Ok(snap) = crate::market::build_market_snapshot(&app) {
            let _ = app.emit("bq://market-updated", &snap);
        }
        Ok(())
    })
    .await
}

#[tauri::command]
pub async fn create_stock_note(
    app: AppHandle,
    symbol: String,
    name: String,
    summary: String,
) -> Result<Note, String> {
    run_blocking(move || {
        let note = {
            let state = app.state::<AppState>();
            let mut guard = state.storage.lock().map_err(|e| e.to_string())?;
            let title = format!("{name} ({}) 盯盘笔记", symbol.to_ascii_uppercase());
            let created = guard.create_note(None, Some(title), Some(summary))?;
            guard.update_note(NoteUpdatePayload {
                id: created.id,
                title: None,
                content: None,
                skin: None,
                paper_color: None,
                celadon_watermark: None,
                ink_variant: None,
                ink_watermark: None,
                workspace: None,
                tags: Some(vec!["盯盘".into(), "A股".into()]),
                pinned: None,
                collapsed: None,
                click_through: None,
                edge_dock: None,
                opacity: None,
                font_size: None,
                bounds: None,
                archived: None,
            })?
        };
        open_or_focus_note_window(&app, &note)?;
        let _ = app.emit("bq://notes-changed", ());
        Ok(note)
    })
    .await
}

// ---- v0.3.12 Batch 1: Crash Recovery Drafts & Hub Window Memory ----

#[tauri::command]
pub async fn list_recovery_drafts(app: AppHandle) -> Result<Vec<RecoveryDraft>, String> {
    run_blocking(move || {
        let state = app.state::<AppState>();
        let guard = state.storage.lock().map_err(|e| e.to_string())?;
        guard.list_recovery_drafts()
    })
    .await
}

#[tauri::command]
pub async fn get_recovery_draft(
    app: AppHandle,
    note_id: String,
) -> Result<Option<RecoveryDraft>, String> {
    run_blocking(move || {
        let state = app.state::<AppState>();
        let guard = state.storage.lock().map_err(|e| e.to_string())?;
        guard.get_recovery_draft(&note_id)
    })
    .await
}

#[tauri::command]
pub async fn save_recovery_draft(
    app: AppHandle,
    note_id: String,
    title: String,
    content: String,
) -> Result<bool, String> {
    run_blocking(move || {
        let state = app.state::<AppState>();
        let guard = state.storage.lock().map_err(|e| e.to_string())?;
        guard.save_recovery_draft(&note_id, &title, &content)
    })
    .await
}

#[tauri::command]
pub async fn clear_recovery_draft(app: AppHandle, note_id: String, expected: RecoveryDraft) -> Result<(), String> {
    run_blocking(move || {
        let state = app.state::<AppState>();
        let guard = state.storage.lock().map_err(|e| e.to_string())?;
        guard.check_recovery(&note_id, &expected, false)?;
        guard.clear_recovery_draft(&note_id)
    })
    .await
}

#[tauri::command]
pub async fn save_recovery_draft_as_copy(
    expected: RecoveryDraft,
    app: AppHandle,
    note_id: String,
    open_window: Option<bool>,
) -> Result<Note, String> {
    run_blocking(move || {
        let copy = {
            let state = app.state::<AppState>();
            let mut guard = state.storage.lock().map_err(|e| e.to_string())?;
            guard.check_recovery(&note_id, &expected, false)?;
            guard.save_recovery_draft_as_copy(&note_id)?
        };
        if open_window.unwrap_or(true) {
            let _ = open_or_focus_note_window(&app, &copy);
        }
        let _ = app.emit("bq://notes-changed", ());
        Ok(copy)
    })
    .await
}

#[tauri::command]
pub async fn save_hub_window_state(app: AppHandle) -> Result<Option<HubWindowState>, String> {
    run_blocking(move || capture_and_flush_hub_state(&app)).await
}

#[cfg(test)]
mod tests {
    #[test]
    fn all_tauri_commands_must_be_async() {
        let src = include_str!("commands.rs");
        let lines: Vec<&str> = src.lines().collect();
        let mut count = 0usize;
        for (idx, line) in lines.iter().enumerate() {
            if line.trim() == "#[tauri::command]" {
                count += 1;
                let next = lines.get(idx + 1).copied().unwrap_or("").trim();
                assert!(
                    next.starts_with("pub async fn "),
                    "Command at line {} must be `pub async fn` to avoid Windows WebView2 deadlocks, found: `{next}`",
                    idx + 2
                );
            }
        }
        assert_eq!(count, 79, "Expected 79 Tauri commands, found {count}");
    }
}

#[tauri::command]
pub async fn export_original_image(app:AppHandle,asset_ref:String)->Result<String,String>{
    run_blocking(move||{
        let (path,dir)={
            let state=app.state::<AppState>();
            let guard=state.storage.lock().map_err(|e|e.to_string())?;
            (guard.resolve_asset_abs_path(&asset_ref)?,guard.paths.exports_dir.clone())
        };
        let ext=path.extension().and_then(|v|v.to_str()).unwrap_or("");
        if !matches!(ext,"png"|"jpg"|"jpeg"|"gif"|"webp"|"bmp") {return Err("不支持的图片类型".into());}
        let output=dir.join(format!("BQ-{}.{}",uuid::Uuid::new_v4(),ext));
        let mut temp=tempfile::NamedTempFile::new_in(&dir).map_err(|e|e.to_string())?;
        let mut source=std::fs::File::open(path).map_err(|e|e.to_string())?;
        std::io::copy(&mut source,&mut temp).map_err(|e|e.to_string())?;
        temp.as_file().sync_all().map_err(|e|e.to_string())?;
        temp.persist_noclobber(&output).map_err(|e|e.to_string())?;
        Ok(output.to_string_lossy().into_owned())
    }).await
}

#[tauri::command]
pub async fn snap_neighbors(app:AppHandle,window:tauri::WebviewWindow)->Result<Vec<[i32;4]>,String>{
    run_blocking(move||{
        let mut rects=Vec::new();
        for (name,w) in app.webview_windows(){
            if name==window.label() || !name.starts_with("note-") || !w.is_visible().unwrap_or(false) || w.is_minimized().unwrap_or(true){continue}
            if let (Ok(p),Ok(s))=(w.outer_position(),w.outer_size()){
                rects.push([p.x,p.y,s.width as i32,s.height as i32]);
            }
        }
        Ok(rects)
    }).await
}
