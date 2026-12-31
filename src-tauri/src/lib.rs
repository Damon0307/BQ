pub mod capture;
pub mod clipboard;
pub mod commands;
pub mod crypto;
pub mod markdown;
pub mod market;
pub mod models;
pub mod portable;
pub mod reminder;
pub mod storage;
pub mod watcher;
pub mod win32;
pub mod windows;

use capture::PendingCapture;
use clipboard::ClipboardRuntimeConfig;
use models::SkinId;
use std::sync::{Arc, Mutex, OnceLock};
use storage::StorageEngine;
use tauri::menu::{Menu, MenuItem, PredefinedMenuItem};
use tauri::tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent};
use tauri::{Emitter, Manager};
use tauri_plugin_global_shortcut::{GlobalShortcutExt, ShortcutState};
use windows::{
    apply_hub_window_placement, arrange_desktop_notes, attach_hub_window_handlers,
    capture_and_flush_hub_state, open_or_focus_clipboard, open_or_focus_hub,
    open_or_focus_note_window, open_or_focus_quick_capture, spawn_geometry_saver,
    spawn_hub_geometry_saver, start_screen_capture, toggle_all_notes, toggle_boss_key,
    unlock_all_click_through, AppState,
};

/// Unregisters existing shortcuts and registers the provided config, returning an error listing
/// any shortcuts that failed (invalid syntax or already taken by another app) so callers can roll back.
pub(crate) fn apply_shortcut_config(
    app: &tauri::AppHandle,
    shortcuts: &models::ShortcutConfig,
) -> Result<(), String> {
    let _ = app.global_shortcut().unregister_all();

    let pairs: Vec<(String, &'static str)> = vec![
        (shortcuts.new_note.clone(), "new_note"),
        (shortcuts.toggle_all.clone(), "toggle_all"),
        (shortcuts.quick_search.clone(), "quick_search"),
        (shortcuts.quick_capture.clone(), "quick_capture"),
        (shortcuts.boss_key.clone(), "boss_key"),
        (shortcuts.capture_pin.clone(), "capture_pin"),
        (shortcuts.clipboard_panel.clone(), "clipboard_panel"),
        (shortcuts.unlock_click_through.clone(), "unlock_click_through"),
    ];

    let mut failures: Vec<String> = Vec::new();
    for (shortcut_str, action) in pairs {
        if shortcut_str.trim().is_empty() {
            continue;
        }
        let action_name = action;
        if let Err(e) = app.global_shortcut().on_shortcut(shortcut_str.as_str(), move |app_handle, _shortcut, event| {
                if event.state() != ShortcutState::Pressed {
                    return;
                }
                let app = app_handle.clone();
                tauri::async_runtime::spawn_blocking(move || {
                    let app_state = app.state::<AppState>();
                    match action_name {
                        "new_note" => {
                            if let Ok(mut guard) = app_state.storage.lock() {
                                if let Ok(note) = guard.create_note(None, None, None) {
                                    drop(guard);
                                    let _ = open_or_focus_note_window(&app, &note);
                                    let _ = app.emit("bq://notes-changed", ());
                                }
                            }
                        }
                        "toggle_all" => {
                            let _ = toggle_all_notes(&app, &app_state);
                        }
                        "quick_search" => {
                            let _ = open_or_focus_hub(&app);
                            let _ = app.emit("bq://focus-search", ());
                        }
                        "quick_capture" => {
                            let _ = open_or_focus_quick_capture(&app);
                        }
                        "boss_key" => {
                            let _ = toggle_boss_key(&app, &app_state);
                        }
                        "capture_pin" => {
                            let _ = start_screen_capture(&app, &app_state);
                        }
                        "clipboard_panel" => {
                            let _ = open_or_focus_clipboard(&app);
                        }
                        "unlock_click_through" => {
                            let _ = unlock_all_click_through(&app, &app_state);
                        }
                        _ => {}
                    }
                });
        }) {
            failures.push(format!("{shortcut_str} ({e})"));
        }
    }

    if failures.is_empty() {
        Ok(())
    } else {
        Err(format!(
            "部分全局快捷键注册失败（可能格式无效或已被其他软件占用）：{}",
            failures.join("；")
        ))
    }
}

fn setup_tray(app: &tauri::App) -> Result<(), Box<dyn std::error::Error>> {
    let open_hub = MenuItem::with_id(app, "open_hub", "打开管理中心 / 全局搜索", true, None::<&str>)?;
    let quick_cap = MenuItem::with_id(app, "quick_cap", "快速记一条 (Quick Capture)", true, None::<&str>)?;
    let new_celadon = MenuItem::with_id(app, "new_celadon", "新建青瓦炊烟便签", true, None::<&str>)?;
    let new_snow = MenuItem::with_id(app, "new_snow", "新建雪域圣山便签", true, None::<&str>)?;
    let sep1 = PredefinedMenuItem::separator(app)?;
    let arrange_right = MenuItem::with_id(app, "arrange_right", "一键整理：靠右平铺便签", true, None::<&str>)?;
    let arrange_grid = MenuItem::with_id(app, "arrange_grid", "一键整理：网格平铺便签", true, None::<&str>)?;
    let capture = MenuItem::with_id(app, "capture", "轻量截图贴图", true, None::<&str>)?;
    let clipboard = MenuItem::with_id(app, "clipboard", "剪贴板历史", true, None::<&str>)?;
    let unlock_ct = MenuItem::with_id(app, "unlock_ct", "解除全部鼠标穿透", true, None::<&str>)?;
    let boss_key = MenuItem::with_id(app, "boss_key", "老板键（隐藏/恢复全部）", true, None::<&str>)?;
    let sep2 = PredefinedMenuItem::separator(app)?;
    let backup = MenuItem::with_id(app, "backup", "立即便携备份 (.zip)", true, None::<&str>)?;
    let quit = MenuItem::with_id(app, "quit", "退出 BQ", true, None::<&str>)?;

    let menu = Menu::with_items(
        app,
        &[
            &open_hub,
            &quick_cap,
            &new_celadon,
            &new_snow,
            &sep1,
            &arrange_right,
            &arrange_grid,
            &capture,
            &clipboard,
            &unlock_ct,
            &boss_key,
            &sep2,
            &backup,
            &quit,
        ],
    )?;

    let mut builder = TrayIconBuilder::new()
        .menu(&menu)
        .tooltip("BQ 便携便签 v1.0.3")
        .on_menu_event(|app_handle, event| {
            let id = event.id.as_ref().to_string();
            if id == "quit" {
                let app = app_handle.clone();
                tauri::async_runtime::spawn_blocking(move || {
                    app.state::<AppState>().keep_awake.set_enabled(false);
                    let _ = capture_and_flush_hub_state(&app);
                    app.exit(0);
                });
                return;
            }
            let app = app_handle.clone();
            tauri::async_runtime::spawn_blocking(move || {
                let state = app.state::<AppState>();
                match id.as_str() {
                    "open_hub" => {
                        let _ = open_or_focus_hub(&app);
                    }
                    "quick_cap" => {
                        let _ = open_or_focus_quick_capture(&app);
                    }
                    "new_celadon" => {
                        if let Ok(mut guard) = state.storage.lock() {
                            if let Ok(note) = guard.create_note(Some(SkinId::ClassicPaper), None, None) {
                                drop(guard);
                                let _ = open_or_focus_note_window(&app, &note);
                                let _ = app.emit("bq://notes-changed", ());
                            }
                        }
                    }
                    "new_snow" => {
                        if let Ok(mut guard) = state.storage.lock() {
                            if let Ok(note) = guard.create_note(Some(SkinId::TibetSnow), None, None) {
                                drop(guard);
                                let _ = open_or_focus_note_window(&app, &note);
                                let _ = app.emit("bq://notes-changed", ());
                            }
                        }
                    }
                    "arrange_right" => {
                        let _ = arrange_desktop_notes(&app, &state, "right");
                    }
                    "arrange_grid" => {
                        let _ = arrange_desktop_notes(&app, &state, "grid");
                    }
                    "capture" => {
                        let _ = start_screen_capture(&app, &state);
                    }
                    "clipboard" => {
                        let _ = open_or_focus_clipboard(&app);
                    }
                    "unlock_ct" => {
                        let _ = unlock_all_click_through(&app, &state);
                    }
                    "boss_key" => {
                        let _ = toggle_boss_key(&app, &state);
                    }
                    "backup" => {
                        if let Ok(guard) = state.storage.lock() {
                            let _ = guard.create_backup_zip();
                        }
                    }
                    _ => {}
                }
            });
        })
        .on_tray_icon_event(|tray, event| {
            if let TrayIconEvent::Click {
                button: MouseButton::Left,
                button_state: MouseButtonState::Up,
                ..
            } = event
            {
                let app = tray.app_handle().clone();
                tauri::async_runtime::spawn_blocking(move || {
                    let _ = open_or_focus_hub(&app);
                });
            }
        });

    if let Some(icon) = app.default_window_icon() {
        builder = builder.icon(icon.clone());
    }
    builder.build(app)?;
    Ok(())
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    let storage = StorageEngine::open(None).expect("Failed to initialize BQ portable storage");
    let init_cfg = storage.load_config();
    let clipboard_cfg = Arc::new(ClipboardRuntimeConfig::new(
        init_cfg.clipboard_monitor_enabled,
        init_cfg.clipboard_max_items,
    ));
    let notes_dir = storage.paths.notes_dir.clone();
    let storage_arc = Arc::new(Mutex::new(storage));
    let app_handle_slot = Arc::new(OnceLock::new());
    let geom_tx = spawn_geometry_saver(Arc::clone(&app_handle_slot), Arc::clone(&storage_arc));
    let last_hub_state = Arc::new(Mutex::new(init_cfg.hub_window.clone()));
    let hub_geom_tx = spawn_hub_geometry_saver(Arc::clone(&storage_arc), Arc::clone(&last_hub_state));
    let clipboard_cfg_for_monitor = Arc::clone(&clipboard_cfg);
    let start_minimized = std::env::args().any(|a| a == "--minimized");

    let app_state = AppState {
        storage: Arc::clone(&storage_arc),
        capture: Arc::new(Mutex::new(PendingCapture::default())),
        boss_hidden_labels: Arc::new(Mutex::new(Vec::new())),
        boss_active: Arc::new(Mutex::new(false)),
        notes_visible: Arc::new(Mutex::new(true)),
        geom_tx,
        hub_geom_tx,
        last_hub_state,
        clipboard_cfg,
        keep_awake: Arc::new(win32::KeepAwakeController::new(init_cfg.prevent_sleep)),
        http_client: market::build_http_client(),
        market_runtime: Arc::new(Mutex::new(market::MarketRuntimeState::default())),
        market_refresh_lock: Arc::new(tokio::sync::Mutex::new(())),
    };

    tauri::Builder::default()
        .plugin(tauri_plugin_global_shortcut::Builder::new().build())
        .plugin(tauri_plugin_notification::init())
        .plugin(tauri_plugin_dialog::init())
        .manage(Mutex::new(reminder::BreakClock::new(init_cfg.break_reminder_enabled)))
        .manage(app_state)
        .setup(move |app| {
            let handle = app.handle().clone();
            let _ = app_handle_slot.set(handle.clone());
            let state = app.state::<AppState>();

            if let Some(hub) = app.get_webview_window("hub") {
                win32::apply_windows_window_polish(&hub);
                apply_hub_window_placement(&handle, &hub);
                attach_hub_window_handlers(&handle, &hub);
                if start_minimized {
                    let _ = hub.hide();
                } else {
                    let _ = hub.show();
                    let _ = hub.set_focus();
                }
            }

            let _ = setup_tray(app);
            if let Ok(guard) = state.storage.lock() {
                let _ = apply_shortcut_config(&handle, &guard.load_config().shortcuts);
            }

            // Spawn background services: .md watcher, reminder + auto-relock ticker, clipboard monitor, A-share market watch
            watcher::spawn_notes_watcher(handle.clone(), Arc::clone(&storage_arc), notes_dir);
            reminder::spawn_reminder_scheduler(handle.clone(), Arc::clone(&storage_arc));
            clipboard::spawn_clipboard_monitor(
                handle.clone(),
                Arc::clone(&storage_arc),
                clipboard_cfg_for_monitor,
            );
            market::spawn_market_monitor(handle.clone());

            // Restore pinned desktop notes off the main thread after hub finishes initial setup
            let restore_handle = handle.clone();
            let restore_storage = Arc::clone(&storage_arc);
            tauri::async_runtime::spawn_blocking(move || {
                std::thread::sleep(std::time::Duration::from_millis(120));
                let pinned_notes = if let Ok(guard) = restore_storage.lock() {
                    guard
                        .list_notes(false)
                        .unwrap_or_default()
                        .into_iter()
                        .filter(|n| n.pinned && !n.archived)
                        .collect::<Vec<_>>()
                } else {
                    Vec::new()
                };
                for note in pinned_notes {
                    let _ = open_or_focus_note_window(&restore_handle, &note);
                }
            });

            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            commands::close_current_window,
            commands::list_notes,
            commands::get_note,
            commands::create_note,
            commands::update_note,
            commands::soft_delete_note,
            commands::restore_note,
            commands::permanent_delete_note,
            commands::empty_trash,
            commands::search_notes,
            commands::open_note_window,
            commands::open_hub_window,
            commands::open_clipboard_panel,
            commands::dock_note_window,
            commands::trigger_boss_key,
            commands::trigger_toggle_all_notes,
            commands::unlock_click_through_all,
            commands::list_todos,
            commands::toggle_todo,
            commands::list_revisions,
            commands::restore_revision,
            commands::lock_note,
            commands::relock_note,
            commands::unlock_note,
            commands::remove_note_lock,
            commands::save_pasted_image,
            commands::read_asset_data_url,
            commands::stock_memos,
            commands::import_backup,
            commands::create_backup,
            commands::list_backups,
            commands::list_reminders,
            commands::upsert_reminder,
            commands::delete_reminder,
            commands::list_clipboard,
            commands::delete_clipboard_item,
            commands::clear_clipboard,
            commands::copy_text_to_clipboard,
            commands::clipboard_item_to_note,
            commands::start_capture_pin,
            commands::get_pending_capture,
            commands::finish_capture_pin,
            commands::cancel_capture_pin,
            commands::pin_image_to_note,
            commands::get_config,
            commands::save_config,
            commands::open_portable_dir,
            commands::open_quick_capture,
            commands::quick_capture_submit,
            commands::arrange_notes,
            commands::switch_workspace,
            commands::open_note_by_title,
            commands::save_exported_card_png,
            commands::apply_font_size_to_all_notes,
            commands::get_market_snapshot,
            commands::refresh_market_quotes,
            commands::test_market_sources,
            commands::search_a_shares,
            commands::add_watch_stock,
            commands::remove_watch_stock,
            commands::set_watch_stock_hidden,
            commands::cleanup_inactive_hidden_stocks,
            commands::get_stock_intraday,
            commands::get_market_intraday_batch,
            commands::toggle_pin_watch_stock,
            commands::upsert_price_alert,
            commands::delete_price_alert,
            commands::reset_price_alert,
            commands::mark_market_alerts_read,
            commands::clear_market_alert_logs,
            commands::create_stock_note,
            commands::export_original_image,
            commands::snap_neighbors,
            commands::list_recovery_drafts,
            commands::get_recovery_draft,
            commands::save_recovery_draft,
            commands::clear_recovery_draft,
            commands::save_recovery_draft_as_copy,
            commands::save_hub_window_state,
        ])
        .run(tauri::generate_context!())
        .expect("error while running BQ portable notes");
}
