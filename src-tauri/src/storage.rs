use crate::crypto::{decrypt_content, encrypt_content, is_encrypted_block};
use crate::markdown::{
    content_hash, extract_todos, has_broken_frontmatter, parse_note_markdown, safe_note_filename,
    serialize_note_markdown, toggle_todo_line,
};
use crate::models::{
    AppConfig, BackupInfo, ClipboardItem, HubWindowState, Note, NoteBounds, NoteRevision,
    NoteUpdatePayload, PriceAlert, PriceAlertLog, PriceAlertPayload, RecoveryDraft, Reminder,
    SkinId, TodoItem, WatchStock,
};
use crate::portable::PortablePaths;
use chrono::{DateTime, Datelike, Duration, Utc};
use rusqlite::{params, Connection, OptionalExtension};
use sha2::{Digest, Sha256};
use std::collections::HashMap;
use std::fs;
use std::io::Write;
use std::path::{Path, PathBuf};
use std::time::Instant;
use uuid::Uuid;

mod transfer;

pub struct StorageEngine {
    pub paths: PortablePaths,
    conn: Connection,
    /// In-memory session keys for currently unlocked encrypted notes (never persisted to disk).
    unlocked_passwords: HashMap<String, String>,
    /// Tracks last access time of unlocked notes for idle auto-relock.
    unlocked_at: HashMap<String, Instant>,
    /// Tracks recent hashes written by BQ itself so the filesystem watcher avoids redundant reloads.
    known_hashes: HashMap<String, String>,
}

impl StorageEngine {
    pub fn open(override_root: Option<PathBuf>) -> Result<Self, String> {
        let paths = PortablePaths::resolve(override_root)?;
        let conn = Connection::open(&paths.db_path)
            .map_err(|e| format!("Failed to open SQLite database: {e}"))?;

        conn.execute_batch(
            "
            PRAGMA journal_mode = WAL;
            PRAGMA synchronous = NORMAL;
            PRAGMA foreign_keys = ON;

            CREATE TABLE IF NOT EXISTS notes_meta (
                id TEXT PRIMARY KEY,
                title TEXT NOT NULL,
                content TEXT NOT NULL,
                skin TEXT NOT NULL,
                paper_color TEXT NOT NULL,
                celadon_watermark TEXT NOT NULL DEFAULT 'smoke',
                ink_variant TEXT NOT NULL,
                ink_watermark TEXT NOT NULL,
                workspace TEXT NOT NULL DEFAULT '默认',
                tags_json TEXT NOT NULL,
                pinned INTEGER NOT NULL DEFAULT 0,
                locked INTEGER NOT NULL DEFAULT 0,
                collapsed INTEGER NOT NULL DEFAULT 0,
                click_through INTEGER NOT NULL DEFAULT 0,
                edge_dock TEXT NOT NULL DEFAULT 'none',
                opacity REAL NOT NULL DEFAULT 0.98,
                font_size INTEGER NOT NULL DEFAULT 16,
                bounds_json TEXT NOT NULL,
                archived INTEGER NOT NULL DEFAULT 0,
                deleted INTEGER NOT NULL DEFAULT 0,
                file_path TEXT NOT NULL,
                content_hash TEXT NOT NULL,
                created_at TEXT NOT NULL,
                updated_at TEXT NOT NULL
            );

            CREATE VIRTUAL TABLE IF NOT EXISTS notes_fts USING fts5(
                note_id UNINDEXED,
                title,
                tags,
                content,
                tokenize = 'trigram'
            );

            CREATE TABLE IF NOT EXISTS todos_index (
                note_id TEXT NOT NULL,
                note_title TEXT NOT NULL,
                line_number INTEGER NOT NULL,
                text TEXT NOT NULL,
                checked INTEGER NOT NULL DEFAULT 0,
                skin TEXT NOT NULL,
                updated_at TEXT NOT NULL,
                PRIMARY KEY (note_id, line_number)
            );

            CREATE TABLE IF NOT EXISTS sealed_history(note_id TEXT PRIMARY KEY, payload TEXT NOT NULL);
            CREATE TABLE IF NOT EXISTS bq_migrations(name TEXT PRIMARY KEY);
            CREATE TABLE IF NOT EXISTS note_revisions (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                note_id TEXT NOT NULL,
                title TEXT NOT NULL,
                content TEXT NOT NULL,
                content_hash TEXT NOT NULL,
                created_at TEXT NOT NULL
            );
            CREATE INDEX IF NOT EXISTS idx_revisions_note ON note_revisions(note_id, id DESC);

            CREATE TABLE IF NOT EXISTS reminders (
                id TEXT PRIMARY KEY,
                note_id TEXT NOT NULL,
                note_title TEXT NOT NULL,
                fire_at TEXT NOT NULL,
                repeat_rule TEXT NOT NULL DEFAULT 'none',
                enabled INTEGER NOT NULL DEFAULT 1,
                last_fired_at TEXT
            );

            CREATE TABLE IF NOT EXISTS clipboard_history (
                id TEXT PRIMARY KEY,
                kind TEXT NOT NULL,
                content TEXT NOT NULL,
                preview TEXT NOT NULL,
                asset_path TEXT,
                content_hash TEXT NOT NULL UNIQUE,
                pinned INTEGER NOT NULL DEFAULT 0,
                created_at TEXT NOT NULL
            );

            CREATE TABLE IF NOT EXISTS stock_memos(symbol TEXT PRIMARY KEY, fields TEXT NOT NULL);
            CREATE TABLE IF NOT EXISTS watchlist_items (
                symbol TEXT PRIMARY KEY,
                name TEXT NOT NULL,
                pinned INTEGER NOT NULL DEFAULT 0,
                hidden INTEGER NOT NULL DEFAULT 0,
                sort_order INTEGER NOT NULL DEFAULT 0,
                created_at TEXT NOT NULL
            );

            CREATE TABLE IF NOT EXISTS price_alerts (
                id TEXT PRIMARY KEY,
                symbol TEXT NOT NULL,
                stock_name TEXT NOT NULL,
                condition TEXT NOT NULL,
                threshold REAL NOT NULL,
                repeat_mode TEXT NOT NULL DEFAULT 'once',
                cooldown_minutes INTEGER NOT NULL DEFAULT 30,
                note TEXT NOT NULL DEFAULT '',
                write_to_note INTEGER NOT NULL DEFAULT 0,
                enabled INTEGER NOT NULL DEFAULT 1,
                last_triggered_at TEXT,
                last_triggered_price REAL,
                created_at TEXT NOT NULL
            );
            CREATE INDEX IF NOT EXISTS idx_price_alerts_symbol ON price_alerts(symbol);

            CREATE TABLE IF NOT EXISTS price_alert_logs (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                alert_id TEXT NOT NULL,
                symbol TEXT NOT NULL,
                stock_name TEXT NOT NULL,
                condition TEXT NOT NULL,
                threshold REAL NOT NULL,
                triggered_price REAL NOT NULL,
                triggered_change_pct REAL NOT NULL,
                note TEXT NOT NULL DEFAULT '',
                read INTEGER NOT NULL DEFAULT 0,
                triggered_at TEXT NOT NULL
            );
            CREATE INDEX IF NOT EXISTS idx_price_alert_logs_id ON price_alert_logs(id DESC);
            ",
        )
        .map_err(|e| format!("Failed to initialize SQLite schema: {e}"))?;

        // Backward-compatible migrations for v0.1.0 / v0.2.0 databases
        let _ = conn.execute(
            "ALTER TABLE notes_meta ADD COLUMN font_size INTEGER NOT NULL DEFAULT 16",
            [],
        );
        let _ = conn.execute(
            "ALTER TABLE notes_meta ADD COLUMN celadon_watermark TEXT NOT NULL DEFAULT 'smoke'",
            [],
        );
        let _ = conn.execute(
            "ALTER TABLE notes_meta ADD COLUMN workspace TEXT NOT NULL DEFAULT '默认'",
            [],
        );
        let _ = conn.execute(
            "ALTER TABLE watchlist_items ADD COLUMN hidden INTEGER NOT NULL DEFAULT 0",
            [],
        );

        let mut engine = Self {
            paths,
            conn,
            unlocked_passwords: HashMap::new(),
            unlocked_at: HashMap::new(),
            known_hashes: HashMap::new(),
        };

        engine.sync_from_disk()?;
        engine.upgrade_portable_data()?;
        engine.migrate_legacy_small_font_once();
        engine.migrate_unpin_starter_welcome_once();
        Ok(engine)
    }

    /// One-time smooth upgrade from v0.1–v0.3.1: bumps untouched 14px notes to comfortable 16px
    /// when `config.json` predates the `default_font_size` field.
    fn migrate_legacy_small_font_once(&mut self) {
        if !self.paths.config_path.exists() {
            return;
        }
        let Ok(raw) = fs::read_to_string(&self.paths.config_path) else {
            return;
        };
        if raw.contains("\"default_font_size\"") {
            return;
        }
        let ids: Vec<String> = {
            let Ok(mut stmt) = self
                .conn
                .prepare("SELECT id FROM notes_meta WHERE deleted = 0 AND font_size = 14")
            else {
                return;
            };
            let Ok(rows) = stmt.query_map([], |r| r.get::<_, String>(0)) else {
                return;
            };
            rows.flatten().collect()
        };
        for id in ids {
            if let Ok(Some(mut note)) = self.get_raw_note(&id) {
                note.font_size = 16;
                let _ = self.write_and_index_note(note, false);
            }
        }
        // Persist config so this migration runs strictly once
        let cfg = self.load_config();
        let _ = self.save_config(&cfg);
    }

    /// One-time upgrade for v0.3.5: unpins legacy starter welcome notes so they stop auto-popping
    /// as standalone windows on startup, while respecting any subsequent manual re-pin by the user.
    fn migrate_unpin_starter_welcome_once(&mut self) {
        let mut cfg = self.load_config();
        if cfg.welcome_unpinned_v1 {
            return;
        }
        let ids: Vec<String> = {
            let Ok(mut stmt) = self.conn.prepare(
                "SELECT id FROM notes_meta WHERE deleted = 0 AND pinned = 1 AND title IN ('青瓦炊烟 · 欢迎使用 BQ', '水墨清笺 · 欢迎使用 BQ')",
            ) else {
                return;
            };
            let Ok(rows) = stmt.query_map([], |r| r.get::<_, String>(0)) else {
                return;
            };
            rows.flatten().collect()
        };
        for id in ids {
            if let Ok(Some(mut note)) = self.get_raw_note(&id) {
                note.pinned = false;
                let _ = self.write_and_index_note(note, false);
            }
        }
        cfg.welcome_unpinned_v1 = true;
        let _ = self.save_config(&cfg);
    }

    pub fn load_config(&self) -> AppConfig {
        let mut cfg = if self.paths.config_path.exists() {
            let raw = fs::read_to_string(&self.paths.config_path).unwrap_or_default();
            let was_legacy_ink = raw.contains("\"default_skin\": \"ink-wash\"")
                || raw.contains("\"default_skin\":\"ink-wash\"");
            let mut parsed = match serde_json::from_str::<AppConfig>(&raw) {
                Ok(p) => p,
                Err(_) => {
                    // Preserve the unreadable config file for manual recovery before falling back.
                    let corrupt_bak = self.paths.config_path.with_extension("json.corrupt.bak");
                    let _ = fs::copy(&self.paths.config_path, &corrupt_bak);
                    AppConfig::default()
                }
            };
            // Seamlessly migrate legacy v0.1–v0.3.0 ink-wash default to 青瓦炊烟
            if was_legacy_ink {
                parsed.default_skin = SkinId::ClassicPaper;
                let _ = self.save_config(&parsed);
            }
            parsed
        } else {
            let default_cfg = AppConfig::default();
            let _ = self.save_config(&default_cfg);
            default_cfg
        };
        cfg.portable_dir = self.paths.data_dir.to_string_lossy().to_string();
        cfg.custom_fonts = self.paths.discover_custom_fonts();
        cfg
    }

    pub fn save_config(&self, cfg: &AppConfig) -> Result<AppConfig, String> {
        let json =
            serde_json::to_string_pretty(cfg).map_err(|e| format!("Config serialize error: {e}"))?;
        Self::atomic_write_text(&self.paths.config_path, &json)?;
        Ok(self.load_config())
    }

    pub fn update_hub_window_state(&self, state: HubWindowState) -> Result<HubWindowState, String> {
        if !state.x.is_finite()
            || !state.y.is_finite()
            || !state.w.is_finite()
            || !state.h.is_finite()
        {
            return Err("窗口坐标无效".into());
        }
        let mut cfg = self.load_config();
        cfg.hub_window = Some(state.clone());
        self.save_config(&cfg)?;
        Ok(state)
    }

    /// Scans `./data/notes/` and `./data/trash/` to ingest externally added or edited `.md` files.
    pub fn sync_from_disk(&mut self) -> Result<usize, String> {
        let mut synced = 0usize;
        let scan_targets = [
            (self.paths.notes_dir.clone(), false),
            (self.paths.trash_dir.clone(), true),
        ];

        for (dir, is_deleted) in scan_targets {
            let Ok(entries) = fs::read_dir(&dir) else {
                continue;
            };
            for entry in entries.flatten() {
                let path = entry.path();
                if !path.is_file() {
                    continue;
                }
                if path.extension().and_then(|e| e.to_str()) != Some("md") {
                    continue;
                }
                let Ok(raw) = fs::read_to_string(&path) else {
                    continue;
                };
                let hash = content_hash(&raw);
                let path_str = path.to_string_lossy().to_string();

                let existing_hash: Option<String> = self
                    .conn
                    .query_row(
                        "SELECT content_hash FROM notes_meta WHERE file_path = ?1",
                        params![&path_str],
                        |r| r.get(0),
                    )
                    .optional()
                    .unwrap_or(None);

                if existing_hash.as_deref() == Some(hash.as_str()) {
                    self.known_hashes.insert(path_str, hash);
                    continue;
                }

                if has_broken_frontmatter(&raw) {
                    // Do not overwrite intact DB data or pollute content with raw frontmatter text
                    // while an external editor left a half-written or invalid YAML block.
                    continue;
                }
                let mut note = parse_note_markdown(&raw, &path_str, is_deleted);
                let mut need_writeback = false;

                // 1) A given file_path always maps to the same note id in SQLite (prevents duplicate
                //    rows for the same file when frontmatter id was edited or fallback used a new UUID).
                let existing_for_path: Option<String> = self
                    .conn
                    .query_row(
                        "SELECT id FROM notes_meta WHERE file_path = ?1 LIMIT 1",
                        params![&path_str],
                        |r| r.get(0),
                    )
                    .optional()
                    .unwrap_or(None);
                if let Some(bound_id) = existing_for_path {
                    if note.id != bound_id {
                        note.id = bound_id;
                        need_writeback = true;
                    }
                }

                // 2) A copied .md file with a frontmatter id that already belongs to a DIFFERENT path
                //    gets a fresh UUID written back to its own frontmatter, so the two files never
                //    overwrite each other's SQLite row and file_path.
                let id_owner_path: Option<String> = self
                    .conn
                    .query_row(
                        "SELECT file_path FROM notes_meta WHERE id = ?1",
                        params![&note.id],
                        |r| r.get(0),
                    )
                    .optional()
                    .unwrap_or(None);
                if let Some(owner_path) = id_owner_path {
                    if owner_path != path_str {
                        note.id = Uuid::new_v4().to_string();
                        need_writeback = true;
                    }
                }

                let final_hash = if need_writeback {
                    note.updated_at = Utc::now().to_rfc3339();
                    let rewritten = serialize_note_markdown(&note)?;
                    Self::atomic_write_text(&path, &rewritten)?;
                    content_hash(&rewritten)
                } else {
                    hash
                };

                self.upsert_note_in_db(&note, &final_hash)?;
                self.known_hashes.insert(path_str, final_hash);
                synced += 1;
            }
        }
        Ok(synced)
    }

    fn upgrade_portable_data(&mut self) -> Result<(),String> {
        let done: bool = self.conn.query_row(
            "SELECT EXISTS(SELECT 1 FROM bq_migrations WHERE name='portable_038')", [], |r|r.get(0)
        ).map_err(|e|e.to_string())?;
        if done { return Ok(()); }
        if !self.paths.config_path.exists() { self.seed_welcome_notes_if_empty()?; }
        let legacy = fs::read(&self.paths.config_path).ok()
            .and_then(|raw|serde_json::from_slice::<serde_json::Value>(&raw).ok());
        let tx = self.conn.unchecked_transaction().map_err(|e|e.to_string())?;
        if let Some(rows) = legacy.as_ref().and_then(|v|v["watchlist"].as_array()) {
            let mut existing = self.list_watchlist()?;
            for row in rows {
                let Some(raw) = row["symbol"].as_str() else { continue; };
                let Ok(symbol) = crate::market::normalize_a_share_symbol(raw) else { continue; };
                if existing.iter().any(|stock|stock.symbol==symbol) { continue; }
                existing.push(self.add_watch_stock(&symbol,&symbol)?);
                for (key,condition) in [("upper","price_gte"),("lower","price_lte")] {
                    let Some(threshold) = row[key].as_f64().filter(|v|*v>0.0) else { continue; };
                    self.upsert_price_alert(PriceAlertPayload {
                        id: None, symbol:symbol.clone(), stock_name:symbol.clone(),
                        condition:condition.into(), threshold, repeat_mode:"daily".into(),
                        cooldown_minutes:60, note:String::new(), write_to_note:false, enabled:true
                    })?;
                }
            }
        }
        tx.execute("INSERT INTO bq_migrations(name) VALUES('portable_038')",[]).map_err(|e|e.to_string())?;
        tx.commit().map_err(|e|e.to_string())
    }

    fn seed_welcome_notes_if_empty(&mut self) -> Result<(), String> {
        let count: i64 = self
            .conn
            .query_row("SELECT COUNT(*) FROM notes_meta", [], |r| r.get(0))
            .unwrap_or(0);
        if count > 0 {
            return Ok(());
        }

        let now = Utc::now().to_rfc3339();
        let starter_notes = vec![
            Note {
                id: Uuid::new_v4().to_string(),
                title: "青瓦炊烟 · 欢迎使用 BQ".into(),
                content: "> 远山淡影，炊烟袅袅，随手记取灵感与要事。\n\n- [ ] 体验默认 **青瓦炊烟** 的 5 种清透青色与 4 款田园意象\n- [ ] 尝试双击标题栏「卷帘折叠」与 `Ctrl + 滚轮` 调透明度\n- [ ] 试试行内算式：= (128 * 3 + 45) / 2\n- [x] 所有数据保存在同级 `./data/` 目录，U 盘拷走即带走".into(),
                skin: SkinId::ClassicPaper,
                paper_color: "celadon".into(),
                celadon_watermark: "smoke".into(),
                ink_variant: "glacier".into(),
                ink_watermark: "peaks".into(),
                workspace: "默认".into(),
                tags: vec!["欢迎".into(), "青瓦".into()],
                pinned: false,
                locked: false,
                is_unlocked: true,
                collapsed: false,
                click_through: false,
                edge_dock: "none".into(),
                opacity: 0.98,
                font_size: 16,
                bounds: NoteBounds {
                    x: 120.0,
                    y: 90.0,
                    w: 400.0,
                    h: 440.0,
                },
                archived: false,
                deleted: false,
                file_path: String::new(),
                created_at: now.clone(),
                updated_at: now.clone(),
            },
            Note {
                id: Uuid::new_v4().to_string(),
                title: "雪域圣山 · 今日待办".into(),
                content: "> 圣湖如镜，雪峰晴空，把今天最重要的事理清。\n\n- [ ] 体验 **雪域圣山** 的「圣湖晴雪 / 日照金山 / 雪夜星河」与南迦雪峰、圣湖倒影、经幡山口意象\n- [ ] 输入 [[青瓦炊烟 · 欢迎使用 BQ]] 可双链互跳\n- [ ] 点击底栏按钮一键导出高清皮肤长图\n- [x] 勾选任务可直接双向同步回本地 `.md` 文件".into(),
                skin: SkinId::TibetSnow,
                paper_color: "celadon".into(),
                celadon_watermark: "smoke".into(),
                ink_variant: "glacier".into(),
                ink_watermark: "peaks".into(),
                workspace: "工作".into(),
                tags: vec!["待办".into(), "工作".into()],
                pinned: false,
                locked: false,
                is_unlocked: true,
                collapsed: false,
                click_through: false,
                edge_dock: "none".into(),
                opacity: 0.98,
                font_size: 16,
                bounds: NoteBounds {
                    x: 530.0,
                    y: 110.0,
                    w: 400.0,
                    h: 410.0,
                },
                archived: false,
                deleted: false,
                file_path: String::new(),
                created_at: now.clone(),
                updated_at: now.clone(),
            },
            Note {
                id: Uuid::new_v4().to_string(),
                title: "快捷键与效率速查".into(),
                content: "```text\nAlt+Shift+Space 全局快速捕获条（一行速记）\nAlt+Shift+N     新建桌面便签\nAlt+Shift+F     全局秒搜 / 管理中心\nAlt+Shift+A     轻量截图并贴图到桌面\nAlt+Shift+V     剪贴板历史 → 一键转便签\nAlt+Shift+Q     老板键（隐藏/恢复全部）\nAlt+Shift+T     解除所有便签鼠标穿透\n```\n\n- [ ] 可在设置中自定义印章刻字、阅读字号与全局快捷键".into(),
                skin: SkinId::MidnightDark,
                paper_color: "ivory".into(),
                celadon_watermark: "none".into(),
                ink_variant: "night".into(),
                ink_watermark: "none".into(),
                workspace: "默认".into(),
                tags: vec!["效率".into(), "快捷键".into()],
                pinned: false,
                locked: false,
                is_unlocked: true,
                collapsed: false,
                click_through: false,
                edge_dock: "none".into(),
                opacity: 0.96,
                font_size: 16,
                bounds: NoteBounds {
                    x: 925.0,
                    y: 130.0,
                    w: 400.0,
                    h: 390.0,
                },
                archived: false,
                deleted: false,
                file_path: String::new(),
                created_at: now.clone(),
                updated_at: now,
            },
        ];

        for note in starter_notes {
            self.write_and_index_note(note, true)?;
        }
        Ok(())
    }

    pub fn create_note(&mut self, skin: Option<SkinId>, title: Option<String>, content: Option<String>) -> Result<Note, String> {
        let cfg = self.load_config();
        let now = Utc::now().to_rfc3339();
        let existing_count = self.list_notes(false)?.len() as f64;
        let offset = (existing_count % 8.0) * 28.0;
        let ws = if cfg.active_workspace == "全部" || cfg.active_workspace.is_empty() {
            "默认".to_string()
        } else {
            cfg.active_workspace.clone()
        };
        let note = Note {
            id: Uuid::new_v4().to_string(),
            title: title.unwrap_or_else(|| "新建便签".into()),
            content: content.unwrap_or_default(),
            skin: skin.unwrap_or(cfg.default_skin),
            paper_color: cfg.default_paper_color,
            celadon_watermark: cfg.default_celadon_watermark,
            ink_variant: cfg.default_ink_variant,
            ink_watermark: cfg.default_ink_watermark,
            workspace: ws,
            tags: Vec::new(),
            pinned: false,
            locked: false,
            is_unlocked: true,
            collapsed: false,
            click_through: false,
            edge_dock: "none".into(),
            opacity: 0.98,
            font_size: cfg.default_font_size.clamp(12, 28),
            bounds: NoteBounds {
                x: 160.0 + offset,
                y: 110.0 + offset,
                w: 400.0,
                h: 440.0,
            },
            archived: false,
            deleted: false,
            file_path: String::new(),
            created_at: now.clone(),
            updated_at: now,
        };
        self.write_and_index_note(note, true)
    }

    pub fn list_notes(&self, include_deleted: bool) -> Result<Vec<Note>, String> {
        let sql = if include_deleted {
            "SELECT id, title, content, skin, paper_color, celadon_watermark, ink_variant, ink_watermark, workspace, tags_json, pinned, locked, collapsed, click_through, edge_dock, opacity, font_size, bounds_json, archived, deleted, file_path, created_at, updated_at FROM notes_meta ORDER BY pinned DESC, updated_at DESC"
        } else {
            "SELECT id, title, content, skin, paper_color, celadon_watermark, ink_variant, ink_watermark, workspace, tags_json, pinned, locked, collapsed, click_through, edge_dock, opacity, font_size, bounds_json, archived, deleted, file_path, created_at, updated_at FROM notes_meta WHERE deleted = 0 ORDER BY pinned DESC, updated_at DESC"
        };

        let mut stmt = self
            .conn
            .prepare(sql)
            .map_err(|e| format!("SQL prepare failed: {e}"))?;
        let rows = stmt
            .query_map([], |row| self.row_to_note(row))
            .map_err(|e| format!("SQL query failed: {e}"))?;

        let mut notes = Vec::new();
        for item in rows.flatten() {
            notes.push(self.present_note(item));
        }
        Ok(notes)
    }

    pub fn get_note(&self, id: &str) -> Result<Option<Note>, String> {
        let note = self
            .conn
            .query_row(
                "SELECT id, title, content, skin, paper_color, celadon_watermark, ink_variant, ink_watermark, workspace, tags_json, pinned, locked, collapsed, click_through, edge_dock, opacity, font_size, bounds_json, archived, deleted, file_path, created_at, updated_at FROM notes_meta WHERE id = ?1",
                params![id],
                |row| self.row_to_note(row),
            )
            .optional()
            .map_err(|e| format!("Failed to load note: {e}"))?;

        Ok(note.map(|n| self.present_note(n)))
    }

    pub fn update_note(&mut self, payload: NoteUpdatePayload) -> Result<Note, String> {
        let mut note = self
            .get_raw_note(&payload.id)?
            .ok_or_else(|| format!("Note not found: {}", payload.id))?;

        let content_changed = payload.content.is_some();
        if let Some(title) = payload.title {
            note.title = title;
        }
        if let Some(new_content) = payload.content {
            if note.locked {
                if let Some(pass) = self.unlocked_passwords.get(&note.id) {
                    note.content = encrypt_content(&new_content, pass)?;
                    self.unlocked_at.insert(note.id.clone(), Instant::now());
                } else {
                    return Err("便签已锁定，请先输入密码解锁后再编辑".into());
                }
            } else {
                note.content = new_content;
            }
        }
        if let Some(skin) = payload.skin {
            note.skin = skin;
        }
        if let Some(paper_color) = payload.paper_color {
            note.paper_color = paper_color;
        }
        if let Some(cw) = payload.celadon_watermark {
            note.celadon_watermark = cw;
        }
        if let Some(ink_variant) = payload.ink_variant {
            note.ink_variant = ink_variant;
        }
        if let Some(ink_watermark) = payload.ink_watermark {
            note.ink_watermark = ink_watermark;
        }
        if let Some(ws) = payload.workspace {
            note.workspace = ws;
        }
        if let Some(tags) = payload.tags {
            note.tags = tags;
        }
        if let Some(pinned) = payload.pinned {
            note.pinned = pinned;
        }
        if let Some(collapsed) = payload.collapsed {
            note.collapsed = collapsed;
        }
        if let Some(click_through) = payload.click_through {
            note.click_through = click_through;
        }
        if let Some(edge_dock) = payload.edge_dock {
            note.edge_dock = edge_dock;
        }
        if let Some(opacity) = payload.opacity {
            // NaN in SQLite REAL becomes NULL and breaks future row decoding (note disappears from lists).
            if opacity.is_finite() {
                note.opacity = opacity.clamp(0.25, 1.0);
            }
        }
        if let Some(font_size) = payload.font_size {
            note.font_size = font_size.clamp(12, 28);
        }
        if let Some(bounds) = payload.bounds {
            if bounds.x.is_finite() && bounds.y.is_finite() && bounds.w.is_finite() && bounds.h.is_finite() {
                note.bounds = bounds;
            }
        }
        if let Some(archived) = payload.archived {
            note.archived = archived;
        }
        note.updated_at = Utc::now().to_rfc3339();

        let saved = self.write_and_index_note(note, content_changed)?;
        let presented = self.present_note(saved);
        if presented.locked {
            let _ = self.clear_recovery_draft(&presented.id);
        } else if let Ok(Some(draft)) = self.read_raw_recovery_draft(&presented.id) {
            if draft.title == presented.title && draft.content == presented.content {
                let _ = self.clear_recovery_draft(&presented.id);
            }
        }
        Ok(presented)
    }

    /// Updates every active note's body font size in one click (persists to both .md and SQLite).
    pub fn apply_font_size_to_all_notes(&mut self, font_size: u16) -> Result<Vec<Note>, String> {
        let clamped = font_size.clamp(12, 28);
        let ids: Vec<String> = {
            let mut stmt = self
                .conn
                .prepare("SELECT id FROM notes_meta WHERE deleted = 0")
                .map_err(|e| format!("SQL prepare failed: {e}"))?;
            let rows = stmt
                .query_map([], |r| r.get::<_, String>(0))
                .map_err(|e| format!("SQL query failed: {e}"))?;
            rows.flatten().collect()
        };

        let mut updated_notes = Vec::new();
        for id in ids {
            if let Some(mut note) = self.get_raw_note(&id)? {
                if note.font_size != clamped {
                    note.font_size = clamped;
                    let saved = self.write_and_index_note(note, false)?;
                    updated_notes.push(self.present_note(saved));
                }
            }
        }
        Ok(updated_notes)
    }

    pub fn soft_delete_note(&mut self, id: &str) -> Result<(), String> {
        let mut note = self
            .get_raw_note(id)?
            .ok_or_else(|| format!("Note not found: {id}"))?;
        let old_path = PathBuf::from(&note.file_path);
        let filename = old_path
            .file_name()
            .and_then(|s| s.to_str())
            .map(|s| s.to_string())
            .unwrap_or_else(|| safe_note_filename(&note.title, &note.id));
        let trash_path = self.paths.trash_dir.join(filename);
        if old_path.exists() {
            fs::rename(&old_path, &trash_path).or_else(|_| {
                fs::copy(&old_path, &trash_path).and_then(|_| fs::remove_file(&old_path))
            }).map_err(|e| format!("Failed to move note to trash: {e}"))?;
        }
        note.deleted = true;
        note.file_path = trash_path.to_string_lossy().to_string();
        note.updated_at = Utc::now().to_rfc3339();
        let raw = serialize_note_markdown(&note)?;
        let hash = content_hash(&raw);
        self.upsert_note_in_db(&note, &hash)?;
        let _ = self
            .conn
            .execute("DELETE FROM todos_index WHERE note_id = ?1", params![id]);
        let _ = self.clear_recovery_draft(id);
        Ok(())
    }

    pub fn restore_note(&mut self, id: &str) -> Result<Note, String> {
        let mut note = self
            .get_raw_note(id)?
            .ok_or_else(|| format!("Note not found: {id}"))?;
        let old_path = PathBuf::from(&note.file_path);
        let filename = safe_note_filename(&note.title, &note.id);
        let active_path = self.paths.notes_dir.join(filename);
        if old_path.exists() {
            fs::rename(&old_path, &active_path).or_else(|_| {
                fs::copy(&old_path, &active_path).and_then(|_| fs::remove_file(&old_path))
            }).map_err(|e| format!("Failed to restore note: {e}"))?;
        }
        note.deleted = false;
        note.file_path = active_path.to_string_lossy().to_string();
        note.updated_at = Utc::now().to_rfc3339();
        let saved = self.write_and_index_note(note, false)?;
        Ok(self.present_note(saved))
    }

    pub fn permanent_delete_note(&mut self, id: &str) -> Result<(), String> {
        // Remove the disk file FIRST: if it is locked by another app and cannot be deleted, abort so
        // the .md file is not orphaned on disk and resurrected later by the filesystem watcher.
        if let Some(note) = self.get_raw_note(id)? {
            let path = PathBuf::from(&note.file_path);
            if path.exists() {
                fs::remove_file(&path)
                    .map_err(|e| format!("删除笔记文件失败（可能被其他程序占用）: {e}"))?;
            }
            self.known_hashes.remove(&note.file_path);
        }
        let tx = self
            .conn
            .transaction()
            .map_err(|e| format!("开启删除事务失败: {e}"))?;
        tx.execute("DELETE FROM notes_meta WHERE id = ?1", params![id])
            .map_err(|e| e.to_string())?;
        tx.execute("DELETE FROM notes_fts WHERE note_id = ?1", params![id])
            .map_err(|e| e.to_string())?;
        tx.execute("DELETE FROM todos_index WHERE note_id = ?1", params![id])
            .map_err(|e| e.to_string())?;
        tx.execute("DELETE FROM sealed_history WHERE note_id=?1",[id]).map_err(|e|e.to_string())?;
        tx.execute("DELETE FROM note_revisions WHERE note_id = ?1", params![id])
            .map_err(|e| e.to_string())?;
        tx.execute("DELETE FROM reminders WHERE note_id = ?1", params![id])
            .map_err(|e| e.to_string())?;
        tx.commit().map_err(|e| format!("提交删除事务失败: {e}"))?;
        self.unlocked_passwords.remove(id);
        self.unlocked_at.remove(id);
        let _ = self.clear_recovery_draft(id);
        Ok(())
    }

    pub fn empty_trash(&mut self) -> Result<usize, String> {
        let mut stmt = self
            .conn
            .prepare("SELECT id FROM notes_meta WHERE deleted = 1")
            .map_err(|e| e.to_string())?;
        let ids: Vec<String> = stmt
            .query_map([], |r| r.get(0))
            .map_err(|e| e.to_string())?
            .flatten()
            .collect();
        drop(stmt);
        let count = ids.len();
        for id in ids {
            self.permanent_delete_note(&id)?;
        }
        Ok(count)
    }

    /// Searches notes via SQLite FTS5 trigram index for 3+ char queries and LIKE fallback for 1-2 char CJK terms.
    pub fn search_notes(&self, query: &str) -> Result<Vec<Note>, String> {
        let q = query.trim();
        if q.is_empty() {
            return self.list_notes(false);
        }

        let char_count = q.chars().count();
        let ids: Vec<String> = if char_count >= 3 {
            let escaped = q.replace('"', "\"\"");
            let match_expr = format!("\"{escaped}\"");
            let mut stmt = self
                .conn
                .prepare("SELECT note_id FROM notes_fts WHERE notes_fts MATCH ?1")
                .map_err(|e| e.to_string())?;
            let collected: Vec<String> = stmt
                .query_map(params![match_expr], |r| r.get(0))
                .map_err(|e| e.to_string())?
                .flatten()
                .collect();
            collected
        } else {
            let pattern = format!("%{q}%");
            let mut stmt = self
                .conn
                .prepare(
                    "SELECT id FROM notes_meta WHERE deleted = 0 AND (title LIKE ?1 OR content LIKE ?1 OR tags_json LIKE ?1)",
                )
                .map_err(|e| e.to_string())?;
            let collected: Vec<String> = stmt
                .query_map(params![pattern], |r| r.get(0))
                .map_err(|e| e.to_string())?
                .flatten()
                .collect();
            collected
        };

        let mut results = Vec::new();
        for id in ids {
            if let Some(note) = self.get_note(&id)? {
                if !note.deleted {
                    results.push(note);
                }
            }
        }
        Ok(results)
    }

    pub fn list_todos(&self) -> Result<Vec<TodoItem>, String> {
        let mut stmt = self
            .conn
            .prepare(
                "SELECT note_id, note_title, line_number, text, checked, skin, updated_at FROM todos_index ORDER BY checked ASC, updated_at DESC, line_number ASC",
            )
            .map_err(|e| e.to_string())?;
        let rows = stmt
            .query_map([], |row| {
                let skin_str: String = row.get(5)?;
                Ok(TodoItem {
                    note_id: row.get(0)?,
                    note_title: row.get(1)?,
                    line_number: row.get::<_, i64>(2)? as usize,
                    text: row.get(3)?,
                    checked: row.get::<_, i64>(4)? != 0,
                    skin: SkinId::from_str_lossy(&skin_str),
                    updated_at: row.get(6)?,
                })
            })
            .map_err(|e| e.to_string())?;
        Ok(rows.flatten().collect())
    }

    pub fn toggle_todo(&mut self, note_id: &str, line_number: usize, checked: bool) -> Result<Note, String> {
        let note = self
            .get_note(note_id)?
            .ok_or_else(|| format!("Note not found: {note_id}"))?;
        if note.locked && !note.is_unlocked {
            return Err("该便签已上锁，请先解锁".into());
        }
        let updated_content = toggle_todo_line(&note.content, line_number, checked);
        self.update_note(NoteUpdatePayload {
            id: note_id.to_string(),
            title: None,
            content: Some(updated_content),
            skin: None,
            paper_color: None,
            celadon_watermark: None,
            ink_variant: None,
            ink_watermark: None,
            workspace: None,
            tags: None,
            pinned: None,
            collapsed: None,
            click_through: None,
            edge_dock: None,
            opacity: None,
            font_size: None,
            bounds: None,
            archived: None,
        })
    }

    fn read_history(&self, id: &str, pass: &str) -> Result<Vec<NoteRevision>, String> {
        let sealed: Option<String> = self.conn.query_row(
            "SELECT payload FROM sealed_history WHERE note_id=?1", [id], |r| r.get(0)
        ).optional().map_err(|e| e.to_string())?;
        match sealed {
            None => self.plain_history(id),
            Some(data) => serde_json::from_str(&decrypt_content(&data, pass)?).map_err(|e| e.to_string()),
        }
    }

    // Keep the whole history in one envelope so Argon2 runs once per archive.
    fn seal_history(&self, id: &str, pass: &str) -> Result<(), String> {
        let rows = self.plain_history(id)?;
        if rows.is_empty() { return Ok(()); }
        let payload = encrypt_content(&serde_json::to_string(&rows).map_err(|e| e.to_string())?, pass)?;
        self.conn.execute("INSERT INTO sealed_history(note_id,payload) VALUES(?1,?2)",
            params![id,payload]).map_err(|e|e.to_string())?;
        self.conn.execute("DELETE FROM note_revisions WHERE note_id=?1",[id]).map_err(|e|e.to_string())?;
        Ok(())
    }

    fn atomic_history<T>(&mut self, f: impl FnOnce(&mut Self)->Result<T,String>) -> Result<T,String> {
        self.conn.execute_batch("SAVEPOINT history_change").map_err(|e|e.to_string())?;
        let result = f(self).and_then(|v| self.conn.execute_batch("RELEASE history_change")
            .map(|_|v).map_err(|e|e.to_string()));
        if result.is_err() {
            let _ = self.conn.execute_batch("ROLLBACK TO history_change; RELEASE history_change");
        }
        result
    }

    pub fn list_revisions(&self, note_id: &str) -> Result<Vec<NoteRevision>, String> {
        let note = self.get_raw_note(note_id)?.ok_or("便签不存在")?;
        if note.locked {
            let password = self.unlocked_passwords.get(note_id).ok_or("请先解锁便签")?;
            return self.read_history(note_id, password);
        }
        self.plain_history(note_id)
    }

    fn plain_history(&self, note_id: &str) -> Result<Vec<NoteRevision>, String> {
        let mut stmt = self
            .conn
            .prepare(
                "SELECT id, note_id, title, content, created_at FROM note_revisions WHERE note_id = ?1 ORDER BY id DESC LIMIT 50",
            )
            .map_err(|e| e.to_string())?;
        let rows = stmt
            .query_map(params![note_id], |row| {
                Ok(NoteRevision {
                    id: row.get(0)?,
                    note_id: row.get(1)?,
                    title: row.get(2)?,
                    content: row.get(3)?,
                    created_at: row.get(4)?,
                })
            })
            .map_err(|e| e.to_string())?;
        rows.collect::<Result<Vec<_>,_>>().map_err(|e|e.to_string())
    }

    pub fn restore_revision(&mut self, note_id: &str, revision_id: i64) -> Result<Note, String> {
        let rev = self.list_revisions(note_id)?.into_iter()
            .find(|r| r.id == revision_id && r.note_id == note_id).ok_or("未找到指定的历史版本")?;
        let restored = self.update_note(NoteUpdatePayload {
            id: note_id.to_string(),
            title: Some(rev.title),
            content: Some(rev.content),
            skin: None,
            paper_color: None,
            celadon_watermark: None,
            ink_variant: None,
            ink_watermark: None,
            workspace: None,
            tags: None,
            pinned: None,
            collapsed: None,
            click_through: None,
            edge_dock: None,
            opacity: None,
            font_size: None,
            bounds: None,
            archived: None,
        })?;
        let _ = self.clear_recovery_draft(note_id);
        Ok(restored)
    }

    /// Locks a note using Argon2id + AES-256-GCM and immediately writes ciphertext to its `.md` file.
    pub fn lock_note(&mut self, note_id: &str, password: &str) -> Result<Note, String> {
        // Encrypted notes must never retain plaintext recovery drafts on disk.
        let _ = self.clear_recovery_draft(note_id);
        let mut note = self
            .get_raw_note(note_id)?
            .ok_or_else(|| format!("Note not found: {note_id}"))?;
        if !note.locked {
            note.content = encrypt_content(&note.content, password)?;
            note.locked = true;
            note.updated_at = Utc::now().to_rfc3339();
            self.atomic_history(|engine| {
                engine.seal_history(note_id, password)?;
                engine.write_and_index_note(note.clone(), false)
            })?;
        }
        self.unlocked_passwords.remove(note_id);
        self.unlocked_at.remove(note_id);
        let _ = self.clear_recovery_draft(note_id);
        Ok(self.present_note(note))
    }

    /// Re-locks an already-encrypted note that was unlocked in memory during the current session.
    pub fn relock_note(&mut self, note_id: &str) -> Result<Note, String> {
        self.unlocked_passwords.remove(note_id);
        self.unlocked_at.remove(note_id);
        self.get_note(note_id)?
            .ok_or_else(|| format!("Note not found: {note_id}"))
    }

    /// Unlocks an encrypted note in memory for the current session without stripping disk encryption.
    pub fn unlock_note(&mut self, note_id: &str, password: &str) -> Result<Note, String> {
        let note = self
            .get_raw_note(note_id)?
            .ok_or_else(|| format!("Note not found: {note_id}"))?;
        if !note.locked {
            return Ok(self.present_note(note));
        }
        let plaintext = decrypt_content(&note.content, password)?;
        self.atomic_history(|engine| engine.seal_history(note_id, password))?;
        self.unlocked_passwords
            .insert(note_id.to_string(), password.to_string());
        self.unlocked_at
            .insert(note_id.to_string(), Instant::now());
        let mut presented = note;
        presented.content = plaintext;
        presented.is_unlocked = true;
        Ok(presented)
    }

    /// Auto-relocks any encrypted note unlocked longer than `config.auto_lock_minutes`.
    pub fn relock_expired_notes(&mut self) -> Vec<Note> {
        if self.unlocked_at.is_empty() {
            return Vec::new();
        }
        let minutes = self.load_config().auto_lock_minutes;
        if minutes == 0 {
            return Vec::new();
        }
        let limit = std::time::Duration::from_secs(u64::from(minutes) * 60);
        let expired_ids: Vec<String> = self
            .unlocked_at
            .iter()
            .filter(|(_, ts)| ts.elapsed() >= limit)
            .map(|(id, _)| id.clone())
            .collect();

        let mut relocked = Vec::new();
        for id in expired_ids {
            if let Ok(note) = self.relock_note(&id) {
                relocked.push(note);
            }
        }
        relocked
    }

    /// Lightweight geometry update invoked on window Moved/Resized without rewriting revisions.
    pub fn save_window_geometry_light(
        &mut self,
        note_id: &str,
        bounds: NoteBounds,
        edge_dock: Option<&str>,
    ) -> Result<(), String> {
        let bounds_json = serde_json::to_string(&bounds).map_err(|e| e.to_string())?;
        if let Some(edge) = edge_dock {
            self.conn
                .execute(
                    "UPDATE notes_meta SET bounds_json = ?1, edge_dock = ?2 WHERE id = ?3",
                    params![&bounds_json, edge, note_id],
                )
                .map_err(|e| format!("保存窗口位置失败: {e}"))?;
        } else {
            self.conn
                .execute(
                    "UPDATE notes_meta SET bounds_json = ?1 WHERE id = ?2",
                    params![&bounds_json, note_id],
                )
                .map_err(|e| format!("保存窗口位置失败: {e}"))?;
        }
        Ok(())
    }

    /// Quick Capture: appends a timestamped line to today's daily note (creating it if absent)
    /// or creates a brand-new note when `as_new_note` is true. Supports inline `#tag` extraction.
    pub fn quick_capture_submit(&mut self, raw_text: &str, as_new_note: bool) -> Result<Note, String> {
        let trimmed = raw_text.trim();
        if trimmed.is_empty() {
            return Err("请输入要记录的内容".into());
        }
        let mut extracted_tags = Vec::new();
        let mut body_parts = Vec::new();
        for token in trimmed.split_whitespace() {
            if let Some(tag) = token.strip_prefix('#') {
                let clean = tag.trim();
                if !clean.is_empty() {
                    extracted_tags.push(clean.to_string());
                    continue;
                }
            }
            body_parts.push(token);
        }
        let clean_body = if body_parts.is_empty() {
            trimmed.to_string()
        } else {
            body_parts.join(" ")
        };

        if as_new_note {
            let title: String = clean_body.chars().take(24).collect();
            let mut note = self.create_note(None, Some(title), Some(clean_body))?;
            if !extracted_tags.is_empty() {
                note = self.update_note(NoteUpdatePayload {
                    id: note.id,
                    title: None,
                    content: None,
                    skin: None,
                    paper_color: None,
                    celadon_watermark: None,
                    ink_variant: None,
                    ink_watermark: None,
                    workspace: None,
                    tags: Some(extracted_tags),
                    pinned: None,
                    collapsed: None,
                    click_through: None,
                    edge_dock: None,
                    opacity: None,
                    font_size: None,
                    bounds: None,
                    archived: None,
                })?;
            }
            return Ok(note);
        }

        let today = chrono::Local::now().format("%Y-%m-%d").to_string();
        let daily_title = format!("每日速记 · {today}");
        let time_prefix = chrono::Local::now().format("%H:%M").to_string();
        let entry_line = if clean_body.starts_with("- [") {
            clean_body
        } else {
            format!("- [{time_prefix}] {clean_body}")
        };

        let existing = self
            .list_notes(false)?
            .into_iter()
            .find(|n| n.title == daily_title);

        if let Some(note) = existing {
            let mut merged_tags = note.tags.clone();
            for t in extracted_tags {
                if !merged_tags.contains(&t) {
                    merged_tags.push(t);
                }
            }
            let next_content = if note.content.trim().is_empty() {
                entry_line
            } else {
                format!("{}\n{}", note.content.trim_end(), entry_line)
            };
            self.update_note(NoteUpdatePayload {
                id: note.id,
                title: None,
                content: Some(next_content),
                skin: None,
                paper_color: None,
                celadon_watermark: None,
                ink_variant: None,
                ink_watermark: None,
                workspace: None,
                tags: Some(merged_tags),
                pinned: None,
                collapsed: None,
                click_through: None,
                edge_dock: None,
                opacity: None,
                font_size: None,
                bounds: None,
                archived: None,
            })
        } else {
            let mut note = self.create_note(None, Some(daily_title), Some(entry_line))?;
            let mut tags = vec!["速记".to_string()];
            for t in extracted_tags {
                if !tags.contains(&t) {
                    tags.push(t);
                }
            }
            note = self.update_note(NoteUpdatePayload {
                id: note.id,
                title: None,
                content: None,
                skin: None,
                paper_color: None,
                celadon_watermark: None,
                ink_variant: None,
                ink_watermark: None,
                workspace: None,
                tags: Some(tags),
                pinned: None,
                collapsed: None,
                click_through: None,
                edge_dock: None,
                opacity: None,
                font_size: None,
                bounds: None,
                archived: None,
            })?;
            Ok(note)
        }
    }

    /// Resolves a `[[Title]]` wikilink: returns existing note matching title or creates a new one.
    pub fn find_or_create_by_title(&mut self, title: &str) -> Result<Note, String> {
        let target = title.trim();
        if let Some(found) = self
            .list_notes(false)?
            .into_iter()
            .find(|n| n.title.eq_ignore_ascii_case(target) || n.title.trim() == target)
        {
            return Ok(found);
        }
        self.create_note(None, Some(target.to_string()), Some(String::new()))
    }

    /// Saves a rendered PNG note card into `./data/exports/`.
    pub fn save_exported_png(&self, title: &str, png_bytes: &[u8]) -> Result<String, String> {
        let ts = chrono::Local::now().format("%Y%m%d-%H%M%S").to_string();
        let cleaned: String = title
            .trim()
            .chars()
            .map(|c| match c {
                '<' | '>' | ':' | '"' | '/' | '\\' | '|' | '?' | '*' => '_',
                c if c.is_control() => '_',
                _ => c,
            })
            .take(32)
            .collect();
        let base = if cleaned.is_empty() { "bq-note" } else { cleaned.trim() };
        let path = self.paths.exports_dir.join(format!("{base}-{ts}.png"));
        fs::write(&path, png_bytes).map_err(|e| format!("保存导出长图失败: {e}"))?;
        Ok(path.to_string_lossy().to_string())
    }

    /// Permanently removes encryption from a note after verifying its password.
    pub fn remove_note_lock(&mut self, note_id: &str, password: &str) -> Result<Note, String> {
        let mut note = self
            .get_raw_note(note_id)?
            .ok_or_else(|| format!("Note not found: {note_id}"))?;
        if note.locked {
            let plaintext = decrypt_content(&note.content, password)?;
            note.content = plaintext;
            note.locked = false;
            note.updated_at = Utc::now().to_rfc3339();
            let rows = self.read_history(note_id, password)?;
            let saved = self.atomic_history(|engine| {
                for row in rows {
                    let hash = content_hash(&format!("{}\n{}", row.title, row.content));
                    engine.conn.execute("INSERT OR IGNORE INTO note_revisions(id,note_id,title,content,content_hash,created_at) VALUES(?1,?2,?3,?4,?5,?6)",
                        params![row.id,note_id,row.title,row.content,hash,row.created_at]).map_err(|e|e.to_string())?;
                }
                engine.conn.execute("DELETE FROM sealed_history WHERE note_id=?1",[note_id]).map_err(|e|e.to_string())?;
                engine.write_and_index_note(note, false)
            })?;
            self.unlocked_passwords.remove(note_id);
            self.unlocked_at.remove(note_id);
            return Ok(self.present_note(saved));
        }
        Ok(self.present_note(note))
    }

    /// Deduplicates and stores binary image bytes inside `./data/assets/`.
    pub fn save_asset_bytes(&self, bytes: &[u8], ext: &str) -> Result<String, String> {
        let mut hasher = Sha256::new();
        hasher.update(bytes);
        let hash = hex::encode(hasher.finalize());
        let short = &hash[..20];
        let clean_ext = ext.trim_start_matches('.').to_lowercase();
        let ext_final = if !clean_ext.is_empty()
            && clean_ext.len() <= 8
            && clean_ext.bytes().all(|b| b.is_ascii_alphanumeric())
        {
            clean_ext.as_str()
        } else {
            "png"
        };
        let filename = format!("{short}.{ext_final}");
        let full_path = self.paths.assets_dir.join(&filename);
        if fs::read(&full_path).as_deref().ok() != Some(bytes) {
            Self::atomic_write_bytes(&full_path, bytes)?;
        }
        Ok(format!("../assets/{filename}"))
    }

    pub fn resolve_asset_abs_path(&self, rel_or_name: &str) -> Result<PathBuf, String> {
        let trimmed = rel_or_name
            .trim()
            .trim_start_matches("../assets/")
            .trim_start_matches("assets/");
        if trimmed.is_empty()
            || trimmed == ".."
            || trimmed == "."
            || trimmed.contains('/')
            || trimmed.contains('\\')
            || trimmed.contains(':')
            || trimmed.chars().any(char::is_control)
        {
            return Err("非法的附件文件路径".into());
        }
        Ok(self.paths.assets_dir.join(trimmed))
    }

    pub fn create_backup_zip(&self) -> Result<BackupInfo, String> {
        self.write_backup(false)
    }

    fn write_backup(&self, safety: bool) -> Result<BackupInfo, String> {
        let now = chrono::Local::now();
        let ts = now.format("%Y%m%d-%H%M%S");
        let prefix = if safety { "bq-before-import" } else { "bq-backup" };
        let filename = format!("{prefix}-{ts}-{}.zip", Uuid::new_v4().simple());
        let zip_path = self.paths.backups_dir.join(&filename);
        let mut tmp = tempfile::NamedTempFile::new_in(&self.paths.backups_dir)
            .map_err(|e| format!("无法创建临时备份: {e}"))?;
        let mut build = || -> std::io::Result<()> {
            let mut zip = zip::ZipWriter::new(tmp.as_file_mut());
            let options = zip::write::SimpleFileOptions::default()
                .compression_method(zip::CompressionMethod::Deflated);
            for (dir, prefix) in [(&self.paths.notes_dir, "notes"), (&self.paths.assets_dir, "assets")] {
                for entry in fs::read_dir(dir)? {
                    let entry = entry?;
                    let ty = entry.file_type()?;
                    if ty.is_dir() { continue; }
                    let path = entry.path();
                    let name = path.file_name().and_then(|n| n.to_str())
                        .ok_or_else(|| std::io::Error::other("文件名无法编码"))?;
                    if name.ends_with(".tmp") && name.starts_with('.') { continue; }
                    if !ty.is_file() { return Err(std::io::Error::other("备份目录含链接或特殊文件")); }
                    let mut input = fs::File::open(&path)?;
                    zip.start_file(format!("{prefix}/{name}"), options)?;
                    std::io::copy(&mut input, &mut zip)?;
                }
            }
            if self.paths.config_path.try_exists()? {
                zip.start_file("config.json", options)?;
                std::io::copy(&mut fs::File::open(&self.paths.config_path)?, &mut zip)?;
            }
            let market = serde_json::json!({
                "saved_at": now.to_rfc3339(),
                "reminders": self.list_reminders().map_err(std::io::Error::other)?,
                "memos": self.stock_memos(None, None).map_err(std::io::Error::other)?,
                "watchlist": self.list_watchlist().map_err(std::io::Error::other)?,
                "alerts": self.list_price_alerts().map_err(std::io::Error::other)?,
            });
            zip.start_file("market_watch.json", options)?;
            serde_json::to_writer_pretty(&mut zip, &market)?;
            zip.finish()?.sync_all()?;
            let mut archive = zip::ZipArchive::new(tmp.reopen()?)?;
            for i in 0..archive.len() {
                let mut item = archive.by_index(i)?;
                let size = item.size();
                if std::io::copy(&mut item, &mut std::io::sink())? != size {
                    return Err(std::io::Error::other("备份文件长度异常"));
                }
            }
            Ok(())
        };
        build().map_err(|e| format!("备份写入或校验失败，已保留原备份: {e}"))?;
        tmp.persist_noclobber(&zip_path).map_err(|e| format!("发布备份失败: {e}"))?;

        // Retain the 10 most recent backups to keep portable folder lean.
        let mut backups = self.list_backups();
        backups.retain(|b| Self::managed_backup(&b.filename) && b.filename != filename);
        if !safety && backups.len() > 9 {
            for old in backups.drain(9..) {
                let _ = fs::remove_file(&old.path);
            }
        }

        let meta = fs::metadata(&zip_path).map_err(|e| e.to_string())?;
        Ok(BackupInfo {
            filename,
            path: zip_path.to_string_lossy().to_string(),
            size_bytes: meta.len(),
            created_at: Utc::now().to_rfc3339(),
        })
    }

    fn managed_backup(name: &str) -> bool {
        let Some(stem) = name.strip_prefix("bq-backup-").and_then(|s| s.strip_suffix(".zip")) else { return false };
        let fields: Vec<_> = stem.split('-').collect();
        matches!(fields.len(), 2 | 3) && fields[0].len() == 8 && fields[1].len() == 6
            && fields[..2].iter().all(|p| p.bytes().all(|b| b.is_ascii_digit()))
            && (fields.len() == 2 || (fields[2].len() == 32 && Uuid::parse_str(fields[2]).is_ok()))
    }

    pub fn list_backups(&self) -> Vec<BackupInfo> {
        let mut list = Vec::new();
        let Ok(entries) = fs::read_dir(&self.paths.backups_dir) else {
            return list;
        };
        for entry in entries.flatten() {
            let p = entry.path();
            if p.extension().and_then(|e| e.to_str()) != Some("zip") {
                continue;
            }
            if let Ok(meta) = fs::metadata(&p) {
                let modified: DateTime<Utc> = meta
                    .modified()
                    .map(DateTime::<Utc>::from)
                    .unwrap_or_else(|_| Utc::now());
                list.push(BackupInfo {
                    filename: p
                        .file_name()
                        .and_then(|s| s.to_str())
                        .unwrap_or_default()
                        .to_string(),
                    path: p.to_string_lossy().to_string(),
                    size_bytes: meta.len(),
                    created_at: modified.to_rfc3339(),
                });
            }
        }
        list.sort_by(|a, b| b.created_at.cmp(&a.created_at));
        list
    }

    // ---- Reminders ----
    pub fn list_reminders(&self) -> Result<Vec<Reminder>, String> {
        let mut stmt = self
            .conn
            .prepare(
                "SELECT id, note_id, note_title, fire_at, repeat_rule, enabled, last_fired_at FROM reminders ORDER BY fire_at ASC",
            )
            .map_err(|e| e.to_string())?;
        let rows = stmt
            .query_map([], |r| {
                Ok(Reminder {
                    id: r.get(0)?,
                    note_id: r.get(1)?,
                    note_title: r.get(2)?,
                    fire_at: r.get(3)?,
                    repeat_rule: r.get(4)?,
                    enabled: r.get::<_, i64>(5)? != 0,
                    last_fired_at: r.get(6)?,
                })
            })
            .map_err(|e| e.to_string())?;
        Ok(rows.flatten().collect())
    }

    pub fn upsert_reminder(&mut self, mut reminder: Reminder) -> Result<Reminder, String> {
        if reminder.id.is_empty() {
            reminder.id = Uuid::new_v4().to_string();
        }
        self.conn
            .execute(
                "INSERT INTO reminders (id, note_id, note_title, fire_at, repeat_rule, enabled, last_fired_at)
                 VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)
                 ON CONFLICT(id) DO UPDATE SET
                   note_title = excluded.note_title,
                   fire_at = excluded.fire_at,
                   repeat_rule = excluded.repeat_rule,
                   enabled = excluded.enabled,
                   last_fired_at = excluded.last_fired_at",
                params![
                    &reminder.id,
                    &reminder.note_id,
                    &reminder.note_title,
                    &reminder.fire_at,
                    &reminder.repeat_rule,
                    if reminder.enabled { 1 } else { 0 },
                    &reminder.last_fired_at,
                ],
            )
            .map_err(|e| e.to_string())?;
        Ok(reminder)
    }

    pub fn delete_reminder(&mut self, id: &str) -> Result<(), String> {
        self.conn
            .execute("DELETE FROM reminders WHERE id = ?1", params![id])
            .map_err(|e| e.to_string())?;
        Ok(())
    }

    pub fn pop_due_reminders(&mut self) -> Result<Vec<Reminder>, String> {
        let now = Utc::now();
        let all = self.list_reminders()?;
        let mut fired = Vec::new();

        for mut rem in all {
            if !rem.enabled {
                continue;
            }
            let Ok(fire_dt) = DateTime::parse_from_rfc3339(&rem.fire_at) else {
                continue;
            };
            if fire_dt.with_timezone(&Utc) <= now {
                fired.push(rem.clone());
                rem.last_fired_at = Some(now.to_rfc3339());
                match rem.repeat_rule.as_str() {
                    "daily" => {
                        let mut next = fire_dt;
                        let mut guard = 0u32;
                        while next.with_timezone(&Utc) <= now && guard < 100_000 {
                            next += Duration::days(1);
                            guard += 1;
                        }
                        rem.fire_at = next.to_rfc3339();
                    }
                    "weekdays" => {
                        let mut next = fire_dt;
                        let mut guard = 0u32;
                        loop {
                            next += Duration::days(1);
                            guard += 1;
                            if (next.with_timezone(&Utc) > now
                                && !matches!(next.weekday(), chrono::Weekday::Sat | chrono::Weekday::Sun))
                                || guard >= 200_000
                            {
                                break;
                            }
                        }
                        rem.fire_at = next.to_rfc3339();
                    }
                    "weekly" => {
                        let mut next = fire_dt;
                        let mut guard = 0u32;
                        while next.with_timezone(&Utc) <= now && guard < 100_000 {
                            next += Duration::days(7);
                            guard += 1;
                        }
                        rem.fire_at = next.to_rfc3339();
                    }
                    _ => {
                        rem.enabled = false;
                    }
                }
                self.upsert_reminder(rem)?;
            }
        }
        Ok(fired)
    }

    // ---- Clipboard History ----
    pub fn list_clipboard(&self) -> Result<Vec<ClipboardItem>, String> {
        let mut stmt = self
            .conn
            .prepare(
                "SELECT id, kind, content, preview, asset_path, pinned, created_at FROM clipboard_history ORDER BY pinned DESC, created_at DESC LIMIT 120",
            )
            .map_err(|e| e.to_string())?;
        let rows = stmt
            .query_map([], |r| {
                Ok(ClipboardItem {
                    id: r.get(0)?,
                    kind: r.get(1)?,
                    content: r.get(2)?,
                    preview: r.get(3)?,
                    asset_path: r.get(4)?,
                    pinned: r.get::<_, i64>(5)? != 0,
                    created_at: r.get(6)?,
                })
            })
            .map_err(|e| e.to_string())?;
        Ok(rows.flatten().collect())
    }

    pub fn add_clipboard_text(&mut self, text: &str, max_items: usize) -> Result<Option<ClipboardItem>, String> {
        let trimmed = text.trim();
        if trimmed.is_empty() {
            return Ok(None);
        }
        let hash = content_hash(&format!("text:{text}"));
        let now = Utc::now().to_rfc3339();
        let preview: String = trimmed.chars().take(180).collect();
        let id = Uuid::new_v4().to_string();

        self.conn
            .execute(
                "INSERT INTO clipboard_history (id, kind, content, preview, asset_path, content_hash, pinned, created_at)
                 VALUES (?1, 'text', ?2, ?3, NULL, ?4, 0, ?5)
                 ON CONFLICT(content_hash) DO UPDATE SET created_at = excluded.created_at",
                params![&id, text, &preview, &hash, &now],
            )
            .map_err(|e| e.to_string())?;

        self.prune_clipboard(max_items);
        // Read back the actual stored row: ON CONFLICT(content_hash) keeps the EXISTING row's id/pinned,
        // returning the freshly generated UUID would hand the frontend an id that cannot be deleted.
        self.conn
            .query_row(
                "SELECT id, kind, content, preview, asset_path, pinned, created_at FROM clipboard_history WHERE content_hash = ?1",
                params![&hash],
                |r| {
                    Ok(ClipboardItem {
                        id: r.get(0)?,
                        kind: r.get(1)?,
                        content: r.get(2)?,
                        preview: r.get(3)?,
                        asset_path: r.get(4)?,
                        pinned: r.get::<_, i64>(5)? != 0,
                        created_at: r.get(6)?,
                    })
                },
            )
            .map(Some)
            .map_err(|e| format!("读取剪贴板记录失败: {e}"))
    }

    pub fn add_clipboard_image(&mut self, png_bytes: &[u8], max_items: usize) -> Result<Option<ClipboardItem>, String> {
        let rel = self.save_asset_bytes(png_bytes, "png")?;
        let hash = content_hash(&format!("img:{rel}"));
        let now = Utc::now().to_rfc3339();
        let id = Uuid::new_v4().to_string();
        let md_img = format!("![]({rel})");

        self.conn
            .execute(
                "INSERT INTO clipboard_history (id, kind, content, preview, asset_path, content_hash, pinned, created_at)
                 VALUES (?1, 'image', ?2, '[图片剪贴板]', ?3, ?4, 0, ?5)
                 ON CONFLICT(content_hash) DO UPDATE SET created_at = excluded.created_at",
                params![&id, &md_img, &rel, &hash, &now],
            )
            .map_err(|e| e.to_string())?;

        self.prune_clipboard(max_items);
        self.conn
            .query_row(
                "SELECT id, kind, content, preview, asset_path, pinned, created_at FROM clipboard_history WHERE content_hash = ?1",
                params![&hash],
                |r| {
                    Ok(ClipboardItem {
                        id: r.get(0)?,
                        kind: r.get(1)?,
                        content: r.get(2)?,
                        preview: r.get(3)?,
                        asset_path: r.get(4)?,
                        pinned: r.get::<_, i64>(5)? != 0,
                        created_at: r.get(6)?,
                    })
                },
            )
            .map(Some)
            .map_err(|e| format!("读取剪贴板记录失败: {e}"))
    }

    pub fn delete_clipboard_item(&mut self, id: &str) -> Result<(), String> {
        self.conn
            .execute("DELETE FROM clipboard_history WHERE id = ?1", params![id])
            .map_err(|e| e.to_string())?;
        Ok(())
    }

    pub fn clear_clipboard(&mut self) -> Result<(), String> {
        self.conn
            .execute("DELETE FROM clipboard_history WHERE pinned = 0", [])
            .map_err(|e| e.to_string())?;
        Ok(())
    }

    fn prune_clipboard(&self, max_items: usize) {
        let limit = max_items.max(20) as i64;
        let _ = self.conn.execute(
            "DELETE FROM clipboard_history WHERE pinned = 0 AND id NOT IN (SELECT id FROM clipboard_history ORDER BY pinned DESC, created_at DESC LIMIT ?1)",
            params![limit],
        );
    }

    // ---- Internal Helpers ----
    fn get_raw_note(&self, id: &str) -> Result<Option<Note>, String> {
        self.conn
            .query_row(
                "SELECT id, title, content, skin, paper_color, celadon_watermark, ink_variant, ink_watermark, workspace, tags_json, pinned, locked, collapsed, click_through, edge_dock, opacity, font_size, bounds_json, archived, deleted, file_path, created_at, updated_at FROM notes_meta WHERE id = ?1",
                params![id],
                |row| self.row_to_note(row),
            )
            .optional()
            .map_err(|e| e.to_string())
    }

    fn row_to_note(&self, row: &rusqlite::Row<'_>) -> rusqlite::Result<Note> {
        let skin_str: String = row.get(3)?;
        let tags_json: String = row.get(9)?;
        let font_size: i64 = row.get(16).unwrap_or(16);
        let bounds_json: String = row.get(17)?;
        let locked = row.get::<_, i64>(11)? != 0;
        Ok(Note {
            id: row.get(0)?,
            title: row.get(1)?,
            content: row.get(2)?,
            skin: SkinId::from_str_lossy(&skin_str),
            paper_color: row.get(4)?,
            celadon_watermark: row.get::<_, String>(5).unwrap_or_else(|_| "smoke".into()),
            ink_variant: row.get(6)?,
            ink_watermark: row.get(7)?,
            workspace: row.get::<_, String>(8).unwrap_or_else(|_| "默认".into()),
            tags: serde_json::from_str(&tags_json).unwrap_or_default(),
            pinned: row.get::<_, i64>(10)? != 0,
            locked,
            is_unlocked: !locked,
            collapsed: row.get::<_, i64>(12)? != 0,
            click_through: row.get::<_, i64>(13)? != 0,
            edge_dock: row.get(14)?,
            opacity: row.get(15)?,
            font_size: (font_size.clamp(12, 28)) as u16,
            bounds: serde_json::from_str(&bounds_json).unwrap_or_default(),
            archived: row.get::<_, i64>(18)? != 0,
            deleted: row.get::<_, i64>(19)? != 0,
            file_path: row.get(20)?,
            created_at: row.get(21)?,
            updated_at: row.get(22)?,
        })
    }

    /// Decrypts content in-memory if the note is unlocked in the current session,
    /// otherwise hides ciphertext from UI display.
    fn present_note(&self, mut note: Note) -> Note {
        if note.locked {
            if let Some(pass) = self.unlocked_passwords.get(&note.id) {
                if let Ok(plain) = decrypt_content(&note.content, pass) {
                    note.content = plain;
                    note.is_unlocked = true;
                    return note;
                }
            }
            note.is_unlocked = false;
            if is_encrypted_block(&note.content) {
                note.content = String::new();
            }
        } else {
            note.is_unlocked = true;
        }
        note
    }

    fn write_and_index_note(&mut self, mut note: Note, record_revision: bool) -> Result<Note, String> {
        let dir = if note.deleted {
            &self.paths.trash_dir
        } else {
            &self.paths.notes_dir
        };
        let desired_path = dir.join(safe_note_filename(&note.title, &note.id));
        let old_path = if note.file_path.is_empty() {
            None
        } else {
            Some(PathBuf::from(&note.file_path))
        };

        // Rename existing file BEFORE replacing contents so a failed write never leaves us with
        // neither the old file nor the new file on disk (data-loss prevention on title change).
        if let Some(ref prev) = old_path {
            if prev != &desired_path && prev.exists() {
                if fs::rename(prev, &desired_path).is_err() {
                    fs::copy(prev, &desired_path)
                        .and_then(|_| fs::remove_file(prev))
                        .map_err(|e| format!("重命名笔记文件失败: {e}"))?;
                }
                self.known_hashes.remove(&prev.to_string_lossy().to_string());
            }
        }
        note.file_path = desired_path.to_string_lossy().to_string();

        let markdown_raw = serialize_note_markdown(&note)?;
        let hash = content_hash(&markdown_raw);

        Self::atomic_write_text(&desired_path, &markdown_raw)?;

        self.known_hashes.insert(note.file_path.clone(), hash.clone());
        self.upsert_note_in_db(&note, &hash)?;

        if record_revision && !note.locked {
            self.maybe_record_revision(&note)?;
        }
        Ok(note)
    }

    /// Writes `content` atomically via a unique sibling `.tmp` file so readers and the file watcher
    /// never observe partially written files. Also ignores `.tmp` files in the watcher.
    fn atomic_write_text(path: &Path, content: &str) -> Result<(), String> {
        Self::atomic_write_bytes(path, content.as_bytes())
    }

    fn atomic_write_bytes(path: &Path, bytes: &[u8]) -> Result<(), String> {
        let dir = path.parent().ok_or("缺少目标目录")?;
        let mut tmp = tempfile::Builder::new().prefix(".bq-").suffix(".tmp").tempfile_in(dir)
            .map_err(|e| format!("创建临时文件失败: {e}"))?;
        tmp.write_all(bytes).and_then(|_| tmp.as_file().sync_all())
            .map_err(|e| format!("写入临时文件失败: {e}"))?;
        // Never truncate the destination when another application holds it open.
        for delay in [40, 100, 200, 0] {
            match tmp.persist(path) {
                Ok(_) => return Ok(()),
                Err(e) if delay > 0 && cfg!(windows) && matches!(e.error.raw_os_error(), Some(32 | 33)) => {
                    tmp = e.file;
                    std::thread::sleep(std::time::Duration::from_millis(delay));
                }
                Err(e) => return Err(format!("替换文件失败 ({}): {e}", path.display())),
            }
        }
        Err("文件仍被占用".into())
    }

    fn upsert_note_in_db(&mut self, note: &Note, hash: &str) -> Result<(), String> {
        let tags_json = serde_json::to_string(&note.tags).unwrap_or_else(|_| "[]".into());
        let bounds_json = serde_json::to_string(&note.bounds).unwrap_or_else(|_| "{}".into());
        let safe_opacity = if note.opacity.is_finite() {
            note.opacity.clamp(0.25, 1.0)
        } else {
            0.98
        };

        // All-or-nothing transaction: if FTS or todo indexing fails, roll back notes_meta too so the
        // search index never loses a note while the main row exists.
        let tx = self
            .conn
            .savepoint()
            .map_err(|e| format!("开启写入事务失败: {e}"))?;

        tx.execute(
                "INSERT INTO notes_meta (
                    id, title, content, skin, paper_color, celadon_watermark, ink_variant, ink_watermark,
                    workspace, tags_json, pinned, locked, collapsed, click_through, edge_dock,
                    opacity, font_size, bounds_json, archived, deleted, file_path, content_hash,
                    created_at, updated_at
                 ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14, ?15, ?16, ?17, ?18, ?19, ?20, ?21, ?22, ?23, ?24)
                 ON CONFLICT(id) DO UPDATE SET
                    title = excluded.title,
                    content = excluded.content,
                    skin = excluded.skin,
                    paper_color = excluded.paper_color,
                    celadon_watermark = excluded.celadon_watermark,
                    ink_variant = excluded.ink_variant,
                    ink_watermark = excluded.ink_watermark,
                    workspace = excluded.workspace,
                    tags_json = excluded.tags_json,
                    pinned = excluded.pinned,
                    locked = excluded.locked,
                    collapsed = excluded.collapsed,
                    click_through = excluded.click_through,
                    edge_dock = excluded.edge_dock,
                    opacity = excluded.opacity,
                    font_size = excluded.font_size,
                    bounds_json = excluded.bounds_json,
                    archived = excluded.archived,
                    deleted = excluded.deleted,
                    file_path = excluded.file_path,
                    content_hash = excluded.content_hash,
                    updated_at = excluded.updated_at",
                params![
                    &note.id,
                    &note.title,
                    &note.content,
                    note.skin.as_str(),
                    &note.paper_color,
                    &note.celadon_watermark,
                    &note.ink_variant,
                    &note.ink_watermark,
                    &note.workspace,
                    &tags_json,
                    if note.pinned { 1 } else { 0 },
                    if note.locked { 1 } else { 0 },
                    if note.collapsed { 1 } else { 0 },
                    if note.click_through { 1 } else { 0 },
                    &note.edge_dock,
                    safe_opacity,
                    note.font_size.clamp(12, 28) as i64,
                    &bounds_json,
                    if note.archived { 1 } else { 0 },
                    if note.deleted { 1 } else { 0 },
                    &note.file_path,
                    hash,
                    &note.created_at,
                    &note.updated_at,
                ],
            )
            .map_err(|e| format!("Failed to upsert note_meta: {e}"))?;

        // Update FTS5 index (omit plaintext body if locked)
        tx.execute("DELETE FROM notes_fts WHERE note_id = ?1", params![&note.id])
            .map_err(|e| format!("清理全文索引失败: {e}"))?;
        if !note.deleted {
            let fts_body = if note.locked { "" } else { note.content.as_str() };
            let tags_joined = note.tags.join(" ");
            tx.execute(
                "INSERT INTO notes_fts (note_id, title, tags, content) VALUES (?1, ?2, ?3, ?4)",
                params![&note.id, &note.title, &tags_joined, fts_body],
            )
            .map_err(|e| format!("写入全文索引失败: {e}"))?;
        }

        // Rebuild todos_index for this note
        tx.execute("DELETE FROM todos_index WHERE note_id = ?1", params![&note.id])
            .map_err(|e| format!("清理待办索引失败: {e}"))?;
        if !note.deleted && !note.locked {
            let mut present = note.clone();
            present.is_unlocked = true;
            for todo in extract_todos(&present) {
                tx.execute(
                    "INSERT INTO todos_index (note_id, note_title, line_number, text, checked, skin, updated_at)
                     VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)",
                    params![
                        &todo.note_id,
                        &todo.note_title,
                        todo.line_number as i64,
                        &todo.text,
                        if todo.checked { 1 } else { 0 },
                        todo.skin.as_str(),
                        &todo.updated_at,
                    ],
                )
                .map_err(|e| format!("写入待办索引失败: {e}"))?;
            }
        }

        tx.commit()
            .map_err(|e| format!("提交写入事务失败: {e}"))?;
        Ok(())
    }

    fn maybe_record_revision(&self, note: &Note) -> Result<(), String> {
        let body_hash = content_hash(&format!("{}\n{}", note.title, note.content));
        let last_hash: Option<String> = self
            .conn
            .query_row(
                "SELECT content_hash FROM note_revisions WHERE note_id = ?1 ORDER BY id DESC LIMIT 1",
                params![&note.id],
                |r| r.get(0),
            )
            .optional()
            .unwrap_or(None);

        if last_hash.as_deref() == Some(body_hash.as_str()) {
            return Ok(());
        }

        self.conn
            .execute(
                "INSERT INTO note_revisions (note_id, title, content, content_hash, created_at) VALUES (?1, ?2, ?3, ?4, ?5)",
                params![&note.id, &note.title, &note.content, &body_hash, Utc::now().to_rfc3339()],
            )
            .map_err(|e| e.to_string())?;

        // Keep latest 50 snapshots per note
        let _ = self.conn.execute(
            "DELETE FROM note_revisions WHERE note_id = ?1 AND id NOT IN (SELECT id FROM note_revisions WHERE note_id = ?1 ORDER BY id DESC LIMIT 50)",
            params![&note.id],
        );
        Ok(())
    }

    // ---- 自命不凡 (A-Share Market Watch & Price Alerts) ----

    pub fn list_watchlist(&self) -> Result<Vec<WatchStock>, String> {
        let mut stmt = self
            .conn
            .prepare(
                "SELECT symbol, name, pinned, hidden, sort_order, created_at
                 FROM watchlist_items
                 ORDER BY pinned DESC, sort_order ASC, created_at ASC",
            )
            .map_err(|e| e.to_string())?;
        let rows = stmt
            .query_map([], |row| {
                Ok(WatchStock {
                    symbol: row.get(0)?,
                    name: row.get(1)?,
                    pinned: row.get::<_, i64>(2)? != 0,
                    hidden: row.get::<_, i64>(3)? != 0,
                    sort_order: row.get(4)?,
                    created_at: row.get(5)?,
                })
            })
            .map_err(|e| e.to_string())?;
        let mut out = Vec::new();
        for r in rows {
            out.push(r.map_err(|e| e.to_string())?);
        }
        Ok(out)
    }

    pub fn add_watch_stock(&self, symbol: &str, name: &str) -> Result<WatchStock, String> {
        let now = Utc::now().to_rfc3339();
        let next_order: i64 = self
            .conn
            .query_row(
                "SELECT COALESCE(MAX(sort_order), 0) + 1 FROM watchlist_items",
                [],
                |row| row.get(0),
            )
            .unwrap_or(1);
        let display_name = if name.trim().is_empty() {
            symbol.to_string()
        } else {
            name.trim().to_string()
        };
        self.conn
            .execute(
                "INSERT INTO watchlist_items (symbol, name, pinned, hidden, sort_order, created_at)
                 VALUES (?1, ?2, 0, 0, ?3, ?4)
                 ON CONFLICT(symbol) DO UPDATE SET hidden = 0, name = CASE WHEN excluded.name != excluded.symbol THEN excluded.name ELSE watchlist_items.name END",
                params![symbol, display_name, next_order, now],
            )
            .map_err(|e| e.to_string())?;
        self.conn
            .query_row(
                "SELECT symbol, name, pinned, hidden, sort_order, created_at FROM watchlist_items WHERE symbol = ?1",
                params![symbol],
                |row| {
                    Ok(WatchStock {
                        symbol: row.get(0)?,
                        name: row.get(1)?,
                        pinned: row.get::<_, i64>(2)? != 0,
                        hidden: row.get::<_, i64>(3)? != 0,
                        sort_order: row.get(4)?,
                        created_at: row.get(5)?,
                    })
                },
            )
            .map_err(|e| e.to_string())
    }

    pub fn set_watch_stock_hidden(&self, symbol: &str, hidden: bool) -> Result<WatchStock, String> {
        let changed = self
            .conn
            .execute(
                "UPDATE watchlist_items SET hidden = ?1 WHERE symbol = ?2",
                params![hidden as i64, symbol],
            )
            .map_err(|e| e.to_string())?;
        if changed == 0 {
            return Err("未找到关注标的".into());
        }
        self.conn
            .query_row(
                "SELECT symbol, name, pinned, hidden, sort_order, created_at FROM watchlist_items WHERE symbol = ?1",
                params![symbol],
                |row| {
                    Ok(WatchStock {
                        symbol: row.get(0)?,
                        name: row.get(1)?,
                        pinned: row.get::<_, i64>(2)? != 0,
                        hidden: row.get::<_, i64>(3)? != 0,
                        sort_order: row.get(4)?,
                        created_at: row.get(5)?,
                    })
                },
            )
            .map_err(|e| format!("未找到关注标的: {e}"))
    }

    /// Removes hidden stocks that no longer have any enabled price alerts, plus any orphaned disabled alerts.
    pub fn cleanup_inactive_hidden_stocks(&self) -> Result<Vec<String>, String> {
        let symbols: Vec<String> = {
            let mut stmt = self
                .conn
                .prepare(
                    "SELECT symbol FROM watchlist_items
                     WHERE hidden = 1
                       AND NOT EXISTS (
                           SELECT 1 FROM price_alerts
                           WHERE price_alerts.symbol = watchlist_items.symbol
                             AND price_alerts.enabled = 1
                       )",
                )
                .map_err(|e| e.to_string())?;
            let rows = stmt
                .query_map([], |row| row.get::<_, String>(0))
                .map_err(|e| e.to_string())?;
            let mut out = Vec::new();
            for r in rows {
                out.push(r.map_err(|e| e.to_string())?);
            }
            out
        };

        for sym in &symbols {
            self.conn
                .execute("DELETE FROM price_alerts WHERE symbol = ?1", params![sym])
                .map_err(|e| e.to_string())?;
            self.conn
                .execute("DELETE FROM watchlist_items WHERE symbol = ?1", params![sym])
                .map_err(|e| e.to_string())?;
        }

        // Also prune orphaned disabled alerts whose stock is no longer in watchlist_items.
        self.conn
            .execute(
                "DELETE FROM price_alerts
                 WHERE enabled = 0
                   AND symbol NOT IN (SELECT symbol FROM watchlist_items)",
                [],
            )
            .map_err(|e| e.to_string())?;

        Ok(symbols)
    }

    pub fn update_watch_stock_name(&self, symbol: &str, name: &str) {
        let clean = name.trim();
        if clean.is_empty() || clean == symbol {
            return;
        }
        let _ = self.conn.execute(
            "UPDATE watchlist_items SET name = ?1 WHERE symbol = ?2 AND (name = symbol OR name = '' OR name != ?1)",
            params![clean, symbol],
        );
        let _ = self.conn.execute(
            "UPDATE price_alerts SET stock_name = ?1 WHERE symbol = ?2 AND (stock_name = symbol OR stock_name = '')",
            params![clean, symbol],
        );
    }

    pub fn remove_watch_stock(&self, symbol: &str) -> Result<(), String> {
        self.conn
            .execute("DELETE FROM price_alerts WHERE symbol = ?1", params![symbol])
            .map_err(|e| e.to_string())?;
        self.conn
            .execute("DELETE FROM watchlist_items WHERE symbol = ?1", params![symbol])
            .map_err(|e| e.to_string())?;
        Ok(())
    }

    pub fn toggle_pin_watch_stock(&self, symbol: &str) -> Result<WatchStock, String> {
        self.conn
            .execute(
                "UPDATE watchlist_items SET pinned = CASE WHEN pinned = 0 THEN 1 ELSE 0 END WHERE symbol = ?1",
                params![symbol],
            )
            .map_err(|e| e.to_string())?;
        self.conn
            .query_row(
                "SELECT symbol, name, pinned, hidden, sort_order, created_at FROM watchlist_items WHERE symbol = ?1",
                params![symbol],
                |row| {
                    Ok(WatchStock {
                        symbol: row.get(0)?,
                        name: row.get(1)?,
                        pinned: row.get::<_, i64>(2)? != 0,
                        hidden: row.get::<_, i64>(3)? != 0,
                        sort_order: row.get(4)?,
                        created_at: row.get(5)?,
                    })
                },
            )
            .map_err(|e| format!("未找到关注标的: {e}"))
    }

    pub fn list_price_alerts(&self) -> Result<Vec<PriceAlert>, String> {
        let mut stmt = self
            .conn
            .prepare(
                "SELECT id, symbol, stock_name, condition, threshold, repeat_mode, cooldown_minutes,
                        note, write_to_note, enabled, last_triggered_at, last_triggered_price, created_at
                 FROM price_alerts
                 ORDER BY created_at DESC",
            )
            .map_err(|e| e.to_string())?;
        let rows = stmt
            .query_map([], |row| {
                Ok(PriceAlert {
                    id: row.get(0)?,
                    symbol: row.get(1)?,
                    stock_name: row.get(2)?,
                    condition: row.get(3)?,
                    threshold: row.get(4)?,
                    repeat_mode: row.get(5)?,
                    cooldown_minutes: row.get::<_, i64>(6)?.max(1) as u32,
                    note: row.get(7)?,
                    write_to_note: row.get::<_, i64>(8)? != 0,
                    enabled: row.get::<_, i64>(9)? != 0,
                    last_triggered_at: row.get(10)?,
                    last_triggered_price: row.get(11)?,
                    created_at: row.get(12)?,
                })
            })
            .map_err(|e| e.to_string())?;
        let mut out = Vec::new();
        for r in rows {
            out.push(r.map_err(|e| e.to_string())?);
        }
        Ok(out)
    }

    pub fn upsert_price_alert(&self, payload: PriceAlertPayload) -> Result<PriceAlert, String> {
        if !matches!(
            payload.condition.as_str(),
            "price_gte" | "price_lte" | "change_pct_gte" | "change_pct_lte"
        ) {
            return Err("不支持的提醒条件".into());
        }
        if !payload.threshold.is_finite() {
            return Err("提醒阈值无效".into());
        }
        let repeat_mode = match payload.repeat_mode.as_str() {
            "once" | "daily" | "cooldown" => payload.repeat_mode.clone(),
            _ => "once".into(),
        };
        let threshold = match payload.condition.as_str() {
            "change_pct_gte" | "change_pct_lte" => payload.threshold.abs(),
            _ => {
                if payload.threshold <= 0.0 {
                    return Err("目标价格必须大于 0".into());
                }
                payload.threshold
            }
        };
        let cooldown = payload.cooldown_minutes.max(1).min(1440);
        let id = payload
            .id
            .filter(|s| !s.trim().is_empty())
            .unwrap_or_else(|| Uuid::new_v4().to_string());
        let existing_meta: Option<(Option<String>, Option<f64>, String)> = self
            .conn
            .query_row(
                "SELECT last_triggered_at, last_triggered_price, created_at FROM price_alerts WHERE id = ?1",
                params![&id],
                |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?)),
            )
            .optional()
            .map_err(|e| e.to_string())?;
        let (last_triggered_at, last_triggered_price, created_at) =
            existing_meta.unwrap_or_else(|| (None, None, Utc::now().to_rfc3339()));

        self.conn
            .execute(
                "INSERT INTO price_alerts (
                    id, symbol, stock_name, condition, threshold, repeat_mode, cooldown_minutes,
                    note, write_to_note, enabled, last_triggered_at, last_triggered_price, created_at
                ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13)
                ON CONFLICT(id) DO UPDATE SET
                    stock_name = excluded.stock_name,
                    condition = excluded.condition,
                    threshold = excluded.threshold,
                    repeat_mode = excluded.repeat_mode,
                    cooldown_minutes = excluded.cooldown_minutes,
                    note = excluded.note,
                    write_to_note = excluded.write_to_note,
                    enabled = excluded.enabled",
                params![
                    &id,
                    &payload.symbol,
                    &payload.stock_name,
                    &payload.condition,
                    threshold,
                    &repeat_mode,
                    cooldown as i64,
                    payload.note.trim(),
                    payload.write_to_note as i64,
                    payload.enabled as i64,
                    &last_triggered_at,
                    last_triggered_price,
                    &created_at
                ],
            )
            .map_err(|e| e.to_string())?;

        Ok(PriceAlert {
            id,
            symbol: payload.symbol,
            stock_name: payload.stock_name,
            condition: payload.condition,
            threshold,
            repeat_mode,
            cooldown_minutes: cooldown,
            note: payload.note.trim().to_string(),
            write_to_note: payload.write_to_note,
            enabled: payload.enabled,
            last_triggered_at,
            last_triggered_price,
            created_at,
        })
    }

    pub fn delete_price_alert(&self, id: &str) -> Result<(), String> {
        self.conn
            .execute("DELETE FROM price_alerts WHERE id = ?1", params![id])
            .map_err(|e| e.to_string())?;
        Ok(())
    }

    pub fn reset_price_alert(&self, id: &str) -> Result<PriceAlert, String> {
        self.conn
            .execute(
                "UPDATE price_alerts SET enabled = 1, last_triggered_at = NULL, last_triggered_price = NULL WHERE id = ?1",
                params![id],
            )
            .map_err(|e| e.to_string())?;
        self.list_price_alerts()?
            .into_iter()
            .find(|a| a.id == id)
            .ok_or_else(|| "未找到该提醒规则".into())
    }

    pub fn mark_alert_triggered(
        &self,
        id: &str,
        price: f64,
        triggered_at: &str,
        disable_after: bool,
    ) -> Result<(), String> {
        let enabled_sql = if disable_after { "0" } else { "enabled" };
        self.conn
            .execute(
                &format!(
                    "UPDATE price_alerts SET last_triggered_at = ?1, last_triggered_price = ?2, enabled = {enabled_sql} WHERE id = ?3"
                ),
                params![triggered_at, price, id],
            )
            .map_err(|e| e.to_string())?;
        Ok(())
    }

    pub fn list_price_alert_logs(&self, limit: usize) -> Result<Vec<PriceAlertLog>, String> {
        let mut stmt = self
            .conn
            .prepare(
                "SELECT id, alert_id, symbol, stock_name, condition, threshold,
                        triggered_price, triggered_change_pct, note, read, triggered_at
                 FROM price_alert_logs
                 ORDER BY id DESC
                 LIMIT ?1",
            )
            .map_err(|e| e.to_string())?;
        let rows = stmt
            .query_map(params![limit.max(1).min(200) as i64], |row| {
                Ok(PriceAlertLog {
                    id: row.get(0)?,
                    alert_id: row.get(1)?,
                    symbol: row.get(2)?,
                    stock_name: row.get(3)?,
                    condition: row.get(4)?,
                    threshold: row.get(5)?,
                    triggered_price: row.get(6)?,
                    triggered_change_pct: row.get(7)?,
                    note: row.get(8)?,
                    read: row.get::<_, i64>(9)? != 0,
                    triggered_at: row.get(10)?,
                })
            })
            .map_err(|e| e.to_string())?;
        let mut out = Vec::new();
        for r in rows {
            out.push(r.map_err(|e| e.to_string())?);
        }
        Ok(out)
    }

    pub fn insert_price_alert_log(
        &self,
        alert: &PriceAlert,
        triggered_price: f64,
        triggered_change_pct: f64,
        triggered_at: &str,
    ) -> Result<PriceAlertLog, String> {
        self.conn
            .execute(
                "INSERT INTO price_alert_logs (
                    alert_id, symbol, stock_name, condition, threshold,
                    triggered_price, triggered_change_pct, note, read, triggered_at
                ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, 0, ?9)",
                params![
                    &alert.id,
                    &alert.symbol,
                    &alert.stock_name,
                    &alert.condition,
                    alert.threshold,
                    triggered_price,
                    triggered_change_pct,
                    &alert.note,
                    triggered_at
                ],
            )
            .map_err(|e| e.to_string())?;
        let row_id = self.conn.last_insert_rowid();
        // Keep latest 100 logs
        let _ = self.conn.execute(
            "DELETE FROM price_alert_logs WHERE id NOT IN (SELECT id FROM price_alert_logs ORDER BY id DESC LIMIT 100)",
            [],
        );
        Ok(PriceAlertLog {
            id: row_id,
            alert_id: alert.id.clone(),
            symbol: alert.symbol.clone(),
            stock_name: alert.stock_name.clone(),
            condition: alert.condition.clone(),
            threshold: alert.threshold,
            triggered_price,
            triggered_change_pct,
            note: alert.note.clone(),
            read: false,
            triggered_at: triggered_at.to_string(),
        })
    }

    pub fn mark_all_market_alerts_read(&self) -> Result<(), String> {
        self.conn
            .execute("UPDATE price_alert_logs SET read = 1 WHERE read = 0", [])
            .map_err(|e| e.to_string())?;
        Ok(())
    }

    pub fn clear_market_alert_logs(&self) -> Result<(), String> {
        self.conn
            .execute("DELETE FROM price_alert_logs", [])
            .map_err(|e| e.to_string())?;
        Ok(())
    }

    pub fn append_market_alert_to_daily_note(
        &mut self,
        symbol: &str,
        stock_name: &str,
        summary: &str,
    ) -> Result<Note, String> {
        let bj_offset = chrono::FixedOffset::east_opt(8 * 3600).unwrap();
        let bj_now = Utc::now().with_timezone(&bj_offset);
        let date_str = bj_now.format("%Y-%m-%d").to_string();
        let time_str = bj_now.format("%H:%M").to_string();
        let title = format!("自命不凡复盘 · {date_str}");
        let line = format!("- [{time_str}] **{stock_name}** (`{symbol}`) — {summary}");

        let existing = self
            .list_notes(false)?
            .into_iter()
            .find(|n| n.title == title && !n.locked);
        if let Some(note) = existing {
            let content = if note.content.trim().is_empty() {
                line
            } else {
                format!("{}\n{}", note.content.trim_end(), line)
            };
            let mut tags = note.tags.clone();
            if !tags.iter().any(|t| t == "盯盘") {
                tags.push("盯盘".into());
            }
            return self.update_note(NoteUpdatePayload {
                id: note.id,
                title: None,
                content: Some(content),
                skin: None,
                paper_color: None,
                celadon_watermark: None,
                ink_variant: None,
                ink_watermark: None,
                workspace: None,
                tags: Some(tags),
                pinned: None,
                collapsed: None,
                click_through: None,
                edge_dock: None,
                opacity: None,
                font_size: None,
                bounds: None,
                archived: None,
            });
        }

        let created = self.create_note(None, Some(title), Some(line))?;
        self.update_note(NoteUpdatePayload {
            id: created.id,
            title: None,
            content: None,
            skin: None,
            paper_color: None,
            celadon_watermark: None,
            ink_variant: None,
            ink_watermark: None,
            workspace: None,
            tags: Some(vec!["盯盘".into()]),
            pinned: None,
            collapsed: None,
            click_through: None,
            edge_dock: None,
            opacity: None,
            font_size: None,
            bounds: None,
            archived: None,
        })
    }

    // ---- Crash / Uncommitted Draft Recovery (v0.3.12 Batch 1) ----

    fn draft_path_for(&self, note_id: &str) -> Option<PathBuf> {
        let safe: String = note_id
            .chars()
            .filter(|c| c.is_ascii_alphanumeric() || *c == '-' || *c == '_')
            .collect();
        if safe.is_empty() {
            return None;
        }
        Some(self.paths.drafts_dir.join(format!("{safe}.json")))
    }

    fn read_raw_recovery_draft(&self, note_id: &str) -> Result<Option<RecoveryDraft>, String> {
        let Some(path) = self.draft_path_for(note_id) else {
            return Ok(None);
        };
        if !path.exists() {
            return Ok(None);
        }
        let raw = fs::read_to_string(&path).map_err(|e| format!("读取恢复草稿失败: {e}"))?;
        let parsed = serde_json::from_str::<RecoveryDraft>(&raw).ok();
        if parsed.is_none() {
            let _ = fs::remove_file(&path);
        }
        Ok(parsed)
    }

    /// Persists an uncommitted recovery draft in `./data/drafts/` without modifying the original `.md` note.
    /// Hard security rule: encrypted notes (`note.locked`) NEVER leave plaintext drafts on disk.
    pub fn save_recovery_draft(
        &self,
        note_id: &str,
        title: &str,
        content: &str,
    ) -> Result<bool, String> {
        let Some(note) = self.get_raw_note(note_id)? else {
            let _ = self.clear_recovery_draft(note_id);
            return Ok(false);
        };
        if note.deleted || note.locked {
            let _ = self.clear_recovery_draft(note_id);
            return Ok(false);
        }
        if note.title == title && note.content == content {
            let _ = self.clear_recovery_draft(note_id);
            return Ok(false);
        }
        let Some(path) = self.draft_path_for(note_id) else {
            return Ok(false);
        };
        let draft = RecoveryDraft {
            note_id: note.id,
            title: title.to_string(),
            content: content.to_string(),
            base_updated_at: note.updated_at,
            saved_at: Utc::now().to_rfc3339(),
        };
        let json = serde_json::to_string_pretty(&draft)
            .map_err(|e| format!("序列化恢复草稿失败: {e}"))?;
        Self::atomic_write_text(&path, &json)?;
        Ok(true)
    }

    /// Returns a recovery draft ONLY if the target note exists, is not deleted, is not encrypted,
    /// and the uncommitted draft genuinely differs from the committed note on disk.
    pub fn get_recovery_draft(&self, note_id: &str) -> Result<Option<RecoveryDraft>, String> {
        let Some(draft) = self.read_raw_recovery_draft(note_id)? else {
            return Ok(None);
        };
        let Some(note) = self.get_raw_note(note_id)? else {
            let _ = self.clear_recovery_draft(note_id);
            return Ok(None);
        };
        if note.deleted || note.locked || (draft.title == note.title && draft.content == note.content)
        {
            let _ = self.clear_recovery_draft(note_id);
            return Ok(None);
        }
        Ok(Some(draft))
    }

    pub fn list_recovery_drafts(&self) -> Result<Vec<RecoveryDraft>, String> {
        let Ok(entries) = fs::read_dir(&self.paths.drafts_dir) else {
            return Ok(Vec::new());
        };
        let mut drafts = Vec::new();
        for entry in entries.flatten() {
            let path = entry.path();
            if !path.is_file() || path.extension().and_then(|e| e.to_str()) != Some("json") {
                continue;
            }
            let Ok(raw) = fs::read_to_string(&path) else {
                continue;
            };
            let Ok(parsed) = serde_json::from_str::<RecoveryDraft>(&raw) else {
                let _ = fs::remove_file(&path);
                continue;
            };
            if let Ok(Some(valid)) = self.get_recovery_draft(&parsed.note_id) {
                drafts.push(valid);
            } else {
                let _ = fs::remove_file(&path);
            }
        }
        drafts.sort_by(|a, b| b.saved_at.cmp(&a.saved_at));
        Ok(drafts)
    }

    pub fn check_recovery(&self,id:&str,expected:&RecoveryDraft,restore:bool)->Result<(),String>{
        if self.get_recovery_draft(id)?.as_ref()!=Some(expected){return Err("草稿已更新，请重新打开对比".into());}
        if restore && self.get_raw_note(id)?.ok_or("原便签不存在")?.updated_at!=expected.base_updated_at {
            return Err("原便签已变化，请另存为副本后核对".into());
        }
        Ok(())
    }

    pub fn clear_recovery_draft(&self, note_id: &str) -> Result<(), String> {
        let Some(path) = self.draft_path_for(note_id) else {
            return Ok(());
        };
        if path.exists() {
            fs::remove_file(&path).map_err(|e| format!("清理恢复草稿失败: {e}"))?;
        }
        Ok(())
    }

    /// Saves an uncommitted recovery draft as a brand-new copy note while leaving the original `.md` file untouched.
    pub fn save_recovery_draft_as_copy(&mut self, note_id: &str) -> Result<Note, String> {
        let draft = self
            .get_recovery_draft(note_id)?
            .ok_or_else(|| "未找到可另存的未提交草稿".to_string())?;
        let original = self.get_raw_note(note_id)?;
        let base_title = if draft.title.trim().is_empty() {
            "无标题便签"
        } else {
            draft.title.trim()
        };
        let copy_title = format!("{base_title}（恢复副本）");
        let skin = original.as_ref().map(|n| n.skin.clone());
        let created = self.create_note(skin, Some(copy_title), Some(draft.content))?;
        let copy_note = if let Some(orig) = original {
            self.update_note(NoteUpdatePayload {
                id: created.id,
                title: None,
                content: None,
                skin: Some(orig.skin),
                paper_color: Some(orig.paper_color),
                celadon_watermark: Some(orig.celadon_watermark),
                ink_variant: Some(orig.ink_variant),
                ink_watermark: Some(orig.ink_watermark),
                workspace: Some(orig.workspace),
                tags: Some(orig.tags),
                pinned: Some(false),
                collapsed: None,
                click_through: None,
                edge_dock: None,
                opacity: None,
                font_size: Some(orig.font_size),
                bounds: None,
                archived: None,
            })?
        } else {
            created
        };
        let _ = self.clear_recovery_draft(note_id);
        Ok(copy_note)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use tempfile::tempdir;

    #[test]
    fn upgrade_old_watchlist_once_and_preserve_empty_library() {
        let root = tempdir().unwrap();
        let open = || StorageEngine::open(Some(root.path().to_path_buf())).unwrap();
        let paths = PortablePaths::resolve(Some(root.path().to_path_buf())).unwrap();
        let mut config = serde_json::to_value(AppConfig::default()).unwrap();
        config["watchlist"] = serde_json::json!([{"symbol":"sh600519","upper":23.5,"lower":20.0}]);
        fs::write(&paths.config_path, config.to_string()).unwrap();
        let db = open();
        assert_eq!(db.list_watchlist().unwrap().len(),1);
        assert_eq!(db.list_price_alerts().unwrap().len(),2);
        drop(db);
        let db = open();
        assert_eq!(db.list_price_alerts().unwrap().len(),2);
        assert!(db.list_notes(false).unwrap().is_empty());
    }

    #[test]
    fn hidden_stock_alert_retention_and_cleanup() {
        let root = tempdir().unwrap();
        let db = StorageEngine::open(Some(root.path().to_path_buf())).unwrap();

        // Visible stock with NO alert -> must survive cleanup
        db.add_watch_stock("sh000001", "上证指数").unwrap();
        // Hidden stock WITH enabled alert -> must survive cleanup
        db.add_watch_stock("sh600519", "贵州茅台").unwrap();
        db.upsert_price_alert(PriceAlertPayload {
            id: None,
            symbol: "sh600519".into(),
            stock_name: "贵州茅台".into(),
            condition: "price_gte".into(),
            threshold: 1600.0,
            repeat_mode: "once".into(),
            cooldown_minutes: 30,
            note: "突破提醒".into(),
            write_to_note: false,
            enabled: true,
        })
        .unwrap();
        let hidden_active = db.set_watch_stock_hidden("sh600519", true).unwrap();
        assert!(hidden_active.hidden);

        // Hidden stock WITH disabled/triggered alert -> must be cleaned up
        db.add_watch_stock("sz300750", "宁德时代").unwrap();
        db.upsert_price_alert(PriceAlertPayload {
            id: None,
            symbol: "sz300750".into(),
            stock_name: "宁德时代".into(),
            condition: "price_lte".into(),
            threshold: 250.0,
            repeat_mode: "once".into(),
            cooldown_minutes: 30,
            note: "已触发".into(),
            write_to_note: false,
            enabled: false,
        })
        .unwrap();
        db.set_watch_stock_hidden("sz300750", true).unwrap();

        // Hidden stock with NO alerts -> must be cleaned up
        db.add_watch_stock("sz000858", "五粮液").unwrap();
        db.set_watch_stock_hidden("sz000858", true).unwrap();

        // Orphaned disabled alert with no watchlist entry -> must be pruned
        db.upsert_price_alert(PriceAlertPayload {
            id: Some("orphan-disabled".into()),
            symbol: "sz002594".into(),
            stock_name: "比亚迪".into(),
            condition: "price_gte".into(),
            threshold: 300.0,
            repeat_mode: "once".into(),
            cooldown_minutes: 30,
            note: "孤立禁用".into(),
            write_to_note: false,
            enabled: false,
        })
        .unwrap();

        let mut removed = db.cleanup_inactive_hidden_stocks().unwrap();
        removed.sort();
        assert_eq!(removed, vec!["sz000858".to_string(), "sz300750".to_string()]);

        let remaining_syms: Vec<String> = db
            .list_watchlist()
            .unwrap()
            .into_iter()
            .map(|w| w.symbol)
            .collect();
        assert_eq!(remaining_syms, vec!["sh000001".to_string(), "sh600519".to_string()]);
        let alert_syms: Vec<String> = db
            .list_price_alerts()
            .unwrap()
            .into_iter()
            .map(|a| a.symbol)
            .collect();
        assert_eq!(alert_syms, vec!["sh600519".to_string()]);

        // Re-adding hidden stock brings it back to visible list while keeping its alert
        let restored = db.add_watch_stock("sh600519", "贵州茅台").unwrap();
        assert!(!restored.hidden);
        assert_eq!(db.list_price_alerts().unwrap().len(), 1);
    }

    #[test]
    fn hybrid_storage_full_lifecycle() {
        let tmp = tempdir().unwrap();
        let mut engine = StorageEngine::open(Some(tmp.path().to_path_buf())).unwrap();

        // Starter notes seeded (never auto-pinned to cover Hub on first launch)
        let notes = engine.list_notes(false).unwrap();
        assert_eq!(notes.len(), 3);
        assert!(notes.iter().all(|n| !n.pinned));
        assert!(engine.load_config().welcome_unpinned_v1);

        // Create a Chinese Ink Wash note with todos
        let created = engine
            .create_note(
                Some(SkinId::TibetSnow),
                Some("雪域诗笺".into()),
                Some("采菊东篱下\n- [ ] 购买宣纸\n- [ ] 临摹兰亭序".into()),
            )
            .unwrap();
        assert!(Path::new(&created.file_path).exists());

        // CJK search (2-char & 3+ char FTS5)
        let found2 = engine.search_notes("宣纸").unwrap();
        assert!(found2.iter().any(|n| n.id == created.id));
        let found4 = engine.search_notes("采菊东篱").unwrap();
        assert!(found4.iter().any(|n| n.id == created.id));

        // Todo aggregation & toggle write-back to .md
        let todos = engine.list_todos().unwrap();
        let target = todos.iter().find(|t| t.text == "购买宣纸").unwrap();
        let toggled = engine
            .toggle_todo(&target.note_id, target.line_number, true)
            .unwrap();
        assert!(toggled.content.contains("- [x] 购买宣纸"));
        let disk_md = fs::read_to_string(&toggled.file_path).unwrap();
        assert!(disk_md.contains("- [x] 购买宣纸"));

        // Revision history & restore
        let revs = engine.list_revisions(&created.id).unwrap();
        assert!(revs.len() >= 2);
        let oldest = revs.last().unwrap();
        let restored = engine.restore_revision(&created.id, oldest.id).unwrap();
        assert!(restored.content.contains("- [ ] 购买宣纸"));

        let expected = serde_json::to_value(engine.list_revisions(&created.id).unwrap()).unwrap();
        // Encrypt / unlock / remove lock
        let locked = engine.lock_note(&created.id, "ink-2026").unwrap();
        assert!(locked.locked);
        assert!(!locked.is_unlocked);
        assert!(engine.list_revisions(&created.id).is_err());
        assert!(engine.plain_history(&created.id).unwrap().is_empty());
        let disk_locked = fs::read_to_string(&locked.file_path).unwrap();
        assert!(disk_locked.contains("BQ-ENCRYPTED-V1"));
        assert!(!disk_locked.contains("采菊东篱下"));

        assert!(engine.unlock_note(&created.id, "bad").is_err());
        let unlocked = engine.unlock_note(&created.id, "ink-2026").unwrap();
        assert!(unlocked.is_unlocked);
        assert!(unlocked.content.contains("采菊东篱下"));

        assert_eq!(serde_json::to_value(engine.list_revisions(&created.id).unwrap()).unwrap(),expected);
        engine.remove_note_lock(&created.id,"ink-2026").unwrap();
        assert_eq!(serde_json::to_value(engine.list_revisions(&created.id).unwrap()).unwrap(),expected);
        // Backup zip creation
        let backup = engine.create_backup_zip().unwrap();
        assert!(Path::new(&backup.path).exists());
        assert!(backup.size_bytes > 0);

        // Soft delete & restore
        engine.soft_delete_note(&created.id).unwrap();
        assert!(engine.list_notes(false).unwrap().iter().all(|n| n.id != created.id));
        engine.restore_note(&created.id).unwrap();
        assert!(engine.list_notes(false).unwrap().iter().any(|n| n.id == created.id));
    }

    #[test]
    fn legacy_pinned_welcome_migrates_once_and_respects_manual_repin() {
        let tmp = tempdir().unwrap();
        let root = tmp.path().to_path_buf();

        // Simulate legacy v0.3.4 state: welcome note pinned and migration flag false.
        let welcome_id = {
            let mut engine = StorageEngine::open(Some(root.clone())).unwrap();
            let welcome = engine
                .list_notes(false)
                .unwrap()
                .into_iter()
                .find(|n| n.title == "青瓦炊烟 · 欢迎使用 BQ")
                .unwrap();
            engine
                .update_note(NoteUpdatePayload {
                    id: welcome.id.clone(),
                    title: None,
                    content: None,
                    skin: None,
                    paper_color: None,
                    celadon_watermark: None,
                    ink_variant: None,
                    ink_watermark: None,
                    workspace: None,
                    tags: None,
                    pinned: Some(true),
                    collapsed: None,
                    click_through: None,
                    edge_dock: None,
                    opacity: None,
                    font_size: None,
                    bounds: None,
                    archived: None,
                })
                .unwrap();
            let mut cfg = engine.load_config();
            cfg.welcome_unpinned_v1 = false;
            engine.save_config(&cfg).unwrap();
            welcome.id
        };

        // Reopen: migration unpins welcome note and marks flag true.
        {
            let mut engine = StorageEngine::open(Some(root.clone())).unwrap();
            let welcome = engine.get_note(&welcome_id).unwrap().unwrap();
            assert!(!welcome.pinned);
            assert!(engine.load_config().welcome_unpinned_v1);

            // User manually re-pins the welcome note afterwards.
            engine
                .update_note(NoteUpdatePayload {
                    id: welcome_id.clone(),
                    title: None,
                    content: None,
                    skin: None,
                    paper_color: None,
                    celadon_watermark: None,
                    ink_variant: None,
                    ink_watermark: None,
                    workspace: None,
                    tags: None,
                    pinned: Some(true),
                    collapsed: None,
                    click_through: None,
                    edge_dock: None,
                    opacity: None,
                    font_size: None,
                    bounds: None,
                    archived: None,
                })
                .unwrap();
        }

        // Reopen again: manual re-pin is preserved because migration ran only once.
        let engine = StorageEngine::open(Some(root)).unwrap();
        let welcome = engine.get_note(&welcome_id).unwrap().unwrap();
        assert!(welcome.pinned);
        assert!(engine.load_config().welcome_unpinned_v1);
    }

    fn empty_update(id: &str) -> NoteUpdatePayload {
        NoteUpdatePayload {
            id: id.to_string(),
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
            click_through: None,
            edge_dock: None,
            opacity: None,
            font_size: None,
            bounds: None,
            archived: None,
        }
    }

    #[test]
    fn title_rename_preserves_files_and_leaves_no_tmp_files() {
        let tmp = tempdir().unwrap();
        let mut engine = StorageEngine::open(Some(tmp.path().to_path_buf())).unwrap();
        let created = engine
            .create_note(None, Some("旧标题".into()), Some("重要正文内容".into()))
            .unwrap();
        let old_path = PathBuf::from(&created.file_path);
        assert!(old_path.exists());

        let mut p = empty_update(&created.id);
        p.title = Some("新标题".into());
        p.content = Some("重要正文内容 + 追加".into());
        let updated = engine.update_note(p).unwrap();
        let new_path = PathBuf::from(&updated.file_path);

        assert_ne!(old_path, new_path);
        assert!(new_path.exists());
        assert!(!old_path.exists());
        let on_disk = fs::read_to_string(&new_path).unwrap();
        assert!(on_disk.contains("重要正文内容 + 追加"));

        let leftovers: Vec<_> = fs::read_dir(&engine.paths.notes_dir)
            .unwrap()
            .flatten()
            .filter(|e| e.path().extension().and_then(|s| s.to_str()) == Some("tmp"))
            .collect();
        assert!(leftovers.is_empty());
    }

    #[test]
    fn disk_sync_skips_broken_yaml_and_keeps_bound_id_for_file() {
        let tmp = tempdir().unwrap();
        let mut engine = StorageEngine::open(Some(tmp.path().to_path_buf())).unwrap();
        let created = engine
            .create_note(None, Some("绑定测试".into()), Some("原始正文".into()))
            .unwrap();
        let count_before = engine.list_notes(false).unwrap().len();
        let path = PathBuf::from(&created.file_path);

        // 1) Broken YAML frontmatter must NOT overwrite DB body or split into a new note.
        fs::write(&path, "---\nid: [broken\n---\n半截内容").unwrap();
        engine.sync_from_disk().unwrap();
        let intact = engine.get_note(&created.id).unwrap().unwrap();
        assert_eq!(intact.content, "原始正文");
        assert_eq!(engine.list_notes(false).unwrap().len(), count_before);

        // 2) Externally modified frontmatter id must still map to the bound file_path's note id.
        let mut tampered = created.clone();
        tampered.id = "manually-edited-id".into();
        tampered.content = "外部合法修改".into();
        let tampered_md = serialize_note_markdown(&tampered).unwrap();
        fs::write(&path, tampered_md).unwrap();
        engine.sync_from_disk().unwrap();
        assert!(engine.get_note("manually-edited-id").unwrap().is_none());
        let rebound = engine.get_note(&created.id).unwrap().unwrap();
        assert_eq!(rebound.content, "外部合法修改");
        assert_eq!(engine.list_notes(false).unwrap().len(), count_before);
    }

    #[test]
    fn copied_markdown_with_same_id_does_not_overwrite_original() {
        let tmp = tempdir().unwrap();
        let mut engine = StorageEngine::open(Some(tmp.path().to_path_buf())).unwrap();
        let a = engine
            .create_note(None, Some("便签A".into()), Some("A 的内容".into()))
            .unwrap();
        let count_before = engine.list_notes(false).unwrap().len();

        let copy_path = engine.paths.notes_dir.join("外部复制的副本.md");
        fs::copy(&a.file_path, &copy_path).unwrap();
        engine.sync_from_disk().unwrap();

        let after = engine.list_notes(false).unwrap();
        assert_eq!(after.len(), count_before + 1, "copied file should become its own note, not overwrite A");
        let b = after.into_iter().find(|n| n.id != a.id && n.content == "A 的内容").unwrap();

        // Editing A afterwards must never touch B's content or B's file.
        let mut p = empty_update(&a.id);
        p.content = Some("A 被单独修改".into());
        engine.update_note(p).unwrap();

        let b_after = engine.get_note(&b.id).unwrap().unwrap();
        assert_eq!(b_after.content, "A 的内容");
        assert!(Path::new(&a.file_path).exists());
        assert!(Path::new(&b.file_path).exists());
    }

    #[test]
    fn clipboard_dedup_returns_real_existing_id_for_deletion() {
        let tmp = tempdir().unwrap();
        let mut engine = StorageEngine::open(Some(tmp.path().to_path_buf())).unwrap();
        let first = engine.add_clipboard_text("重复的剪贴板内容", 50).unwrap().unwrap();
        let second = engine.add_clipboard_text("重复的剪贴板内容", 50).unwrap().unwrap();
        assert_eq!(first.id, second.id, "second upsert must return the stored row id, not a fresh random UUID");

        engine.delete_clipboard_item(&second.id).unwrap();
        assert!(engine.list_clipboard().unwrap().is_empty());
    }

    #[test]
    fn non_finite_update_fields_are_ignored_without_corrupting_sqlite_rows() {
        let tmp = tempdir().unwrap();
        let mut engine = StorageEngine::open(Some(tmp.path().to_path_buf())).unwrap();
        let note = engine.create_note(None, Some("数值防护".into()), Some("body".into())).unwrap();

        let mut p = empty_update(&note.id);
        p.opacity = Some(f64::NAN);
        p.bounds = Some(NoteBounds { x: f64::NAN, y: 0.0, w: 400.0, h: 400.0 });
        let updated = engine.update_note(p).unwrap();
        assert_eq!(updated.opacity, note.opacity);
        assert_eq!(updated.bounds.x, note.bounds.x);

        // Must still be listable and readable from SQLite (NaN would become NULL and fail row decode).
        assert!(engine.list_notes(false).unwrap().iter().any(|n| n.id == note.id));
    }

    #[test]
    fn overdue_recurring_reminder_does_not_burst_on_next_tick() {
        let tmp = tempdir().unwrap();
        let mut engine = StorageEngine::open(Some(tmp.path().to_path_buf())).unwrap();
        let rem = Reminder {
            id: "rem-burst-test".into(),
            note_id: "note-1".into(),
            note_title: "喝水".into(),
            fire_at: (Utc::now() - Duration::days(3)).to_rfc3339(),
            repeat_rule: "daily".into(),
            enabled: true,
            last_fired_at: None,
        };
        engine.upsert_reminder(rem).unwrap();

        let first = engine.pop_due_reminders().unwrap();
        assert_eq!(first.len(), 1);
        // Ten seconds later, the next tick must NOT re-fire the backlog from yesterday/day-before.
        let second = engine.pop_due_reminders().unwrap();
        assert!(second.is_empty(), "recurring reminder should advance past now, not fire backlog every 10s");

        let stored = engine.list_reminders().unwrap().into_iter().find(|r| r.id == "rem-burst-test").unwrap();
        let next_dt = DateTime::parse_from_rfc3339(&stored.fire_at).unwrap();
        assert!(next_dt.with_timezone(&Utc) > Utc::now());
    }

    #[test]
    fn asset_path_resolution_rejects_traversal_and_absolute_paths() {
        let tmp = tempdir().unwrap();
        let engine = StorageEngine::open(Some(tmp.path().to_path_buf())).unwrap();
        let ok = engine.resolve_asset_abs_path("../assets/pic.png").unwrap();
        assert_eq!(ok.parent().unwrap(), engine.paths.assets_dir.as_path());

        assert!(engine.resolve_asset_abs_path("../../secret.md").is_err());
        assert!(engine.resolve_asset_abs_path("assets/nested/x.png").is_err());
        assert!(engine.resolve_asset_abs_path("C:/Windows/win.ini").is_err());
        assert!(engine.resolve_asset_abs_path("").is_err());
    }

    #[test]
    fn backup_is_readable_unique_and_preserves_unrelated_archives() {
        let root = tempdir().unwrap();
        let engine = StorageEngine::open(Some(root.path().to_path_buf())).unwrap();
        let other = engine.paths.backups_dir.join("accounts.zip");
        fs::write(&other, b"keep").unwrap();
        fs::write(engine.paths.assets_dir.join("item.png"), b"sample").unwrap();
        let mut seen = std::collections::HashSet::new();
        for _ in 0..11 {
            let item = engine.create_backup_zip().unwrap();
            assert!(seen.insert(item.filename));
            let mut archive = zip::ZipArchive::new(fs::File::open(item.path).unwrap()).unwrap();
            assert_eq!(archive.by_name("assets/item.png").unwrap().size(), 6);
            assert!(archive.by_name("market_watch.json").is_ok());
        }
        assert_eq!(fs::read(other).unwrap(), b"keep");
        assert_eq!(engine.list_backups().len(), 11);
    }

    #[test]
    fn missing_source_never_publishes_a_partial_backup() {
        let root = tempdir().unwrap();
        let engine = StorageEngine::open(Some(root.path().to_path_buf())).unwrap();
        let first = engine.create_backup_zip().unwrap();
        fs::rename(&engine.paths.assets_dir, root.path().join("offline")).unwrap();
        assert!(engine.create_backup_zip().is_err());
        assert_eq!(fs::read_dir(&engine.paths.backups_dir).unwrap().count(), 1);
        assert!(Path::new(&first.path).exists());
    }

    #[test]
    fn repasting_repairs_truncated_image() {
        let root = tempdir().unwrap();
        let engine = StorageEngine::open(Some(root.path().to_path_buf())).unwrap();
        let rel = engine.save_asset_bytes(b"image", "png").unwrap();
        let path = engine.resolve_asset_abs_path(&rel).unwrap();
        fs::write(&path, b"im").unwrap();
        assert_eq!(engine.save_asset_bytes(b"image", "png").unwrap(), rel);
        assert_eq!(fs::read(path).unwrap(), b"image");
    }

    #[test]
    fn corrupted_config_is_backed_up_and_saved_atomically() {
        let tmp = tempdir().unwrap();
        let engine = StorageEngine::open(Some(tmp.path().to_path_buf())).unwrap();
        fs::write(&engine.paths.config_path, "{ truncated invalid json").unwrap();
        let cfg = engine.load_config();
        assert!(engine.paths.config_path.with_extension("json.corrupt.bak").exists());
        engine.save_config(&cfg).unwrap();
        let reloaded = engine.load_config();
        assert_eq!(reloaded.default_font_size, cfg.default_font_size);
    }

    #[test]
    fn stale_checkpoint_is_rejected() {
        let tmp=tempdir().unwrap();
        let mut db=StorageEngine::open(Some(tmp.path().to_path_buf())).unwrap();
        let id=db.create_note(None,Some("标题".into()),Some("原文".into())).unwrap().id;
        db.save_recovery_draft(&id,"标题","早").unwrap();
        let first=db.get_recovery_draft(&id).unwrap().unwrap();
        db.check_recovery(&id,&first,true).unwrap();
        db.save_recovery_draft(&id,"标题","晚").unwrap();
        assert!(db.check_recovery(&id,&first,true).is_err());
        assert!(db.check_recovery(&id,&first,false).is_err());
        assert_eq!(db.get_recovery_draft(&id).unwrap().unwrap().content,"晚");
    }

    #[test]
    fn recovery_draft_survives_restart_and_saves_copy_without_touching_original() {
        let tmp = tempdir().unwrap();
        let root = tmp.path().to_path_buf();
        let note_id = {
            let mut engine = StorageEngine::open(Some(root.clone())).unwrap();
            let note = engine
                .create_note(None, Some("周报".into()), Some("已保存原文".into()))
                .unwrap();
            let orig_path = Path::new(&note.file_path).to_path_buf();
            let orig_raw_before = fs::read_to_string(&orig_path).unwrap();

            assert!(engine
                .save_recovery_draft(&note.id, "周报", "已保存原文\n强制退出前未提交的一段话")
                .unwrap());
            // Saving a draft MUST NOT silently overwrite the original .md file.
            assert_eq!(fs::read_to_string(&orig_path).unwrap(), orig_raw_before);
            note.id
        };

        // Simulate restart: reopen StorageEngine on same directory.
        let mut reopened = StorageEngine::open(Some(root)).unwrap();
        let drafts = reopened.list_recovery_drafts().unwrap();
        assert_eq!(drafts.len(), 1);
        assert_eq!(drafts[0].note_id, note_id);
        assert!(drafts[0].content.contains("强制退出前未提交的一段话"));

        // Save as separate copy -> original .md remains intact and draft is cleared.
        let copy = reopened.save_recovery_draft_as_copy(&note_id).unwrap();
        assert!(copy.title.contains("恢复副本"));
        assert!(copy.content.contains("强制退出前未提交的一段话"));
        assert_ne!(copy.id, note_id);

        let original_after = reopened.get_note(&note_id).unwrap().unwrap();
        assert_eq!(original_after.content, "已保存原文");
        assert!(reopened.list_recovery_drafts().unwrap().is_empty());
    }

    #[test]
    fn clean_commit_clears_recovery_draft_so_reopen_shows_none() {
        let tmp = tempdir().unwrap();
        let root = tmp.path().to_path_buf();
        let mut engine = StorageEngine::open(Some(root.clone())).unwrap();
        let note = engine
            .create_note(None, Some("会议纪要".into()), Some("第一版".into()))
            .unwrap();
        assert!(engine
            .save_recovery_draft(&note.id, "会议纪要", "第二版已提交")
            .unwrap());
        assert!(engine.get_recovery_draft(&note.id).unwrap().is_some());

        engine
            .update_note(NoteUpdatePayload {
                id: note.id.clone(),
                title: Some("会议纪要".into()),
                content: Some("第二版已提交".into()),
                skin: None,
                paper_color: None,
                celadon_watermark: None,
                ink_variant: None,
                ink_watermark: None,
                workspace: None,
                tags: None,
                pinned: None,
                collapsed: None,
                click_through: None,
                edge_dock: None,
                opacity: None,
                font_size: None,
                bounds: None,
                archived: None,
            })
            .unwrap();

        assert!(engine.get_recovery_draft(&note.id).unwrap().is_none());
        drop(engine);

        let reopened = StorageEngine::open(Some(root)).unwrap();
        assert!(reopened.list_recovery_drafts().unwrap().is_empty());
    }

    #[test]
    fn encrypted_note_never_writes_plaintext_recovery_draft() {
        let tmp = tempdir().unwrap();
        let mut engine = StorageEngine::open(Some(tmp.path().to_path_buf())).unwrap();
        let note = engine
            .create_note(None, Some("私密便签".into()), Some("初始内容".into()))
            .unwrap();

        // Pre-existing draft before locking must be purged immediately on lock_note.
        assert!(engine
            .save_recovery_draft(&note.id, "私密便签", "锁前未提交草稿")
            .unwrap());
        assert_eq!(fs::read_dir(&engine.paths.drafts_dir).unwrap().count(), 1);

        engine.lock_note(&note.id, "secret-pass").unwrap();
        assert_eq!(
            fs::read_dir(&engine.paths.drafts_dir).unwrap().count(),
            0,
            "locking a note must purge any pre-existing plaintext draft"
        );

        // Even while unlocked in memory, save_recovery_draft must refuse and leave zero plaintext files.
        engine.unlock_note(&note.id, "secret-pass").unwrap();
        assert!(!engine
            .save_recovery_draft(&note.id, "私密便签", "绝密银行卡号 6222")
            .unwrap());
        assert_eq!(
            fs::read_dir(&engine.paths.drafts_dir).unwrap().count(),
            0,
            "encrypted note must never leave plaintext draft on disk"
        );
        assert!(engine.list_recovery_drafts().unwrap().is_empty());
    }

    #[cfg(unix)]
    #[test]
    fn readonly_notes_dir_fails_cleanly_and_recovers_on_retry() {
        use std::os::unix::fs::PermissionsExt;

        let tmp = tempdir().unwrap();
        let root = tmp.path().to_path_buf();
        let mut engine = StorageEngine::open(Some(root.clone())).unwrap();
        let note = engine
            .create_note(None, Some("只读测试".into()), Some("原始内容".into()))
            .unwrap();

        // Set notes_dir read-only (0o555) so atomic temp file creation fails.
        let notes_dir = engine.paths.notes_dir.clone();
        fs::set_permissions(&notes_dir, fs::Permissions::from_mode(0o555)).unwrap();

        let err = engine.update_note(NoteUpdatePayload {
            id: note.id.clone(),
            title: None,
            content: Some("只读期间继续输入的新内容".into()),
            skin: None,
            paper_color: None,
            celadon_watermark: None,
            ink_variant: None,
            ink_watermark: None,
            workspace: None,
            tags: None,
            pinned: None,
            collapsed: None,
            click_through: None,
            edge_dock: None,
            opacity: None,
            font_size: None,
            bounds: None,
            archived: None,
        });
        // Restore write permission immediately so tempdir cleanup always succeeds even if assertions fail.
        fs::set_permissions(&notes_dir, fs::Permissions::from_mode(0o755)).unwrap();

        assert!(err.is_err(), "writing into read-only notes_dir must fail cleanly");
        assert_eq!(
            engine.get_note(&note.id).unwrap().unwrap().content,
            "原始内容"
        );

        // Retry after permission restored -> succeeds and persists across reopen.
        let saved = engine
            .update_note(NoteUpdatePayload {
                id: note.id.clone(),
                title: None,
                content: Some("只读期间继续输入的新内容".into()),
                skin: None,
                paper_color: None,
                celadon_watermark: None,
                ink_variant: None,
                ink_watermark: None,
                workspace: None,
                tags: None,
                pinned: None,
                collapsed: None,
                click_through: None,
                edge_dock: None,
                opacity: None,
                font_size: None,
                bounds: None,
                archived: None,
            })
            .unwrap();
        assert_eq!(saved.content, "只读期间继续输入的新内容");
        drop(engine);

        let reopened = StorageEngine::open(Some(root)).unwrap();
        assert_eq!(
            reopened.get_note(&note.id).unwrap().unwrap().content,
            "只读期间继续输入的新内容"
        );
    }

    #[test]
    fn update_hub_window_state_persists_without_clobbering_other_config() {
        let tmp = tempdir().unwrap();
        let root = tmp.path().to_path_buf();
        let engine = StorageEngine::open(Some(root.clone())).unwrap();
        let mut cfg = engine.load_config();
        cfg.default_font_size = 18;
        cfg.break_reminder_enabled = true;
        engine.save_config(&cfg).unwrap();

        let hub_state = HubWindowState {
            x: 2040.0,
            y: 90.0,
            w: 1180.0,
            h: 780.0,
            maximized: true,
            monitor_name: Some("HDMI-2".into()),
            monitor_x: Some(1920.0),
            monitor_y: Some(0.0),
        };
        engine.update_hub_window_state(hub_state.clone()).unwrap();
        drop(engine);

        let reopened = StorageEngine::open(Some(root)).unwrap();
        let reloaded = reopened.load_config();
        assert_eq!(reloaded.default_font_size, 18);
        assert!(reloaded.break_reminder_enabled);
        assert_eq!(reloaded.hub_window, Some(hub_state));
    }
}
