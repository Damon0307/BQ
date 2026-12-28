use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "kebab-case")]
pub enum SkinId {
    ClassicPaper,
    MinimalLight,
    MidnightDark,
    InkWash,
}

impl Default for SkinId {
    fn default() -> Self {
        Self::InkWash
    }
}

impl SkinId {
    pub fn as_str(&self) -> &'static str {
        match self {
            Self::ClassicPaper => "classic-paper",
            Self::MinimalLight => "minimal-light",
            Self::MidnightDark => "midnight-dark",
            Self::InkWash => "ink-wash",
        }
    }

    pub fn from_str_lossy(s: &str) -> Self {
        match s {
            "classic-paper" => Self::ClassicPaper,
            "minimal-light" => Self::MinimalLight,
            "midnight-dark" => Self::MidnightDark,
            "ink-wash" => Self::InkWash,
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
            w: 340.0,
            h: 400.0,
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Note {
    pub id: String,
    pub title: String,
    pub content: String,
    pub skin: SkinId,
    /// For classic-paper: yellow | mint | sakura | sky | ivory
    pub paper_color: String,
    /// For ink-wash: xuan (day) | songyan (night)
    pub ink_variant: String,
    /// For ink-wash: mountain | bamboo | plum | none
    pub ink_watermark: String,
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

fn default_font_size() -> u16 {
    14
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct NoteUpdatePayload {
    pub id: String,
    pub title: Option<String>,
    pub content: Option<String>,
    pub skin: Option<SkinId>,
    pub paper_color: Option<String>,
    pub ink_variant: Option<String>,
    pub ink_watermark: Option<String>,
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
            boss_key: "Alt+Shift+Q".into(),
            capture_pin: "Alt+Shift+A".into(),
            clipboard_panel: "Alt+Shift+V".into(),
            unlock_click_through: "Alt+Shift+T".into(),
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct AppConfig {
    pub default_skin: SkinId,
    pub default_paper_color: String,
    pub default_ink_variant: String,
    pub default_ink_watermark: String,
    /// kai | song | sans
    pub ink_font_style: String,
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
            default_skin: SkinId::InkWash,
            default_paper_color: "celadon".into(),
            default_ink_variant: "xuan".into(),
            default_ink_watermark: "mountain".into(),
            ink_font_style: "kai".into(),
            auto_start: false,
            clipboard_monitor_enabled: true,
            clipboard_max_items: 100,
            auto_backup_enabled: true,
            auto_lock_minutes: 15,
            acrylic_enabled: true,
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
