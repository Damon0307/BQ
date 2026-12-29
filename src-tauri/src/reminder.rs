use crate::storage::StorageEngine;
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};
use tauri::{AppHandle, Emitter, Manager, WebviewUrl, WebviewWindowBuilder};
use tauri_plugin_notification::NotificationExt;

/// Background scheduler ticking every 10 seconds to:
/// 1. Fire due note reminders via Windows notifications & live highlight events.
/// 2. Auto-relock idle unlocked encrypted notes after `config.auto_lock_minutes`.
pub fn spawn_reminder_scheduler(app: AppHandle, storage: Arc<Mutex<StorageEngine>>) {
    std::thread::spawn(move || loop {
        std::thread::sleep(std::time::Duration::from_secs(10));

        check_break(&app);
        let (due, relocked_notes) = if let Ok(mut guard) = storage.lock() {
            let due_list = guard.pop_due_reminders().unwrap_or_default();
            let expired = guard.relock_expired_notes();
            (due_list, expired)
        } else {
            (Vec::new(), Vec::new())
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

        if !relocked_notes.is_empty() {
            for note in relocked_notes {
                let _ = app.emit("bq://note-updated", &note);
            }
            let _ = app.emit("bq://notes-changed", ());
        }
    });
}

const HOUR: Duration = Duration::from_secs(3600);
const LABEL: &str = "break-reminder";

pub struct BreakClock {
    next: Option<Instant>,
    last_tick: Instant,
}

impl BreakClock {
    pub fn new(enabled: bool) -> Self {
        let now = Instant::now();
        Self { next: enabled.then_some(now + HOUR), last_tick: now }
    }

    fn tick(&mut self, now: Instant, hidden: bool) -> bool {
        let Some(next) = self.next else { return false; };
        let interrupted = now.saturating_duration_since(self.last_tick) > Duration::from_secs(90);
        self.last_tick = now;
        if interrupted || now >= next {
            // Skip missed reminders after suspend, and never deliver a backlog.
            self.next = Some(now + HOUR);
            return !hidden && !interrupted;
        }
        false
    }
}

pub fn configure_break(app: &AppHandle, enabled: bool) {
    if let Ok(mut clock) = app.state::<Mutex<BreakClock>>().lock() {
        *clock = BreakClock::new(enabled);
    }
    if !enabled {
        if let Some(win) = app.get_webview_window(LABEL) { let _ = win.destroy(); }
    }
}

fn allowed(app: &AppHandle) -> bool {
    let state = app.state::<crate::windows::AppState>();
    let hidden = state.boss_active.lock().map(|b| *b).unwrap_or(true);
    !hidden && app.state::<Mutex<BreakClock>>().lock().map(|c|c.next.is_some()).unwrap_or(false)
}

fn check_break(app: &AppHandle) {
    let state = app.state::<crate::windows::AppState>();
    let hidden = state.boss_active.lock().map(|b| *b).unwrap_or(true);
    let due = app.state::<Mutex<BreakClock>>().lock()
        .map(|mut clock| clock.tick(Instant::now(), hidden)).unwrap_or(false);
    if !due || !allowed(app) || app.get_webview_window(LABEL).is_some() { return; }
    let Some(m) = app.primary_monitor().ok().flatten() else { return; };
    let x = (m.position().x as f64 + m.size().width as f64) / m.scale_factor() - 368.;
    let y = (m.position().y as f64 + m.size().height as f64) / m.scale_factor() - 210.;
    let popup = WebviewWindowBuilder::new(app, LABEL, WebviewUrl::App("index.html#break-reminder".into()))
        .inner_size(344., 120.).position(x,y).title("喝水活动提醒")
        .focused(false).decorations(false).resizable(false).always_on_top(true)
        .skip_taskbar(true).build();
    if let Ok(win) = popup {
        if !allowed(app) { let _ = win.destroy(); return; }
        std::thread::spawn(move || {
            std::thread::sleep(Duration::from_secs(12));
            let _ = win.destroy();
        });
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn old_config_and_new_install_opt_out() {
        let mut input = serde_json::to_value(crate::models::AppConfig::default()).unwrap();
        assert_eq!(input["break_reminder_enabled"], false);
        input.as_object_mut().unwrap().remove("break_reminder_enabled");
        let cfg: crate::models::AppConfig = serde_json::from_value(input).unwrap();
        assert!(!cfg.break_reminder_enabled);
    }
    #[test]
    fn break_clock_respects_disable_suspend_and_privacy() {
        let mut c = BreakClock::new(false);
        assert!(!c.tick(Instant::now()+HOUR,false));
        c = BreakClock::new(true);
        let start = c.last_tick;
        for i in 1..=360 {
            assert_eq!(c.tick(start+Duration::from_secs(10*i),false),i==360);
        }
        assert!(!c.tick(start+HOUR,false));
        for i in 361..=720 {
            assert!(!c.tick(start+Duration::from_secs(10*i),true));
        }
        assert!(!c.tick(start+HOUR*2,false));
        assert!(!c.tick(start+HOUR*6,false));
        assert_eq!(c.next,Some(start+HOUR*7));
    }
}
