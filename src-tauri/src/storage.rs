use crate::crypto::{decrypt_content, encrypt_content, is_encrypted_block};
use crate::markdown::{
    content_hash, extract_todos, parse_note_markdown, safe_note_filename, serialize_note_markdown,
    toggle_todo_line,
};
use crate::models::{
    AppConfig, BackupInfo, ClipboardItem, Note, NoteBounds, NoteRevision, NoteUpdatePayload,
    Reminder, SkinId, TodoItem,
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

            CREATE TABLE IF NOT EXISTS sealed_history (
                note_id TEXT PRIMARY KEY, payload TEXT NOT NULL
            );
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

        let mut engine = Self {
            paths,
            conn,
            unlocked_passwords: HashMap::new(),
            unlocked_at: HashMap::new(),
            known_hashes: HashMap::new(),
        };

        engine.sync_from_disk()?;
        engine.initialize_desktop_state()?;
        engine.migrate_legacy_small_font_once();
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

    pub fn load_config(&self) -> AppConfig {
        let mut cfg = if self.paths.config_path.exists() {
            let raw = fs::read_to_string(&self.paths.config_path).unwrap_or_default();
            let was_legacy_ink = raw.contains("\"default_skin\": \"ink-wash\"")
                || raw.contains("\"default_skin\":\"ink-wash\"");
            let mut parsed = serde_json::from_str::<AppConfig>(&raw).unwrap_or_default();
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
        let tmp = self.paths.config_path.with_extension("json.tmp");
        fs::write(&tmp, json).and_then(|_| fs::rename(&tmp, &self.paths.config_path))
            .map_err(|e| format!("Failed to write config.json: {e}"))?;
        Ok(self.load_config())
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

                let note = parse_note_markdown(&raw, &path_str, is_deleted);
                self.upsert_note_in_db(&note, &hash)?;
                self.known_hashes.insert(path_str, hash);
                synced += 1;
            }
        }
        Ok(synced)
    }

    // Desktop visibility is independent of note content, pinning and the recycle bin.
    fn initialize_desktop_state(&mut self) -> Result<(), String> {
        let initialized: bool = self.conn.query_row(
            "SELECT EXISTS(SELECT 1 FROM sqlite_master WHERE type='table' AND name='closed_desktop_notes')",
            [], |r| r.get(0)).map_err(|e| e.to_string())?;
        if initialized { return Ok(()); }

        // Seed once only. Never repopulate an existing portable folder after a user empties it.
        if !self.paths.config_path.exists() {
            self.seed_welcome_notes_if_empty()?;
        }
        let tx = self.conn.transaction().map_err(|e| e.to_string())?;
        tx.execute_batch(
            "CREATE TABLE closed_desktop_notes (note_id TEXT PRIMARY KEY);
             INSERT INTO closed_desktop_notes(note_id)
             SELECT id FROM notes_meta WHERE
               (title='青瓦炊烟 · 欢迎使用 BQ' AND (instr(tags_json,'欢迎')>0 OR instr(content,'远山淡影')>0))
               OR (title='雪域圣山 · 今日待办' AND instr(content,'圣湖如镜')>0)
               OR (title='快捷键与效率速查' AND instr(content,'全局快速捕获条')>0);"
        ).map_err(|e|e.to_string())?;
        tx.commit().map_err(|e|e.to_string())
    }

    pub fn set_desktop_closed(&self, id: &str, closed: bool) -> Result<(),String> {
        let sql = if closed {
            "INSERT OR IGNORE INTO closed_desktop_notes(note_id) SELECT id FROM notes_meta WHERE id=?1"
        } else {
            "DELETE FROM closed_desktop_notes WHERE note_id=?1"
        };
        self.conn.execute(sql,[id]).map(|_|()).map_err(|e|e.to_string())
    }

    pub fn desktop_candidates(&self, startup: bool) -> Result<Vec<Note>,String> {
        let mut stmt = self.conn.prepare("SELECT note_id FROM closed_desktop_notes")
            .map_err(|e|e.to_string())?;
        let closed = stmt.query_map([],|row|row.get::<_,String>(0)).map_err(|e|e.to_string())?
            .collect::<Result<std::collections::HashSet<_>,_>>().map_err(|e|e.to_string())?;
        Ok(self.list_notes(false)?.into_iter()
            .filter(|n| !n.archived && (!startup || n.pinned) && !closed.contains(&n.id)).collect())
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
                    w: 390.0,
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
                    w: 375.0,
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
                    w: 385.0,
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
                w: 380.0,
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
            note.opacity = opacity.clamp(0.25, 1.0);
        }
        if let Some(font_size) = payload.font_size {
            note.font_size = font_size.clamp(12, 28);
        }
        if let Some(bounds) = payload.bounds {
            note.bounds = bounds;
        }
        if let Some(archived) = payload.archived {
            note.archived = archived;
        }
        note.updated_at = Utc::now().to_rfc3339();

        let saved = self.write_and_index_note(note, content_changed)?;
        Ok(self.present_note(saved))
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
        if let Some(note) = self.get_raw_note(id)? {
            let path = PathBuf::from(&note.file_path);
            if path.exists() {
                let _ = fs::remove_file(path);
            }
        }
        self.unlocked_passwords.remove(id);
        self.set_desktop_closed(id,false)?;
        self.conn
            .execute("DELETE FROM notes_meta WHERE id = ?1", params![id])
            .map_err(|e| e.to_string())?;
        self.conn
            .execute("DELETE FROM notes_fts WHERE note_id = ?1", params![id])
            .map_err(|e| e.to_string())?;
        self.conn
            .execute("DELETE FROM todos_index WHERE note_id = ?1", params![id])
            .map_err(|e| e.to_string())?;
        self.conn
            .execute("DELETE FROM note_revisions WHERE note_id = ?1", params![id])
            .map_err(|e| e.to_string())?;
        self.conn.execute("DELETE FROM sealed_history WHERE note_id = ?1", params![id])
            .map_err(|e| e.to_string())?;
        self.conn
            .execute("DELETE FROM reminders WHERE note_id = ?1", params![id])
            .map_err(|e| e.to_string())?;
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
        self.update_note(NoteUpdatePayload {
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
        })
    }

    /// Locks a note using Argon2id + AES-256-GCM and immediately writes ciphertext to its `.md` file.
    pub fn lock_note(&mut self, note_id: &str, password: &str) -> Result<Note, String> {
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
        let minutes = self.load_config().auto_lock_minutes;
        if minutes == 0 || self.unlocked_at.is_empty() {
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
            let _ = self.conn.execute(
                "UPDATE notes_meta SET bounds_json = ?1, edge_dock = ?2 WHERE id = ?3",
                params![&bounds_json, edge, note_id],
            );
        } else {
            let _ = self.conn.execute(
                "UPDATE notes_meta SET bounds_json = ?1 WHERE id = ?2",
                params![&bounds_json, note_id],
            );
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
        let ext_final = if clean_ext.is_empty() { "png" } else { &clean_ext };
        let filename = format!("{short}.{ext_final}");
        let full_path = self.paths.assets_dir.join(&filename);
        if !full_path.exists() {
            fs::write(&full_path, bytes)
                .map_err(|e| format!("Failed to write asset image: {e}"))?;
        }
        Ok(format!("../assets/{filename}"))
    }

    pub fn resolve_asset_abs_path(&self, rel_or_name: &str) -> PathBuf {
        let trimmed = rel_or_name
            .trim_start_matches("../assets/")
            .trim_start_matches("assets/");
        self.paths.assets_dir.join(trimmed)
    }

    pub fn create_backup_zip(&self) -> Result<BackupInfo, String> {
        let legacy: bool = self.conn.query_row(
            "SELECT EXISTS(SELECT 1 FROM note_revisions r JOIN notes_meta n ON n.id=r.note_id WHERE n.locked=1)",
            [], |r| r.get(0)).map_err(|e|e.to_string())?;
        if legacy { return Err("备份前，请逐一解锁旧版加密便签（含回收站）以保护历史版本".into()); }
        let ts = Utc::now().format("%Y%m%d-%H%M%S-%f").to_string();
        let filename = format!("bq-backup-{ts}.zip");
        let zip_path = self.paths.backups_dir.join(&filename);
        struct Cleanup(PathBuf);
        impl Drop for Cleanup {
            fn drop(&mut self) { let _ = fs::remove_file(&self.0); }
        }
        let partial = Cleanup(zip_path.with_extension("partial"));
        let snapshot = Cleanup(zip_path.with_extension("snapshot"));
        self.conn.execute("VACUUM INTO ?1", [snapshot.0.to_string_lossy().as_ref()])
            .map_err(|e|e.to_string())?;
        {
            let db = Connection::open(&snapshot.0).map_err(|e|e.to_string())?;
            db.execute_batch("PRAGMA journal_mode=DELETE; DELETE FROM clipboard_history; VACUUM;")
                .map_err(|e|e.to_string())?;
        }
        let file = fs::File::create(&partial.0)
            .map_err(|e| format!("Failed to create backup zip: {e}"))?;
        let mut zip = zip::ZipWriter::new(file);
        let options = zip::write::SimpleFileOptions::default()
            .compression_method(zip::CompressionMethod::Deflated);

        let add_dir = |zip: &mut zip::ZipWriter<fs::File>, dir: &Path, prefix: &str| -> Result<(), String> {
            for entry in fs::read_dir(dir).map_err(|e|e.to_string())? {
                let entry = entry.map_err(|e|e.to_string())?;
                let p = entry.path();
                if entry.file_type().map_err(|e|e.to_string())?.is_file() && !p.ends_with("config.json.tmp")
                    && !p.to_string_lossy().ends_with(".md.tmp") {
                    if let Some(name) = p.file_name().and_then(|s| s.to_str()) {
                        let mut data = fs::File::open(&p).map_err(|e| e.to_string())?;
                        zip.start_file(format!("{prefix}/{name}"), options)
                            .map_err(|e| e.to_string())?;
                        std::io::copy(&mut data, zip).map_err(|e| e.to_string())?;
                    }
                }
            }
            Ok(())
        };

        zip.start_file("bq.db", options).map_err(|e|e.to_string())?;
        std::io::copy(&mut fs::File::open(&snapshot.0).map_err(|e|e.to_string())?, &mut zip)
            .map_err(|e|e.to_string())?;
        add_dir(&mut zip, &self.paths.trash_dir, "trash")?;
        add_dir(&mut zip, &self.paths.fonts_dir, "fonts")?;
        add_dir(&mut zip, &self.paths.exports_dir, "exports")?;
        add_dir(&mut zip, &self.paths.notes_dir, "notes")?;
        add_dir(&mut zip, &self.paths.assets_dir, "assets")?;
        if self.paths.config_path.exists() {
            let cfg_bytes = fs::read(&self.paths.config_path).map_err(|e| e.to_string())?;
            zip.start_file("config.json", options)
                .map_err(|e| e.to_string())?;
            zip.write_all(&cfg_bytes).map_err(|e| e.to_string())?;
        }
        zip.finish().and_then(|f| Ok(f.sync_all()?)).map_err(|e| e.to_string())?;
        fs::rename(&partial.0,&zip_path).map_err(|e|e.to_string())?;

        // Retain the 10 most recent backups to keep portable folder lean.
        let mut backups = self.list_backups();
        backups.retain(|b| b.filename.starts_with("bq-backup-"));
        if backups.len() > 10 {
            for old in backups.drain(10..) {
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
                        let next = fire_dt + Duration::days(1);
                        rem.fire_at = next.to_rfc3339();
                    }
                    "weekdays" => {
                        let mut next = fire_dt + Duration::days(1);
                        while matches!(next.weekday(), chrono::Weekday::Sat | chrono::Weekday::Sun)
                        {
                            next += Duration::days(1);
                        }
                        rem.fire_at = next.to_rfc3339();
                    }
                    "weekly" => {
                        let next = fire_dt + Duration::days(7);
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
        Ok(Some(ClipboardItem {
            id,
            kind: "text".into(),
            content: text.to_string(),
            preview,
            asset_path: None,
            pinned: false,
            created_at: now,
        }))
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
        Ok(Some(ClipboardItem {
            id,
            kind: "image".into(),
            content: md_img,
            preview: "[图片剪贴板]".into(),
            asset_path: Some(rel),
            pinned: false,
            created_at: now,
        }))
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

        note.file_path = desired_path.to_string_lossy().to_string();

        let markdown_raw = serialize_note_markdown(&note)?;
        let hash = content_hash(&markdown_raw);

        // Atomic write via temporary sibling file
        let tmp_path = desired_path.with_extension("md.tmp");
        fs::File::create(&tmp_path).and_then(|mut f| {
            f.write_all(markdown_raw.as_bytes())?;
            f.sync_all()
        }).and_then(|_| fs::rename(&tmp_path, &desired_path))
            .map_err(|e| format!("保存便签失败，原文件已保留: {e}"))?;
        if let Some(prev) = old_path {
            if prev != desired_path && prev.exists()
                && !prev.to_string_lossy().eq_ignore_ascii_case(&note.file_path)
                && prev.parent() == Some(dir.as_path()) {
                fs::remove_file(&prev).map_err(|e| format!("新文件已写入，旧文件清理失败: {e}"))?;
                self.known_hashes.remove(&prev.to_string_lossy().to_string());
            }
        }
        self.known_hashes.insert(note.file_path.clone(), hash.clone());
        self.upsert_note_in_db(&note, &hash)?;

        if record_revision && !note.locked {
            self.maybe_record_revision(&note)?;
        }
        Ok(note)
    }

    fn upsert_note_in_db(&self, note: &Note, hash: &str) -> Result<(), String> {
        let tags_json = serde_json::to_string(&note.tags).unwrap_or_else(|_| "[]".into());
        let bounds_json = serde_json::to_string(&note.bounds).unwrap_or_else(|_| "{}".into());

        self.conn
            .execute(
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
                    note.opacity,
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
        let _ = self
            .conn
            .execute("DELETE FROM notes_fts WHERE note_id = ?1", params![&note.id]);
        if !note.deleted {
            let fts_body = if note.locked { "" } else { note.content.as_str() };
            let tags_joined = note.tags.join(" ");
            let _ = self.conn.execute(
                "INSERT INTO notes_fts (note_id, title, tags, content) VALUES (?1, ?2, ?3, ?4)",
                params![&note.id, &note.title, &tags_joined, fts_body],
            );
        }

        // Rebuild todos_index for this note
        let _ = self
            .conn
            .execute("DELETE FROM todos_index WHERE note_id = ?1", params![&note.id]);
        if !note.deleted && !note.locked {
            let mut present = note.clone();
            present.is_unlocked = true;
            for todo in extract_todos(&present) {
                let _ = self.conn.execute(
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
                );
            }
        }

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
}

#[cfg(test)]
mod tests {
    use super::*;
    use tempfile::tempdir;

    #[test]
    fn welcome_and_closed_windows_stay_in_hub() {
        let dir = tempdir().unwrap();
        let open = || StorageEngine::open(Some(dir.path().to_path_buf())).unwrap();
        let mut db = open();
        assert_eq!(db.list_notes(false).unwrap().len(),3);
        assert!(db.desktop_candidates(false).unwrap().is_empty());
        // Reproduce a 0.3.5 database with the original pinned welcome note.
        let mut welcome = db.list_notes(false).unwrap().into_iter().find(|n|n.title.contains("欢迎使用")).unwrap();
        welcome.pinned = true;
        db.write_and_index_note(welcome.clone(),false).unwrap();
        db.conn.execute_batch("DROP TABLE closed_desktop_notes").unwrap();
        drop(db);
        let mut db = open();
        assert!(db.desktop_candidates(true).unwrap().is_empty());
        assert!(db.desktop_candidates(false).unwrap().is_empty());
        assert_eq!(db.get_note(&welcome.id).unwrap().unwrap().content,welcome.content);
        let mut personal = db.create_note(None, Some("我的记录".into()),Some("保留正文".into())).unwrap();
        personal.pinned = true;
        db.write_and_index_note(personal.clone(),false).unwrap();
        assert_eq!(db.desktop_candidates(true).unwrap().len(),1);
        db.set_desktop_closed(&personal.id,true).unwrap();
        drop(db);
        let mut db = open();
        assert!(db.desktop_candidates(false).unwrap().is_empty());
        assert!(db.desktop_candidates(true).unwrap().is_empty());
        db.set_desktop_closed(&personal.id,false).unwrap();
        assert_eq!(db.desktop_candidates(true).unwrap()[0].id,personal.id);
        for note in db.list_notes(false).unwrap() { db.permanent_delete_note(&note.id).unwrap(); }
        drop(db);
        assert!(open().list_notes(false).unwrap().is_empty());
    }

    #[test]
    fn hybrid_storage_full_lifecycle() {
        let tmp = tempdir().unwrap();
        let mut engine = StorageEngine::open(Some(tmp.path().to_path_buf())).unwrap();

        // Starter notes seeded
        let notes = engine.list_notes(false).unwrap();
        assert_eq!(notes.len(), 3);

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

        // Restoring a previous body creates a new revision of its own.
        let after_restore = engine.list_revisions(&created.id).unwrap();
        assert_eq!(after_restore.len(), revs.len()+1);
        let expected_history = serde_json::to_value(after_restore).unwrap();

        // Encrypt / unlock / remove lock
        let locked = engine.lock_note(&created.id, "ink-2026").unwrap();
        assert!(locked.locked);
        assert!(!locked.is_unlocked);
        assert!(engine.list_revisions(&created.id).is_err());
        assert!(engine.restore_revision(&created.id, oldest.id).is_err());
        assert!(engine.plain_history(&created.id).unwrap().is_empty());
        let disk_locked = fs::read_to_string(&locked.file_path).unwrap();
        assert!(disk_locked.contains("BQ-ENCRYPTED-V1"));
        assert!(!disk_locked.contains("采菊东篱下"));

        assert!(engine.unlock_note(&created.id, "bad").is_err());
        let unlocked = engine.unlock_note(&created.id, "ink-2026").unwrap();
        assert!(unlocked.is_unlocked);
        assert!(unlocked.content.contains("采菊东篱下"));

        // Backup zip creation
        let backup = engine.create_backup_zip().unwrap();
        assert!(Path::new(&backup.path).exists());
        assert!(backup.size_bytes > 0);
        let mut zip = zip::ZipArchive::new(fs::File::open(backup.path).unwrap()).unwrap();
        let snapshot = tmp.path().join("restored.db");
        std::io::copy(&mut zip.by_name("bq.db").unwrap(), &mut fs::File::create(&snapshot).unwrap()).unwrap();
        let db = Connection::open(snapshot).unwrap();
        let check: String = db.query_row("PRAGMA integrity_check",[],|r|r.get(0)).unwrap();
        assert_eq!(check,"ok");
        let encrypted: String = db.query_row("SELECT payload FROM sealed_history WHERE note_id=?1",
            [&created.id],|r|r.get(0)).unwrap();
        assert!(is_encrypted_block(&encrypted));
        assert_eq!(serde_json::to_value(engine.list_revisions(&created.id).unwrap()).unwrap(), expected_history);
        engine.remove_note_lock(&created.id,"ink-2026").unwrap();
        assert_eq!(serde_json::to_value(engine.list_revisions(&created.id).unwrap()).unwrap(), expected_history);
        let mut renamed = engine.get_raw_note(&created.id).unwrap().unwrap();
        renamed.title = "模拟写入失败".into();
        let blocked = engine.paths.notes_dir.join(safe_note_filename(&renamed.title,&renamed.id)).with_extension("md.tmp");
        fs::create_dir(&blocked).unwrap();
        assert!(engine.write_and_index_note(renamed,false).is_err());
        assert!(Path::new(&created.file_path).exists());

        // Soft delete & restore
        engine.soft_delete_note(&created.id).unwrap();
        assert!(engine.list_notes(false).unwrap().iter().all(|n| n.id != created.id));
        engine.restore_note(&created.id).unwrap();
        assert!(engine.list_notes(false).unwrap().iter().any(|n| n.id == created.id));
    }
}
