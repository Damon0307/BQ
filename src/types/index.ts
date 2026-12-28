export type SkinId =
  | "classic-paper"
  | "minimal-light"
  | "midnight-dark"
  | "tibet-snow";

export type PaperColor = "celadon" | "yellow" | "mint" | "sakura" | "sky" | "ivory";
export type CeladonWatermark = "smoke" | "bridge" | "rice" | "none";
export type InkVariant = "glacier" | "sunrise" | "starry" | "day" | "night" | "xuan" | "songyan";
export type InkWatermark = "peaks" | "lake" | "flags" | "none" | "leaf" | "cup" | "mountain" | "bamboo" | "plum";
export type InkFontStyle = "kai" | "song" | "sans";
export type UiScale = "compact" | "comfortable" | "large";
export type EdgeDock = "none" | "top" | "left" | "right";
export type RepeatRule = "none" | "daily" | "weekdays" | "weekly";

export interface NoteBounds {
  x: number;
  y: number;
  w: number;
  h: number;
}

export interface Note {
  id: string;
  title: string;
  content: string;
  skin: SkinId;
  paper_color: PaperColor | string;
  celadon_watermark: CeladonWatermark | string;
  ink_variant: InkVariant | string;
  ink_watermark: InkWatermark | string;
  workspace: string;
  tags: string[];
  pinned: boolean;
  locked: boolean;
  is_unlocked: boolean;
  collapsed: boolean;
  click_through: boolean;
  edge_dock: EdgeDock | string;
  opacity: number;
  font_size: number;
  bounds: NoteBounds;
  archived: boolean;
  deleted: boolean;
  file_path: string;
  created_at: string;
  updated_at: string;
}

export interface NoteUpdatePayload {
  id: string;
  title?: string;
  content?: string;
  skin?: SkinId;
  paper_color?: string;
  celadon_watermark?: string;
  ink_variant?: string;
  ink_watermark?: string;
  workspace?: string;
  tags?: string[];
  pinned?: boolean;
  collapsed?: boolean;
  click_through?: boolean;
  edge_dock?: string;
  opacity?: number;
  font_size?: number;
  bounds?: NoteBounds;
  archived?: boolean;
}

export interface NoteRevision {
  id: number;
  note_id: string;
  title: string;
  content: string;
  created_at: string;
}

export interface TodoItem {
  note_id: string;
  note_title: string;
  line_number: number;
  text: string;
  checked: boolean;
  skin: SkinId;
  updated_at: string;
}

export interface Reminder {
  id: string;
  note_id: string;
  note_title: string;
  fire_at: string;
  repeat_rule: RepeatRule | string;
  enabled: boolean;
  last_fired_at?: string | null;
}

export interface ClipboardItem {
  id: string;
  kind: "text" | "image" | string;
  content: string;
  preview: string;
  asset_path?: string | null;
  pinned: boolean;
  created_at: string;
}

export interface ShortcutConfig {
  new_note: string;
  toggle_all: string;
  quick_search: string;
  quick_capture: string;
  boss_key: string;
  capture_pin: string;
  clipboard_panel: string;
  unlock_click_through: string;
}

export interface CustomFontInfo {
  family: string;
  path: string;
}

export interface AppConfig {
  watchlist?: import("../lib/market").Watch[];
  default_skin: SkinId;
  default_paper_color: string;
  default_celadon_watermark: string;
  default_ink_variant: string;
  default_ink_watermark: string;
  ink_font_style: InkFontStyle | string;
  default_font_size?: number;
  ui_scale?: UiScale | string;
  seal_char: string;
  show_lunar_calendar: boolean;
  workspaces: string[];
  active_workspace: string;
  auto_start: boolean;
  clipboard_monitor_enabled: boolean;
  clipboard_max_items: number;
  auto_backup_enabled: boolean;
  auto_lock_minutes: number;
  acrylic_enabled: boolean;
  shortcuts: ShortcutConfig;
  portable_dir: string;
  custom_fonts: CustomFontInfo[];
}

export interface BackupInfo {
  filename: string;
  path: string;
  size_bytes: number;
  created_at: string;
}

export interface ScreenCaptureResult {
  image_base64: string;
  width: number;
  height: number;
  origin_x: number;
  origin_y: number;
}
