use crate::models::{
    AppConfig, BackupInfo, ClipboardItem, Note, NoteRevision, NoteUpdatePayload, Reminder,
    ScreenCaptureResult, SkinId, TodoItem,
};
use crate::portable::set_windows_autostart;
use crate::win32::set_click_through;
use crate::windows::{
    apply_edge_dock, arrange_desktop_notes, note_window_label, open_or_focus_clipboard,
    open_or_focus_hub, open_or_focus_note_window, open_or_focus_quick_capture,
    open_pin_image_window, set_note_window_collapsed, start_screen_capture,
    switch_desktop_workspace, toggle_all_notes, toggle_boss_key, unlock_all_click_through,
    AppState,
};
use base64::{engine::general_purpose::STANDARD as B64, Engine};
use tauri::{AppHandle, Emitter, Manager, State};

#[tauri::command]
pub fn list_notes(state: State<'_, AppState>, include_deleted: Option<bool>) -> Result<Vec<Note>, String> {
    let guard = state.storage.lock().map_err(|e| e.to_string())?;
    guard.list_notes(include_deleted.unwrap_or(false))
}

#[tauri::command]
pub fn get_note(state: State<'_, AppState>, id: String) -> Result<Option<Note>, String> {
    let guard = state.storage.lock().map_err(|e| e.to_string())?;
    guard.get_note(&id)
}

#[tauri::command]
pub fn create_note(
    app: AppHandle,
    state: State<'_, AppState>,
    skin: Option<SkinId>,
    title: Option<String>,
    content: Option<String>,
    open_window: Option<bool>,
) -> Result<Note, String> {
    let note = {
        let mut guard = state.storage.lock().map_err(|e| e.to_string())?;
        guard.create_note(skin, title, content)?
    };
    if open_window.unwrap_or(true) {
        let _ = open_or_focus_note_window(&app, &note);
    }
    let _ = app.emit("bq://notes-changed", ());
    Ok(note)
}

#[tauri::command]
pub fn update_note(
    app: AppHandle,
    state: State<'_, AppState>,
    payload: NoteUpdatePayload,
) -> Result<Note, String> {
    let pinned_changed = payload.pinned;
    let click_through_changed = payload.click_through;
    let collapsed_changed = payload.collapsed;
    let note_id = payload.id.clone();

    let updated = {
        let mut guard = state.storage.lock().map_err(|e| e.to_string())?;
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
}

#[tauri::command]
pub fn soft_delete_note(app: AppHandle, state: State<'_, AppState>, id: String) -> Result<(), String> {
    {
        let mut guard = state.storage.lock().map_err(|e| e.to_string())?;
        guard.soft_delete_note(&id)?;
    }
    let label = note_window_label(&id);
    if let Some(win) = app.get_webview_window(&label) {
        let _ = win.close();
    }
    let _ = app.emit("bq://notes-changed", ());
    Ok(())
}

#[tauri::command]
pub fn restore_note(app: AppHandle, state: State<'_, AppState>, id: String) -> Result<Note, String> {
    let note = {
        let mut guard = state.storage.lock().map_err(|e| e.to_string())?;
        guard.restore_note(&id)?
    };
    let _ = app.emit("bq://notes-changed", ());
    Ok(note)
}

#[tauri::command]
pub fn permanent_delete_note(app: AppHandle, state: State<'_, AppState>, id: String) -> Result<(), String> {
    {
        let mut guard = state.storage.lock().map_err(|e| e.to_string())?;
        guard.permanent_delete_note(&id)?;
    }
    let _ = app.emit("bq://notes-changed", ());
    Ok(())
}

#[tauri::command]
pub fn empty_trash(app: AppHandle, state: State<'_, AppState>) -> Result<usize, String> {
    let count = {
        let mut guard = state.storage.lock().map_err(|e| e.to_string())?;
        guard.empty_trash()?
    };
    let _ = app.emit("bq://notes-changed", ());
    Ok(count)
}

#[tauri::command]
pub fn search_notes(state: State<'_, AppState>, query: String) -> Result<Vec<Note>, String> {
    let guard = state.storage.lock().map_err(|e| e.to_string())?;
    guard.search_notes(&query)
}

#[tauri::command]
pub fn open_note_window(app: AppHandle, state: State<'_, AppState>, id: String) -> Result<(), String> {
    let note = {
        let guard = state.storage.lock().map_err(|e| e.to_string())?;
        guard.get_note(&id)?.ok_or("未找到该便签")?
    };
    open_or_focus_note_window(&app, &note)?;
    state.storage.lock().map_err(|e|e.to_string())?.set_desktop_closed(&id,false)
}

#[tauri::command]
pub async fn dismiss_note_window(window: tauri::WebviewWindow, state: State<'_, AppState>, id: String) -> Result<(),String> {
    if window.label() != note_window_label(&id) { return Err("窗口与便签不匹配".into()); }
    {
        let guard = state.storage.lock().map_err(|e|e.to_string())?;
        guard.set_desktop_closed(&id,true)?;
    }
    // Drafts have already been flushed. Avoid another CloseRequested cycle.
    window.destroy().map_err(|e|e.to_string())
}

#[tauri::command]
pub fn open_hub_window(app: AppHandle) -> Result<(), String> {
    open_or_focus_hub(&app)
}

#[tauri::command]
pub fn open_clipboard_panel(app: AppHandle) -> Result<(), String> {
    open_or_focus_clipboard(&app)
}

#[tauri::command]
pub fn dock_note_window(app: AppHandle, note_id: String, edge: String, peek: bool) -> Result<(), String> {
    apply_edge_dock(&app, &note_id, &edge, peek)
}

#[tauri::command]
pub fn trigger_boss_key(app: AppHandle, state: State<'_, AppState>) -> Result<bool, String> {
    toggle_boss_key(&app, &state)
}

#[tauri::command]
pub fn trigger_toggle_all_notes(app: AppHandle, state: State<'_, AppState>) -> Result<bool, String> {
    toggle_all_notes(&app, &state)
}

#[tauri::command]
pub fn unlock_click_through_all(app: AppHandle, state: State<'_, AppState>) -> Result<usize, String> {
    unlock_all_click_through(&app, &state)
}

// ---- Todos ----
#[tauri::command]
pub fn list_todos(state: State<'_, AppState>) -> Result<Vec<TodoItem>, String> {
    let guard = state.storage.lock().map_err(|e| e.to_string())?;
    guard.list_todos()
}

#[tauri::command]
pub fn toggle_todo(
    app: AppHandle,
    state: State<'_, AppState>,
    note_id: String,
    line_number: usize,
    checked: bool,
) -> Result<Note, String> {
    let updated = {
        let mut guard = state.storage.lock().map_err(|e| e.to_string())?;
        guard.toggle_todo(&note_id, line_number, checked)?
    };
    let _ = app.emit("bq://note-updated", &updated);
    let _ = app.emit("bq://notes-changed", ());
    Ok(updated)
}

// ---- Revisions ----
#[tauri::command]
pub fn list_revisions(state: State<'_, AppState>, note_id: String) -> Result<Vec<NoteRevision>, String> {
    let guard = state.storage.lock().map_err(|e| e.to_string())?;
    guard.list_revisions(&note_id)
}

#[tauri::command]
pub fn restore_revision(
    app: AppHandle,
    state: State<'_, AppState>,
    note_id: String,
    revision_id: i64,
) -> Result<Note, String> {
    let updated = {
        let mut guard = state.storage.lock().map_err(|e| e.to_string())?;
        guard.restore_revision(&note_id, revision_id)?
    };
    let _ = app.emit("bq://note-updated", &updated);
    let _ = app.emit("bq://notes-changed", ());
    Ok(updated)
}

// ---- Encryption Lock ----
#[tauri::command]
pub fn lock_note(
    app: AppHandle,
    state: State<'_, AppState>,
    note_id: String,
    password: String,
) -> Result<Note, String> {
    let note = {
        let mut guard = state.storage.lock().map_err(|e| e.to_string())?;
        guard.lock_note(&note_id, &password)?
    };
    let _ = app.emit("bq://note-updated", &note);
    let _ = app.emit("bq://notes-changed", ());
    Ok(note)
}

#[tauri::command]
pub fn relock_note(app: AppHandle, state: State<'_, AppState>, note_id: String) -> Result<Note, String> {
    let note = {
        let mut guard = state.storage.lock().map_err(|e| e.to_string())?;
        guard.relock_note(&note_id)?
    };
    let _ = app.emit("bq://note-updated", &note);
    let _ = app.emit("bq://notes-changed", ());
    Ok(note)
}

#[tauri::command]
pub fn unlock_note(
    app: AppHandle,
    state: State<'_, AppState>,
    note_id: String,
    password: String,
) -> Result<Note, String> {
    let note = {
        let mut guard = state.storage.lock().map_err(|e| e.to_string())?;
        guard.unlock_note(&note_id, &password)?
    };
    let _ = app.emit("bq://note-updated", &note);
    let _ = app.emit("bq://notes-changed", ());
    Ok(note)
}

#[tauri::command]
pub fn remove_note_lock(
    app: AppHandle,
    state: State<'_, AppState>,
    note_id: String,
    password: String,
) -> Result<Note, String> {
    let note = {
        let mut guard = state.storage.lock().map_err(|e| e.to_string())?;
        guard.remove_note_lock(&note_id, &password)?
    };
    let _ = app.emit("bq://note-updated", &note);
    let _ = app.emit("bq://notes-changed", ());
    Ok(note)
}

// ---- Assets & Backup ----
#[tauri::command]
pub fn save_pasted_image(
    state: State<'_, AppState>,
    data_base64: String,
    ext: Option<String>,
) -> Result<String, String> {
    let raw_b64 = data_base64
        .split_once(',')
        .map(|(_, b)| b)
        .unwrap_or(&data_base64);
    let bytes = B64
        .decode(raw_b64)
        .map_err(|e| format!("图片 base64 解码失败: {e}"))?;
    let guard = state.storage.lock().map_err(|e| e.to_string())?;
    guard.save_asset_bytes(&bytes, ext.as_deref().unwrap_or("png"))
}

#[tauri::command]
pub fn read_asset_data_url(state: State<'_, AppState>, asset_ref: String) -> Result<String, String> {
    let path = {
        let guard = state.storage.lock().map_err(|e| e.to_string())?;
        guard.resolve_asset_abs_path(&asset_ref)
    };
    let bytes = std::fs::read(&path).map_err(|e| format!("读取附件失败: {e}"))?;
    let mime = match path.extension().and_then(|e| e.to_str()).unwrap_or("png") {
        "jpg" | "jpeg" => "image/jpeg",
        "webp" => "image/webp",
        "gif" => "image/gif",
        _ => "image/png",
    };
    Ok(format!("data:{mime};base64,{}", B64.encode(bytes)))
}

#[tauri::command]
pub fn create_backup(state: State<'_, AppState>) -> Result<BackupInfo, String> {
    let guard = state.storage.lock().map_err(|e| e.to_string())?;
    guard.create_backup_zip()
}

#[tauri::command]
pub fn list_backups(state: State<'_, AppState>) -> Result<Vec<BackupInfo>, String> {
    let guard = state.storage.lock().map_err(|e| e.to_string())?;
    Ok(guard.list_backups())
}

// ---- Reminders ----
#[tauri::command]
pub fn list_reminders(state: State<'_, AppState>) -> Result<Vec<Reminder>, String> {
    let guard = state.storage.lock().map_err(|e| e.to_string())?;
    guard.list_reminders()
}

#[tauri::command]
pub fn upsert_reminder(
    app: AppHandle,
    state: State<'_, AppState>,
    reminder: Reminder,
) -> Result<Reminder, String> {
    let saved = {
        let mut guard = state.storage.lock().map_err(|e| e.to_string())?;
        guard.upsert_reminder(reminder)?
    };
    let _ = app.emit("bq://reminders-changed", ());
    Ok(saved)
}

#[tauri::command]
pub fn delete_reminder(app: AppHandle, state: State<'_, AppState>, id: String) -> Result<(), String> {
    {
        let mut guard = state.storage.lock().map_err(|e| e.to_string())?;
        guard.delete_reminder(&id)?;
    }
    let _ = app.emit("bq://reminders-changed", ());
    Ok(())
}

// ---- Clipboard ----
#[tauri::command]
pub fn list_clipboard(state: State<'_, AppState>) -> Result<Vec<ClipboardItem>, String> {
    let guard = state.storage.lock().map_err(|e| e.to_string())?;
    guard.list_clipboard()
}

#[tauri::command]
pub fn delete_clipboard_item(state: State<'_, AppState>, id: String) -> Result<(), String> {
    let mut guard = state.storage.lock().map_err(|e| e.to_string())?;
    guard.delete_clipboard_item(&id)
}

#[tauri::command]
pub fn clear_clipboard(state: State<'_, AppState>) -> Result<(), String> {
    let mut guard = state.storage.lock().map_err(|e| e.to_string())?;
    guard.clear_clipboard()
}

#[tauri::command]
pub fn copy_text_to_clipboard(text: String) -> Result<(), String> {
    let mut cb = arboard::Clipboard::new().map_err(|e| format!("剪贴板不可用: {e}"))?;
    cb.set_text(text).map_err(|e| format!("写入剪贴板失败: {e}"))
}

#[tauri::command]
pub fn clipboard_item_to_note(
    app: AppHandle,
    state: State<'_, AppState>,
    item: ClipboardItem,
) -> Result<Note, String> {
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
        let mut guard = state.storage.lock().map_err(|e| e.to_string())?;
        guard.create_note(None, Some(title), Some(item.content))?
    };
    let _ = open_or_focus_note_window(&app, &note);
    let _ = app.emit("bq://notes-changed", ());
    Ok(note)
}

// ---- Screenshot Pin ----
#[tauri::command]
pub fn start_capture_pin(app: AppHandle, state: State<'_, AppState>) -> Result<(), String> {
    start_screen_capture(&app, &state)
}

#[tauri::command]
pub fn get_pending_capture(state: State<'_, AppState>) -> Result<Option<ScreenCaptureResult>, String> {
    let guard = state.capture.lock().map_err(|e| e.to_string())?;
    Ok(guard.meta.clone())
}

#[tauri::command]
pub fn finish_capture_pin(
    app: AppHandle,
    state: State<'_, AppState>,
    x: u32,
    y: u32,
    w: u32,
    h: u32,
    screen_x: f64,
    screen_y: f64,
) -> Result<String, String> {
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
    if let Some(overlay) = app.get_webview_window("capture-overlay") {
        let _ = overlay.close();
    }
    open_pin_image_window(&app, &asset_rel, w as f64, h as f64, screen_x, screen_y)?;
    Ok(asset_rel)
}

#[tauri::command]
pub fn cancel_capture_pin(app: AppHandle, state: State<'_, AppState>) -> Result<(), String> {
    if let Ok(mut cap) = state.capture.lock() {
        cap.clear();
    }
    if let Some(overlay) = app.get_webview_window("capture-overlay") {
        let _ = overlay.close();
    }
    Ok(())
}

#[tauri::command]
pub fn pin_image_to_note(
    app: AppHandle,
    state: State<'_, AppState>,
    asset_rel: String,
) -> Result<Note, String> {
    let content = format!("![]({asset_rel})\n\n");
    let note = {
        let mut guard = state.storage.lock().map_err(|e| e.to_string())?;
        guard.create_note(None, Some("截图贴图便签".into()), Some(content))?
    };
    let _ = open_or_focus_note_window(&app, &note);
    let _ = app.emit("bq://notes-changed", ());
    Ok(note)
}

// ---- Config & Portable Explorer ----
#[tauri::command]
pub fn get_config(state: State<'_, AppState>) -> Result<AppConfig, String> {
    let guard = state.storage.lock().map_err(|e| e.to_string())?;
    Ok(guard.load_config())
}

#[tauri::command]
pub fn save_config(
    app: AppHandle,
    state: State<'_, AppState>,
    config: AppConfig,
) -> Result<AppConfig, String> {
    let saved = {
        let guard = state.storage.lock().map_err(|e| e.to_string())?;
        let previous = guard.load_config();
        if previous.auto_start != config.auto_start {
            set_windows_autostart(config.auto_start)?;
        }
        guard.save_config(&config).inspect_err(|_| {
            if previous.auto_start != config.auto_start {
                let _ = set_windows_autostart(previous.auto_start);
            }
        })?
    };
    crate::reload_shortcuts(&app, &state);
    let _ = app.emit("bq://config-changed", &saved);
    Ok(saved)
}

#[tauri::command]
pub fn open_portable_dir(state: State<'_, AppState>) -> Result<String, String> {
    let dir = {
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
}

// ---- v0.3.0: Quick Capture, Desktop Tiling, Workspaces, Wikilinks & Card Export ----
#[tauri::command]
pub fn open_quick_capture(app: AppHandle) -> Result<(), String> {
    open_or_focus_quick_capture(&app)
}

#[tauri::command]
pub fn quick_capture_submit(
    app: AppHandle,
    state: State<'_, AppState>,
    text: String,
    as_new_note: bool,
    open_window: Option<bool>,
) -> Result<Note, String> {
    let note = {
        let mut guard = state.storage.lock().map_err(|e| e.to_string())?;
        guard.quick_capture_submit(&text, as_new_note)?
    };
    if open_window.unwrap_or(as_new_note) {
        let _ = open_or_focus_note_window(&app, &note);
    }
    if let Some(win) = app.get_webview_window("quick-capture") {
        let _ = win.hide();
    }
    let _ = app.emit("bq://note-updated", &note);
    let _ = app.emit("bq://notes-changed", ());
    Ok(note)
}

#[tauri::command]
pub fn arrange_notes(
    app: AppHandle,
    state: State<'_, AppState>,
    layout: String,
) -> Result<usize, String> {
    arrange_desktop_notes(&app, &state, &layout)
}

#[tauri::command]
pub fn switch_workspace(
    app: AppHandle,
    state: State<'_, AppState>,
    workspace: String,
) -> Result<usize, String> {
    switch_desktop_workspace(&app, &state, &workspace)
}

#[tauri::command]
pub fn open_note_by_title(
    app: AppHandle,
    state: State<'_, AppState>,
    title: String,
) -> Result<Note, String> {
    let note = {
        let mut guard = state.storage.lock().map_err(|e| e.to_string())?;
        guard.find_or_create_by_title(&title)?
    };
    open_or_focus_note_window(&app, &note)?;
    state.storage.lock().map_err(|e|e.to_string())?.set_desktop_closed(&note.id,false)?;
    let _ = app.emit("bq://notes-changed", ());
    Ok(note)
}

#[tauri::command]
pub fn save_exported_card_png(
    state: State<'_, AppState>,
    title: String,
    data_base64: String,
) -> Result<String, String> {
    let raw_b64 = data_base64
        .split_once(',')
        .map(|(_, b)| b)
        .unwrap_or(&data_base64);
    let bytes = B64
        .decode(raw_b64)
        .map_err(|e| format!("长图 base64 解码失败: {e}"))?;
    let guard = state.storage.lock().map_err(|e| e.to_string())?;
    guard.save_exported_png(&title, &bytes)
}

#[tauri::command]
pub fn apply_font_size_to_all_notes(
    app: AppHandle,
    state: State<'_, AppState>,
    font_size: u16,
) -> Result<usize, String> {
    let updated_notes = {
        let mut guard = state.storage.lock().map_err(|e| e.to_string())?;
        guard.apply_font_size_to_all_notes(font_size)?
    };
    let count = updated_notes.len();
    for note in updated_notes {
        let _ = app.emit("bq://note-updated", &note);
    }
    let _ = app.emit("bq://notes-changed", ());
    Ok(count)
}
