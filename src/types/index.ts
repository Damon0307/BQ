export type SkinId =
  | "classic-paper"
  | "minimal-light"
  | "midnight-dark"
  | "jiangnan" | "bamboo" | "changan"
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
  appearance?: Record<string,string>;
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
  break_reminder_enabled?: boolean;
  prevent_sleep?: boolean;
  auto_start: boolean;
  clipboard_monitor_enabled: boolean;
  clipboard_max_items: number;
  auto_backup_enabled: boolean;
  auto_lock_minutes: number;
  acrylic_enabled: boolean;
  shortcuts: ShortcutConfig;
  portable_dir: string;
  custom_fonts: CustomFontInfo[];
  welcome_unpinned_v1?: boolean;
  hub_window?: HubWindowState | null;
  market?: MarketConfig;
}

export interface HubWindowState {
  x: number;
  y: number;
  w: number;
  h: number;
  maximized: boolean;
  monitor_name?: string | null;
  monitor_x?: number | null;
  monitor_y?: number | null;
}

export interface RecoveryDraft {
  note_id: string;
  title: string;
  content: string;
  base_updated_at: string;
  saved_at: string;
}

export type MarketSourceMode = "auto" | "tencent" | "sina" | "eastmoney";
export type MarketColorScheme = "soft-cn" | "mono" | "soft-us";
export type MarketSortMode =
  | "default"
  | "change_pct_desc"
  | "change_pct_asc"
  | "turnover_desc"
  | "turnover_asc";
export type MarketChartScaleMode = "auto" | "symmetric" | "limit";
export type PriceAlertCondition =
  | "price_gte"
  | "price_lte"
  | "change_pct_gte"
  | "change_pct_lte";
export type PriceAlertRepeatMode = "once" | "daily" | "cooldown";

export interface MarketConfig {
  source_mode: MarketSourceMode | string;
  refresh_interval_secs: number;
  trading_hours_only: boolean;
  color_scheme: MarketColorScheme | string;
  sort_mode?: MarketSortMode | string;
  chart_scale_mode?: MarketChartScaleMode | string;
}

export interface WatchStock {
  symbol: string;
  name: string;
  pinned: boolean;
  hidden?: boolean;
  sort_order: number;
  created_at: string;
}

export interface IntradayPoint {
  time: string;
  price: number;
  avg_price?: number | null;
  volume?: number | null;
}

export interface StockIntraday {
  symbol: string;
  prev_close: number;
  trade_date: string;
  points: IntradayPoint[];
  source: string;
  fetched_at: string;
}

export interface StockQuote {
  symbol: string;
  name: string;
  price: number;
  prev_close: number;
  open: number;
  high: number;
  low: number;
  change: number;
  change_pct: number;
  volume: number;
  turnover: number;
  turnover_rate?: number | null;
  volume_ratio?: number | null;
  updated_at: string;
  source: string;
}

export interface QuoteSourceHealth {
  id: string;
  label: string;
  ok: boolean;
  latency_ms?: number | null;
  last_checked_at?: string | null;
  last_error?: string | null;
}

export interface PriceAlert {
  id: string;
  symbol: string;
  stock_name: string;
  condition: PriceAlertCondition | string;
  threshold: number;
  repeat_mode: PriceAlertRepeatMode | string;
  cooldown_minutes: number;
  note: string;
  write_to_note: boolean;
  enabled: boolean;
  last_triggered_at?: string | null;
  last_triggered_price?: number | null;
  created_at: string;
}

export interface PriceAlertPayload {
  id?: string;
  symbol: string;
  stock_name: string;
  condition: PriceAlertCondition | string;
  threshold: number;
  repeat_mode: PriceAlertRepeatMode | string;
  cooldown_minutes: number;
  note: string;
  write_to_note: boolean;
  enabled: boolean;
}

export interface PriceAlertLog {
  id: number;
  alert_id: string;
  symbol: string;
  stock_name: string;
  condition: PriceAlertCondition | string;
  threshold: number;
  triggered_price: number;
  triggered_change_pct: number;
  note: string;
  read: boolean;
  triggered_at: string;
}

export interface StockSearchResult {
  symbol: string;
  code: string;
  name: string;
  market: string;
}

export interface MarketSnapshot {
  watchlist: WatchStock[];
  quotes: StockQuote[];
  alerts: PriceAlert[];
  alert_logs: PriceAlertLog[];
  config: MarketConfig;
  active_source?: string | null;
  last_refresh_at?: string | null;
  last_error?: string | null;
  is_trading_time: boolean;
  source_health: QuoteSourceHealth[];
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
