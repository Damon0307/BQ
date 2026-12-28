use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "kebab-case")]
pub enum SkinId {
    ClassicPaper,
    MinimalLight,
    MidnightDark,
    #[serde(alias = "warm-tea", alias = "ink-wash")]
    TibetSnow,
}

impl Default for SkinId {
    fn default() -> Self {
        Self::ClassicPaper
    }
}

impl SkinId {
    pub fn as_str(&self) -> &'static str {
        match self {
            Self::ClassicPaper => "classic-paper",
            Self::MinimalLight => "minimal-light",
            Self::MidnightDark => "midnight-dark",
            Self::TibetSnow => "tibet-snow",
        }
    }

    pub fn from_str_lossy(s: &str) -> Self {
        match s {
            "classic-paper" => Self::ClassicPaper,
            "minimal-light" => Self::MinimalLight,
            "midnight-dark" => Self::MidnightDark,
            "tibet-snow" | "warm-tea" | "ink-wash" => Self::TibetSnow,
            _ => Self::ClassicPaper,
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
pub struct NoteBounds {
    pub x: f64,
    pub y: f64,
    pub w: f64,
    pub h: f64,
}

impl Default for NoteBounds {
    fn default() -> Self {
        Self {
            x: 160.0,
            y: 120.0,
            w: 380.0,
            h: 440.0,
        }
    }
}

fn default_font_size() -> u16 {
    16
}
fn default_ui_scale() -> String {
    "comfortable".into()
}
fn default_celadon_watermark() -> String {
    "smoke".into()
}
fn default_workspace() -> String {
    "默认".into()
}
fn default_seal_char() -> String {
    "钉".into()
}
fn default_true() -> bool {
    true
}
fn default_workspaces() -> Vec<String> {
    vec!["默认".into(), "工作".into(), "生活".into(), "灵感".into()]
}
fn default_active_workspace() -> String {
    "全部".into()
}
fn default_quick_capture_shortcut() -> String {
    "Alt+Shift+Space".into()
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Note {
    pub id: String,
    pub title: String,
    pub content: String,
    pub skin: SkinId,
    /// For classic-paper (青瓦炊烟): celadon | mint | sky | ivory | sakura
    pub paper_color: String,
    /// For classic-paper (青瓦炊烟): smoke | bridge | rice | none
    #[serde(default = "default_celadon_watermark")]
    pub celadon_watermark: String,
    /// For ink-wash: xuan (day) | songyan (night)
    pub ink_variant: String,
    /// For ink-wash: mountain | bamboo | plum | none
    pub ink_watermark: String,
    /// Workspace/scene group name (e.g. 默认 / 工作 / 生活 / 灵感)
    #[serde(default = "default_workspace")]
    pub workspace: String,
    pub tags: Vec<String>,
    pub pinned: bool,
    pub locked: bool,
    #[serde(default)]
    pub is_unlocked: bool,
    pub collapsed: bool,
    pub click_through: bool,
    /// none | top | left | right
    pub edge_dock: String,
    pub opacity: f64,
    #[serde(default = "default_font_size")]
    pub font_size: u16,
    pub bounds: NoteBounds,
    pub archived: bool,
    pub deleted: bool,
    #[serde(default)]
    pub file_path: String,
    pub created_at: String,
    pub updated_at: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct NoteUpdatePayload {
    pub id: String,
    pub title: Option<String>,
    pub content: Option<String>,
    pub skin: Option<SkinId>,
    pub paper_color: Option<String>,
    pub celadon_watermark: Option<String>,
    pub ink_variant: Option<String>,
    pub ink_watermark: Option<String>,
    pub workspace: Option<String>,
    pub tags: Option<Vec<String>>,
    pub pinned: Option<bool>,
    pub collapsed: Option<bool>,
    pub click_through: Option<bool>,
    pub edge_dock: Option<String>,
    pub opacity: Option<f64>,
    pub font_size: Option<u16>,
    pub bounds: Option<NoteBounds>,
    pub archived: Option<bool>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct NoteRevision {
    pub id: i64,
    pub note_id: String,
    pub title: String,
    pub content: String,
    pub created_at: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct TodoItem {
    pub note_id: String,
    pub note_title: String,
    pub line_number: usize,
    pub text: String,
    pub checked: bool,
    pub skin: SkinId,
    pub updated_at: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Reminder {
    pub id: String,
    pub note_id: String,
    pub note_title: String,
    /// RFC3339 timestamp
    pub fire_at: String,
    /// none | daily | weekdays | weekly
    pub repeat_rule: String,
    pub enabled: bool,
    pub last_fired_at: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ClipboardItem {
    pub id: String,
    /// text | image
    pub kind: String,
    pub content: String,
    pub preview: String,
    pub asset_path: Option<String>,
    pub pinned: bool,
    pub created_at: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ShortcutConfig {
    pub new_note: String,
    pub toggle_all: String,
    pub quick_search: String,
    #[serde(default = "default_quick_capture_shortcut")]
    pub quick_capture: String,
    pub boss_key: String,
    pub capture_pin: String,
    pub clipboard_panel: String,
    pub unlock_click_through: String,
}

impl Default for ShortcutConfig {
    fn default() -> Self {
        Self {
            new_note: "Alt+Shift+N".into(),
            toggle_all: "Alt+Shift+S".into(),
            quick_search: "Alt+Shift+F".into(),
            quick_capture: default_quick_capture_shortcut(),
            boss_key: "Alt+Shift+Q".into(),
            capture_pin: "Alt+Shift+A".into(),
            clipboard_panel: "Alt+Shift+V".into(),
            unlock_click_through: "Alt+Shift+T".into(),
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct AppConfig {
    #[serde(default)]
    pub watchlist: Vec<WatchEntry>,
    pub default_skin: SkinId,
    pub default_paper_color: String,
    #[serde(default = "default_celadon_watermark")]
    pub default_celadon_watermark: String,
    pub default_ink_variant: String,
    pub default_ink_watermark: String,
    /// kai | song | sans
    pub ink_font_style: String,
    /// Default body font size (px) for newly created notes (12..28, default 16)
    #[serde(default = "default_font_size")]
    pub default_font_size: u16,
    /// Global UI typography scale: compact | comfortable | large
    #[serde(default = "default_ui_scale")]
    pub ui_scale: String,
    /// Custom character engraved on the pin seal badge (default: 钉)
    #[serde(default = "default_seal_char")]
    pub seal_char: String,
    /// Display local offline Lunar date & 24 Solar Terms
    #[serde(default = "default_true")]
    pub show_lunar_calendar: bool,
    #[serde(default = "default_workspaces")]
    pub workspaces: Vec<String>,
    #[serde(default = "default_active_workspace")]
    pub active_workspace: String,
    pub auto_start: bool,
    pub clipboard_monitor_enabled: bool,
    pub clipboard_max_items: usize,
    pub auto_backup_enabled: bool,
    pub auto_lock_minutes: u32,
    pub acrylic_enabled: bool,
    pub shortcuts: ShortcutConfig,
    #[serde(default)]
    pub portable_dir: String,
    #[serde(default)]
    pub custom_fonts: Vec<CustomFontInfo>,
}

impl Default for AppConfig {
    fn default() -> Self {
        Self {
            watchlist: Vec::new(),
            default_skin: SkinId::ClassicPaper,
            default_paper_color: "celadon".into(),
            default_celadon_watermark: default_celadon_watermark(),
            default_ink_variant: "glacier".into(),
            default_ink_watermark: "peaks".into(),
            ink_font_style: "sans".into(),
            default_font_size: default_font_size(),
            ui_scale: default_ui_scale(),
            seal_char: default_seal_char(),
            show_lunar_calendar: true,
            workspaces: default_workspaces(),
            active_workspace: default_active_workspace(),
            auto_start: false,
            clipboard_monitor_enabled: false,
            clipboard_max_items: 100,
            auto_backup_enabled: true,
            auto_lock_minutes: 15,
            acrylic_enabled: false,
            shortcuts: ShortcutConfig::default(),
            portable_dir: String::new(),
            custom_fonts: Vec::new(),
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct CustomFontInfo {
    pub family: String,
    pub path: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct BackupInfo {
    pub filename: String,
    pub path: String,
    pub size_bytes: u64,
    pub created_at: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ScreenCaptureResult {
    pub image_base64: String,
    pub width: u32,
    pub height: u32,
    pub origin_x: i32,
    pub origin_y: i32,
}

#[derive(Debug, Clone, serde::Serialize, serde::Deserialize)]
pub struct WatchEntry {
    pub symbol: String,
    pub upper: Option<f64>,
    pub lower: Option<f64>,
}
