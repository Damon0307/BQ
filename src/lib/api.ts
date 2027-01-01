import { invoke } from "@tauri-apps/api/core";
import { getCurrentWindow } from "@tauri-apps/api/window";
import {
  AppConfig,
  BackupInfo,
  ClipboardItem,
  HubWindowState,
  IntradayPoint,
  MarketConfig,
  MarketSnapshot,
  Note,
  NoteRevision,
  NoteUpdatePayload,
  PriceAlert,
  PriceAlertLog,
  PriceAlertPayload,
  QuoteSourceHealth,
  RecoveryDraft,
  Reminder,
  ScreenCaptureResult,
  SkinId,
  StockIntraday,
  StockQuote,
  StockSearchResult,
  TodoItem,
  WatchStock,
} from "../types";
import { extractTodosClient, toggleTodoLineClient } from "./markdown";

export function isTauriRuntime(): boolean {
  return typeof window !== "undefined" && "__TAURI_INTERNALS__" in window;
}

/**
 * Tauri v2 commands reject with plain strings (Result<T, String>) rather than Error instances.
 * Extracts the real backend message so error toasts show the actionable cause (wrong password,
 * file locked, shortcut conflict) instead of a generic fallback.
 */
export function errorMessage(err: unknown, fallback: string): string {
  if (typeof err === "string" && err.trim()) return err;
  if (err instanceof Error && err.message.trim()) return err.message;
  if (err && typeof err === "object" && "message" in err) {
    const m = (err as { message?: unknown }).message;
    if (typeof m === "string" && m.trim()) return m;
  }
  return fallback;
}

// ---- Browser Demo / Fallback Storage (for UI preview outside Windows Tauri) ----
const MOCK_STORAGE_KEY = "bq_portable_preview_v1";
const MOCK_DRAFTS_KEY = "bq_recovery_drafts_v1";

function loadMockDrafts(): Record<string, RecoveryDraft> {
  try {
    const raw = localStorage.getItem(MOCK_DRAFTS_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === "object" ? (parsed as Record<string, RecoveryDraft>) : {};
  } catch {
    return {};
  }
}

function saveMockDrafts(drafts: Record<string, RecoveryDraft>) {
  try {
    localStorage.setItem(MOCK_DRAFTS_KEY, JSON.stringify(drafts));
  } catch {
    // ignore storage quota errors
  }
}

function clearMockDraft(noteId: string) {
  const drafts = loadMockDrafts();
  if (noteId in drafts) {
    delete drafts[noteId];
    saveMockDrafts(drafts);
  }
}

interface MockState {
  notes: Note[];
  revisions: NoteRevision[];
  reminders: Reminder[];
  clipboard: ClipboardItem[];
  backups: BackupInfo[];
  passwords: Record<string, string>;
  assets: Record<string, string>;
  config: AppConfig;
  watchlist?: WatchStock[];
  quotes?: StockQuote[];
  priceAlerts?: PriceAlert[];
  priceAlertLogs?: PriceAlertLog[];
  activeSource?: string;
  lastMarketRefreshAt?: string;
  sourceHealth?: QuoteSourceHealth[];
}

const DEFAULT_MARKET_CONFIG: MarketConfig = {
  source_mode: "auto",
  refresh_interval_secs: 10,
  trading_hours_only: true,
  color_scheme: "soft-cn",
  sort_mode: "default",
  chart_scale_mode: "auto",
};

function buildMockStockIntraday(q: StockQuote): StockIntraday {
  const isIndex =
    q.symbol.toLowerCase().startsWith("sh000") ||
    q.symbol.toLowerCase().startsWith("sz399");
  let seed = 0;
  for (let i = 0; i < q.symbol.length; i++) {
    seed = (seed * 31 + q.symbol.charCodeAt(i)) >>> 0;
  }
  const open = q.open > 0 ? q.open : q.prev_close;
  const target = q.price > 0 ? q.price : q.prev_close;
  const high = Math.max(q.high, open, target);
  const low = Math.min(q.low > 0 ? q.low : Math.min(open, target), open, target);
  const amp = Math.max(high - low, q.prev_close * 0.004, 0.05);
  const count = 180;
  const points: IntradayPoint[] = [];
  let sumPrice = 0;
  let prevPrice = open;
  const avgMinVol = Math.max(80, (q.volume > 0 ? q.volume : 180000) / count);

  for (let i = 0; i < count; i++) {
    const t = i / (count - 1);
    const totalMins = i <= 120 ? 9 * 60 + 30 + i : 13 * 60 + (i - 121);
    const hh = String(Math.floor(totalMins / 60)).padStart(2, "0");
    const mm = String(totalMins % 60).padStart(2, "0");
    const base = open + (target - open) * t;
    const wave1 = Math.sin(t * Math.PI * (2.5 + (seed % 3)) + (seed % 7)) * amp * 0.32;
    const wave2 = Math.sin(t * Math.PI * (8 + (seed % 5)) + (seed % 11)) * amp * 0.14;
    const envelope = Math.sin(t * Math.PI);
    let price = base + (wave1 + wave2) * envelope;
    if (i === 0) price = open;
    if (i === count - 1) price = target;
    price = Math.max(low, Math.min(high, Number(price.toFixed(2))));
    sumPrice += price;
    // Realistic U-shaped A-share intraday volume with spikes on sharper price moves
    const uShape = 1.45 - 0.85 * Math.sin(t * Math.PI) + (i < 12 ? 0.65 : 0) + (i > count - 12 ? 0.45 : 0);
    const moveBoost = 1 + Math.min(2.2, (Math.abs(price - prevPrice) / Math.max(amp, 0.01)) * 6.5);
    const jitter = 0.65 + (((seed + i * 73) % 100) / 100) * 0.7;
    const volume = Math.max(10, Math.round(avgMinVol * uShape * moveBoost * jitter * 0.55));
    prevPrice = price;
    points.push({
      time: `${hh}:${mm}`,
      price,
      avg_price: isIndex ? null : Number((sumPrice / (i + 1)).toFixed(2)),
      volume,
    });
  }

  return {
    symbol: q.symbol,
    prev_close: q.prev_close,
    trade_date: new Date().toISOString().slice(0, 10),
    points,
    source: "tencent",
    fetched_at: new Date().toISOString(),
  };
}

const MOCK_POPULAR_A_SHARES: StockSearchResult[] = [
  { symbol: "sh000001", code: "000001", name: "上证指数", market: "沪" },
  { symbol: "sz399001", code: "399001", name: "深证成指", market: "深" },
  { symbol: "sz399006", code: "399006", name: "创业板指", market: "深" },
  { symbol: "sh600519", code: "600519", name: "贵州茅台", market: "沪" },
  { symbol: "sz300750", code: "300750", name: "宁德时代", market: "深" },
  { symbol: "sh601318", code: "601318", name: "中国平安", market: "沪" },
  { symbol: "sh600036", code: "600036", name: "招商银行", market: "沪" },
  { symbol: "sz000858", code: "000858", name: "五粮液", market: "深" },
  { symbol: "sz002594", code: "002594", name: "比亚迪", market: "深" },
  { symbol: "sh600900", code: "600900", name: "长江电力", market: "沪" },
  { symbol: "sh510300", code: "510300", name: "沪深300ETF", market: "沪" },
];

function seedMockMarket(st: MockState) {
  const now = new Date().toISOString();
  if (!st.config.market) {
    st.config.market = { ...DEFAULT_MARKET_CONFIG };
  }
  if (!st.watchlist) {
    st.watchlist = [
      { symbol: "sh000001", name: "上证指数", pinned: true, hidden: false, sort_order: 1, created_at: now },
      { symbol: "sh600519", name: "贵州茅台", pinned: false, hidden: false, sort_order: 2, created_at: now },
      { symbol: "sz300750", name: "宁德时代", pinned: false, hidden: false, sort_order: 3, created_at: now },
    ];
  }
  if (!st.quotes) {
    st.quotes = [
      {
        symbol: "sh000001",
        name: "上证指数",
        price: 3386.42,
        prev_close: 3369.18,
        open: 3371.05,
        high: 3392.1,
        low: 3365.8,
        change: 17.24,
        change_pct: 0.51,
        volume: 3824100,
        turnover: 45218000,
        turnover_rate: null,
        volume_ratio: null,
        updated_at: now,
        source: "tencent",
      },
      {
        symbol: "sh600519",
        name: "贵州茅台",
        price: 1528.6,
        prev_close: 1515.0,
        open: 1518.0,
        high: 1536.0,
        low: 1511.2,
        change: 13.6,
        change_pct: 0.9,
        volume: 28420,
        turnover: 432600,
        turnover_rate: 0.23,
        volume_ratio: 1.18,
        updated_at: now,
        source: "tencent",
      },
      {
        symbol: "sz300750",
        name: "宁德时代",
        price: 264.15,
        prev_close: 268.3,
        open: 267.0,
        high: 269.5,
        low: 262.8,
        change: -4.15,
        change_pct: -1.55,
        volume: 215600,
        turnover: 571800,
        turnover_rate: 0.96,
        volume_ratio: 1.42,
        updated_at: now,
        source: "tencent",
      },
    ];
  }
  if (!st.priceAlerts) {
    st.priceAlerts = [
      {
        id: "demo-alert-maotai",
        symbol: "sh600519",
        stock_name: "贵州茅台",
        condition: "price_gte",
        threshold: 1550,
        repeat_mode: "once",
        cooldown_minutes: 30,
        note: "关注突破压力位量能",
        write_to_note: false,
        enabled: true,
        last_triggered_at: null,
        last_triggered_price: null,
        created_at: now,
      },
    ];
  }
  if (!st.priceAlertLogs) st.priceAlertLogs = [];
  if (!st.activeSource) st.activeSource = "tencent";
  if (!st.lastMarketRefreshAt) st.lastMarketRefreshAt = now;
  if (!st.sourceHealth) {
    st.sourceHealth = [
      { id: "tencent", label: "腾讯财经", ok: true, latency_ms: 82, last_checked_at: now, last_error: null },
      { id: "sina", label: "新浪财经", ok: true, latency_ms: 118, last_checked_at: now, last_error: null },
      { id: "eastmoney", label: "东方财富", ok: true, latency_ms: 145, last_checked_at: now, last_error: null },
    ];
  }
}

function normalizeMockAShare(input: string): string {
  const raw = input.trim().toLowerCase();
  const stripped = raw
    .replace(/\.(sh|ss|sz|bj)$/, "")
    .replace(/^(sh|sz|bj)/, "");
  if (!/^\d{6}$/.test(stripped)) {
    throw new Error(`无法识别的 A 股代码：${input}`);
  }
  if (raw.startsWith("sh") || raw.endsWith(".sh") || raw.endsWith(".ss")) return `sh${stripped}`;
  if (raw.startsWith("sz") || raw.endsWith(".sz")) return `sz${stripped}`;
  if (raw.startsWith("bj") || raw.endsWith(".bj")) return `bj${stripped}`;
  if (/^[65]|^900/.test(stripped)) return `sh${stripped}`;
  if (/^[031]|^200/.test(stripped)) return `sz${stripped}`;
  if (/^[84]|^92/.test(stripped)) return `bj${stripped}`;
  throw new Error(`暂不支持该代码前缀：${stripped}`);
}

function buildMockMarketSnapshot(st: MockState): MarketSnapshot {
  seedMockMarket(st);
  const qMap = new Map((st.quotes || []).map((q) => [q.symbol, { ...q }]));
  return {
    watchlist: [...(st.watchlist || [])]
      .sort((a, b) => Number(b.pinned) - Number(a.pinned) || a.sort_order - b.sort_order)
      .map((w) => ({ ...w })),
    quotes: (st.watchlist || []).map((w) => qMap.get(w.symbol)).filter((q): q is StockQuote => Boolean(q)),
    alerts: [...(st.priceAlerts || [])].map((a) => ({ ...a })),
    alert_logs: [...(st.priceAlertLogs || [])].map((l) => ({ ...l })),
    config: { ...(st.config.market || DEFAULT_MARKET_CONFIG) },
    active_source: st.activeSource || "tencent",
    last_refresh_at: st.lastMarketRefreshAt || null,
    last_error: null,
    is_trading_time: true,
    source_health: [...(st.sourceHealth || [])].map((h) => ({ ...h })),
  };
}

function createInitialMockState(): MockState {
  const now = new Date().toISOString();
  const n1Id = "celadon-welcome-01";
  const n2Id = "tea-todo-02";
  const n3Id = "dark-shortcut-03";
  const n4Id = "minimal-design-04";

  const notes: Note[] = [
    {
      id: n1Id,
      title: "青瓦炊烟 · 欢迎使用 BQ",
      content:
        "> 远山淡影，炊烟袅袅，清透青色护眼又清晰。\n\n- [ ] 切换 **青瓦炊烟** 的「青烟 / 竹青 / 远黛 / 晨雾 / 浅麦」与炊烟、小桥、稻风意象\n- [ ] 双击标题栏「卷帘折叠」，或按住 `Ctrl + 滚轮` 调透明度\n- [ ] 点击右上角 **印章「钉」** 置顶，或开启「鼠标穿透」当桌面贴纸\n- [x] 所有数据存放于同级 `./data/` 目录，U 盘拷走即带走",
      skin: "classic-paper",
      paper_color: "celadon",
      celadon_watermark: "smoke",
      ink_variant: "day",
      ink_watermark: "none",
      workspace: "默认",
      tags: ["欢迎", "青瓦炊烟"],
      pinned: false,
      locked: false,
      is_unlocked: true,
      collapsed: false,
      click_through: false,
      edge_dock: "none",
      opacity: 0.98,
      font_size: 16,
      bounds: { x: 40, y: 54, w: 380, h: 390 },
      archived: false,
      deleted: false,
      file_path: "./data/notes/青瓦炊烟-celadon01.md",
      created_at: now,
      updated_at: now,
    },
    {
      id: n2Id,
      title: "雪域圣山 · 今日待办",
      content:
        "> 圣湖如镜，雪峰晴空，把今天最重要的事理清。\n\n- [ ] 体验 **雪域圣山** 的「圣湖晴雪 / 日照金山 / 雪夜星河」与南迦雪峰、圣湖倒影、经幡山口意象\n- [ ] 行内算式示例：= (128 * 3 + 45) / 2\n- [ ] 双链跳转试试：[[青瓦炊烟 · 欢迎使用 BQ]]\n- [x] 支持双向勾选回写本地 `.md` 文件",
      skin: "tibet-snow",
      paper_color: "celadon",
      celadon_watermark: "none",
      ink_variant: "glacier",
      ink_watermark: "peaks",
      workspace: "工作",
      tags: ["待办", "雪山"],
      pinned: false,
      locked: false,
      is_unlocked: true,
      collapsed: false,
      click_through: false,
      edge_dock: "none",
      opacity: 0.98,
      font_size: 16,
      bounds: { x: 416, y: 66, w: 365, h: 385 },
      archived: false,
      deleted: false,
      file_path: "./data/notes/雪域圣山-snow02.md",
      created_at: now,
      updated_at: now,
    },
    {
      id: n3Id,
      title: "快捷键与隐私锁",
      content:
        "```text\nAlt+Shift+Space 全局快速捕获条（一行速记）\nAlt+Shift+N     新建桌面便签\nAlt+Shift+F     全局秒搜 / 管理中心\nAlt+Shift+A     轻量截图并贴图到桌面\nAlt+Shift+V     剪贴板历史 → 一键转便签\nAlt+Shift+Q     老板键（隐藏/恢复全部）\nAlt+Shift+T     解除所有鼠标穿透\n```\n\n- [ ] 设置中可自定义印章刻字与全局快捷键",
      skin: "midnight-dark",
      paper_color: "ivory",
      celadon_watermark: "none",
      ink_variant: "starry",
      ink_watermark: "none",
      workspace: "默认",
      tags: ["效率", "快捷键"],
      pinned: false,
      locked: false,
      is_unlocked: true,
      collapsed: false,
      click_through: false,
      edge_dock: "none",
      opacity: 0.97,
      font_size: 16,
      bounds: { x: 766, y: 80, w: 365, h: 365 },
      archived: false,
      deleted: false,
      file_path: "./data/notes/快捷键与隐私锁-dark03.md",
      created_at: now,
      updated_at: now,
    },
    {
      id: n4Id,
      title: "极简雾白 · 灵感速记",
      content:
        "### Win11 清爽极简\n干净克制的浅色面板，适合白天放在桌面侧边随时查阅。\n\n- [ ] 拖到屏幕边缘自动贴边隐藏\n- [ ] 点击底栏按钮一键导出高清皮肤长图",
      skin: "minimal-light",
      paper_color: "ivory",
      celadon_watermark: "none",
      ink_variant: "glacier",
      ink_watermark: "none",
      workspace: "灵感",
      tags: ["灵感"],
      pinned: false,
      locked: false,
      is_unlocked: true,
      collapsed: false,
      click_through: false,
      edge_dock: "none",
      opacity: 0.96,
      font_size: 16,
      bounds: { x: 430, y: 435, w: 350, h: 270 },
      archived: false,
      deleted: false,
      file_path: "./data/notes/极简雾白-min04.md",
      created_at: now,
      updated_at: now,
    },
  ];

  return {
    notes,
    revisions: [
      {
        id: 1,
        note_id: n1Id,
        title: "青瓦炊烟 · 初稿",
        content: "> 远山淡影，炊烟袅袅。\n\n- [ ] 体验青瓦炊烟默认皮肤",
        created_at: new Date(Date.now() - 3600_000).toISOString(),
      },
      {
        id: 2,
        note_id: n1Id,
        title: notes[0].title,
        content: notes[0].content,
        created_at: now,
      },
    ],
    reminders: [
      {
        id: "rem-1",
        note_id: n2Id,
        note_title: "雪域圣山 · 今日待办",
        fire_at: new Date(Date.now() + 3600_000).toISOString(),
        repeat_rule: "weekdays",
        enabled: true,
        last_fired_at: null,
      },
    ],
    clipboard: [
      {
        id: "clip-1",
        kind: "text",
        content: "git push origin main && gh workflow run build-windows.yml",
        preview: "git push origin main && gh workflow run build-windows.yml",
        asset_path: null,
        pinned: true,
        created_at: now,
      },
      {
        id: "clip-2",
        kind: "text",
        content: "山重水复疑无路，柳暗花明又一村。",
        preview: "山重水复疑无路，柳暗花明又一村。",
        asset_path: null,
        pinned: false,
        created_at: new Date(Date.now() - 120_000).toISOString(),
      },
    ],
    backups: [],
    passwords: {},
    assets: {},
    config: {
      default_skin: "classic-paper",
      default_paper_color: "celadon",
      default_celadon_watermark: "smoke",
      default_ink_variant: "glacier",
      default_ink_watermark: "peaks",
      ink_font_style: "sans",
      default_font_size: 16,
      ui_scale: "comfortable",
      seal_char: "钉",
      show_lunar_calendar: true,
      workspaces: ["默认", "工作", "生活", "灵感"],
      active_workspace: "全部",
      prevent_sleep: false,
      auto_start: false,
      clipboard_monitor_enabled: true,
      clipboard_max_items: 100,
      auto_backup_enabled: true,
      auto_lock_minutes: 15,
      acrylic_enabled: false,
      shortcuts: {
        new_note: "Alt+Shift+N",
        toggle_all: "Alt+Shift+S",
        quick_search: "Alt+Shift+F",
        quick_capture: "Alt+Shift+Space",
        boss_key: "Alt+Shift+Q",
        capture_pin: "Alt+Shift+A",
        clipboard_panel: "Alt+Shift+V",
        unlock_click_through: "Alt+Shift+T",
      },
      portable_dir: "./data (浏览器预览模式)",
      custom_fonts: [],
    },
  };
}

let memoryMockState: MockState | null = null;

function loadMock(): MockState {
  if (memoryMockState) return memoryMockState;
  try {
    const raw = localStorage.getItem(MOCK_STORAGE_KEY);
    if (raw) {
      memoryMockState = JSON.parse(raw) as MockState;
      return memoryMockState;
    }
  } catch {
    // ignore storage errors in sandboxed iframes
  }
  const initial = createInitialMockState();
  saveMock(initial);
  return initial;
}

function saveMock(state: MockState) {
  memoryMockState = state;
  try {
    localStorage.setItem(MOCK_STORAGE_KEY, JSON.stringify(state));
  } catch {
    // ignore quota or sandbox errors
  }
}

// ---- Unified API Surface ----
export const api = {
  async listNotes(includeDeleted = false): Promise<Note[]> {
    if (isTauriRuntime()) {
      return invoke<Note[]>("list_notes", { includeDeleted });
    }
    const st = loadMock();
    return st.notes
      .filter((n) => includeDeleted || !n.deleted)
      .map((n) => ({ ...n }))
      .sort((a, b) => Number(b.pinned) - Number(a.pinned) || b.updated_at.localeCompare(a.updated_at));
  },

  async getNote(id: string): Promise<Note | null> {
    if (isTauriRuntime()) {
      return invoke<Note | null>("get_note", { id });
    }
    const st = loadMock();
    const found = st.notes.find((n) => n.id === id);
    return found ? { ...found } : null;
  },

  async createNote(opts?: {
    skin?: SkinId;
    title?: string;
    content?: string;
    openWindow?: boolean;
  }): Promise<Note> {
    if (isTauriRuntime()) {
      return invoke<Note>("create_note", {
        skin: opts?.skin ?? null,
        title: opts?.title ?? null,
        content: opts?.content ?? null,
        openWindow: opts?.openWindow ?? true,
      });
    }
    const st = loadMock();
    const now = new Date().toISOString();
    const offset = (st.notes.length % 7) * 26;
    const note: Note = {
      id: `note-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
      title: opts?.title ?? "新建便签",
      content: opts?.content ?? "",
      skin: opts?.skin ?? st.config.default_skin,
      paper_color: st.config.default_paper_color,
      celadon_watermark: st.config.default_celadon_watermark ?? "smoke",
      ink_variant: st.config.default_ink_variant,
      ink_watermark: st.config.default_ink_watermark,
      workspace:
        st.config.active_workspace && st.config.active_workspace !== "全部"
          ? st.config.active_workspace
          : "默认",
      tags: [],
      pinned: false,
      locked: false,
      is_unlocked: true,
      collapsed: false,
      click_through: false,
      edge_dock: "none",
      opacity: 0.98,
      font_size: 16,
      bounds: { x: 100 + offset, y: 90 + offset, w: 340, h: 370 },
      archived: false,
      deleted: false,
      file_path: `./data/notes/note-${Date.now()}.md`,
      created_at: now,
      updated_at: now,
    };
    st.notes.unshift(note);
    saveMock(st);
    return note;
  },

  async updateNote(payload: NoteUpdatePayload, expected?: RecoveryDraft): Promise<Note> {
    if (isTauriRuntime()) {
      return invoke<Note>("update_note", { payload, expected });
    }
    const st = loadMock();
    const idx = st.notes.findIndex((n) => n.id === payload.id);
    if (idx === -1) throw new Error("Note not found");
    const prev = st.notes[idx];
    if (prev.locked && !prev.is_unlocked && (payload.content !== undefined || payload.title !== undefined)) {
      throw new Error("便签已锁定，请先输入密码解锁后再编辑");
    }
    const updated: Note = {
      ...prev,
      ...payload,
      updated_at: new Date().toISOString(),
    };
    const nextNotes = st.notes.slice();
    nextNotes[idx] = updated;
    const nextRevisions = st.revisions.slice();
    if (payload.content !== undefined && payload.content !== prev.content && !updated.locked) {
      nextRevisions.unshift({
        id: Date.now(),
        note_id: updated.id,
        title: updated.title,
        content: updated.content,
        created_at: updated.updated_at,
      });
    }
    const nextState: MockState = {
      ...st,
      notes: nextNotes,
      revisions: nextRevisions.slice(0, 100),
    };
    if (typeof localStorage !== "undefined") {
      localStorage.setItem(MOCK_STORAGE_KEY, JSON.stringify(nextState));
    }
    memoryMockState = nextState;
    const existingDraft = loadMockDrafts()[updated.id];
    if (
      updated.locked ||
      (existingDraft &&
        existingDraft.title === updated.title &&
        existingDraft.content === updated.content)
    ) {
      clearMockDraft(updated.id);
    }
    return updated;
  },

  async softDeleteNote(id: string): Promise<void> {
    if (isTauriRuntime()) {
      return invoke("soft_delete_note", { id });
    }
    const st = loadMock();
    const target = st.notes.find((n) => n.id === id);
    if (target) target.deleted = true;
    saveMock(st);
    clearMockDraft(id);
  },

  async restoreNote(id: string): Promise<Note> {
    if (isTauriRuntime()) {
      return invoke<Note>("restore_note", { id });
    }
    const st = loadMock();
    const target = st.notes.find((n) => n.id === id);
    if (!target) throw new Error("Not found");
    target.deleted = false;
    saveMock(st);
    return { ...target };
  },

  async permanentDeleteNote(id: string): Promise<void> {
    if (isTauriRuntime()) {
      return invoke("permanent_delete_note", { id });
    }
    const st = loadMock();
    st.notes = st.notes.filter((n) => n.id !== id);
    saveMock(st);
    clearMockDraft(id);
  },

  async emptyTrash(): Promise<number> {
    if (isTauriRuntime()) {
      return invoke<number>("empty_trash");
    }
    const st = loadMock();
    const before = st.notes.length;
    st.notes = st.notes.filter((n) => !n.deleted);
    saveMock(st);
    return before - st.notes.length;
  },

  async searchNotes(query: string): Promise<Note[]> {
    if (isTauriRuntime()) {
      return invoke<Note[]>("search_notes", { query });
    }
    const q = query.trim().toLowerCase();
    const notes = await this.listNotes(false);
    if (!q) return notes;
    return notes.filter(
      (n) =>
        n.title.toLowerCase().includes(q) ||
        (!n.locked && n.content.toLowerCase().includes(q)) ||
        n.tags.some((t) => t.toLowerCase().includes(q))
    );
  },

  async openNoteWindow(id: string): Promise<void> {
    if (isTauriRuntime()) {
      return invoke("open_note_window", { id });
    }
  },

  async openHubWindow(): Promise<void> {
    if (isTauriRuntime()) {
      return invoke("open_hub_window");
    }
  },

  async openClipboardPanel(): Promise<void> {
    if (isTauriRuntime()) {
      return invoke("open_clipboard_panel");
    }
  },

  async dockNoteWindow(noteId: string, edge: string, peek: boolean): Promise<void> {
    if (isTauriRuntime()) {
      return invoke("dock_note_window", { noteId, edge, peek });
    }
  },

  async triggerBossKey(): Promise<boolean> {
    if (isTauriRuntime()) {
      return invoke<boolean>("trigger_boss_key");
    }
    return false;
  },

  async unlockClickThroughAll(): Promise<number> {
    if (isTauriRuntime()) {
      return invoke<number>("unlock_click_through_all");
    }
    const st = loadMock();
    let cnt = 0;
    st.notes.forEach((n) => {
      if (n.click_through) {
        n.click_through = false;
        cnt++;
      }
    });
    saveMock(st);
    return cnt;
  },

  async listTodos(): Promise<TodoItem[]> {
    if (isTauriRuntime()) {
      return invoke<TodoItem[]>("list_todos");
    }
    const notes = await this.listNotes(false);
    return notes.flatMap((n) => extractTodosClient(n));
  },

  async toggleTodo(noteId: string, lineNumber: number, checked: boolean): Promise<Note> {
    if (isTauriRuntime()) {
      return invoke<Note>("toggle_todo", { noteId, lineNumber, checked });
    }
    const note = await this.getNote(noteId);
    if (!note) throw new Error("Note not found");
    const content = toggleTodoLineClient(note.content, lineNumber, checked);
    return this.updateNote({ id: noteId, content });
  },

  async listRevisions(noteId: string): Promise<NoteRevision[]> {
    if (isTauriRuntime()) {
      return invoke<NoteRevision[]>("list_revisions", { noteId });
    }
    const st = loadMock();
    return st.revisions.filter((r) => r.note_id === noteId);
  },

  async restoreRevision(noteId: string, revisionId: number): Promise<Note> {
    if (isTauriRuntime()) {
      return invoke<Note>("restore_revision", { noteId, revisionId });
    }
    const st = loadMock();
    const rev = st.revisions.find((r) => r.id === revisionId && r.note_id === noteId);
    if (!rev) throw new Error("Revision not found");
    return this.updateNote({ id: noteId, title: rev.title, content: rev.content });
  },

  async lockNote(noteId: string, password: string): Promise<Note> {
    if (isTauriRuntime()) {
      return invoke<Note>("lock_note", { noteId, password });
    }
    const st = loadMock();
    const target = st.notes.find((n) => n.id === noteId);
    if (!target) throw new Error("Not found");
    st.passwords[noteId] = password;
    target.locked = true;
    target.is_unlocked = false;
    saveMock(st);
    clearMockDraft(noteId);
    return { ...target };
  },

  async relockNote(noteId: string): Promise<Note> {
    if (isTauriRuntime()) {
      return invoke<Note>("relock_note", { noteId });
    }
    const st = loadMock();
    const target = st.notes.find((n) => n.id === noteId);
    if (!target) throw new Error("Not found");
    target.is_unlocked = false;
    saveMock(st);
    return { ...target };
  },

  async unlockNote(noteId: string, password: string): Promise<Note> {
    if (isTauriRuntime()) {
      return invoke<Note>("unlock_note", { noteId, password });
    }
    const st = loadMock();
    const target = st.notes.find((n) => n.id === noteId);
    if (!target) throw new Error("Not found");
    if (st.passwords[noteId] && st.passwords[noteId] !== password) {
      throw new Error("密码错误，请重新输入");
    }
    target.is_unlocked = true;
    saveMock(st);
    return { ...target };
  },

  async removeNoteLock(noteId: string, password: string): Promise<Note> {
    if (isTauriRuntime()) {
      return invoke<Note>("remove_note_lock", { noteId, password });
    }
    const st = loadMock();
    const target = st.notes.find((n) => n.id === noteId);
    if (!target) throw new Error("Not found");
    if (st.passwords[noteId] && st.passwords[noteId] !== password) {
      throw new Error("密码错误");
    }
    delete st.passwords[noteId];
    target.locked = false;
    target.is_unlocked = true;
    saveMock(st);
    return { ...target };
  },

  async savePastedImage(dataBase64: string, ext = "png"): Promise<string> {
    if (isTauriRuntime()) {
      return invoke<string>("save_pasted_image", { dataBase64, ext });
    }
    const st = loadMock();
    const rel = `../assets/img-${Date.now()}.${ext}`;
    st.assets[rel] = dataBase64;
    saveMock(st);
    return rel;
  },

  async readAssetDataUrl(assetRef: string): Promise<string> {
    if (assetRef.startsWith("data:") || assetRef.startsWith("http")) {
      return assetRef;
    }
    if (isTauriRuntime()) {
      return invoke<string>("read_asset_data_url", { assetRef });
    }
    const st = loadMock();
    return st.assets[assetRef] ?? "";
  },

  async createBackup(): Promise<BackupInfo> {
    if (isTauriRuntime()) {
      return invoke<BackupInfo>("create_backup");
    }
    const st = loadMock();
    const info: BackupInfo = {
      filename: `bq-backup-${new Date().toISOString().slice(0, 19).replace(/[:T]/g, "-")}.zip`,
      path: "./data/backups/",
      size_bytes: JSON.stringify(st.notes).length,
      created_at: new Date().toISOString(),
    };
    st.backups.unshift(info);
    saveMock(st);
    return info;
  },

  async listBackups(): Promise<BackupInfo[]> {
    if (isTauriRuntime()) {
      return invoke<BackupInfo[]>("list_backups");
    }
    return [...loadMock().backups];
  },

  async listReminders(): Promise<Reminder[]> {
    if (isTauriRuntime()) {
      return invoke<Reminder[]>("list_reminders");
    }
    return [...loadMock().reminders];
  },

  async upsertReminder(reminder: Reminder): Promise<Reminder> {
    if (isTauriRuntime()) {
      return invoke<Reminder>("upsert_reminder", { reminder });
    }
    const st = loadMock();
    const saved = { ...reminder, id: reminder.id || `rem-${Date.now()}` };
    const idx = st.reminders.findIndex((r) => r.id === saved.id);
    if (idx >= 0) st.reminders[idx] = saved;
    else st.reminders.unshift(saved);
    saveMock(st);
    return saved;
  },

  async deleteReminder(id: string): Promise<void> {
    if (isTauriRuntime()) {
      return invoke("delete_reminder", { id });
    }
    const st = loadMock();
    st.reminders = st.reminders.filter((r) => r.id !== id);
    saveMock(st);
  },

  async listClipboard(): Promise<ClipboardItem[]> {
    if (isTauriRuntime()) {
      return invoke<ClipboardItem[]>("list_clipboard");
    }
    return [...loadMock().clipboard];
  },

  async deleteClipboardItem(id: string): Promise<void> {
    if (isTauriRuntime()) {
      return invoke("delete_clipboard_item", { id });
    }
    const st = loadMock();
    st.clipboard = st.clipboard.filter((c) => c.id !== id);
    saveMock(st);
  },

  async clearClipboard(): Promise<void> {
    if (isTauriRuntime()) {
      return invoke("clear_clipboard");
    }
    const st = loadMock();
    st.clipboard = st.clipboard.filter((c) => c.pinned);
    saveMock(st);
  },

  async copyTextToClipboard(text: string): Promise<void> {
    if (isTauriRuntime()) {
      return invoke("copy_text_to_clipboard", { text });
    }
    await navigator.clipboard?.writeText(text);
  },

  async clipboardItemToNote(item: ClipboardItem): Promise<Note> {
    if (isTauriRuntime()) {
      return invoke<Note>("clipboard_item_to_note", { item });
    }
    return this.createNote({
      title: item.preview.slice(0, 20) || "剪贴板便签",
      content: item.content,
    });
  },

  async startCapturePin(): Promise<void> {
    if (isTauriRuntime()) {
      return invoke("start_capture_pin");
    }
  },

  async getPendingCapture(): Promise<ScreenCaptureResult | null> {
    if (isTauriRuntime()) {
      return invoke<ScreenCaptureResult | null>("get_pending_capture");
    }
    return null;
  },

  async finishCapturePin(
    x: number,
    y: number,
    w: number,
    h: number,
    screenX: number,
    screenY: number,
    logicalW?: number,
    logicalH?: number
  ): Promise<string> {
    if (isTauriRuntime()) {
      return invoke<string>("finish_capture_pin", {
        x,
        y,
        w,
        h,
        screenX,
        screenY,
        logicalW: logicalW ?? null,
        logicalH: logicalH ?? null,
      });
    }
    return "";
  },

  async cancelCapturePin(): Promise<void> {
    if (isTauriRuntime()) {
      return invoke("cancel_capture_pin");
    }
  },

  async pinImageToNote(assetRel: string): Promise<Note> {
    if (isTauriRuntime()) {
      return invoke<Note>("pin_image_to_note", { assetRel });
    }
    return this.createNote({
      title: "截图贴图便签",
      content: `![](${assetRel})\n\n`,
    });
  },

  async getConfig(): Promise<AppConfig> {
    if (isTauriRuntime()) {
      return invoke<AppConfig>("get_config");
    }
    const st = loadMock();
    seedMockMarket(st);
    const cfg = st.config;
    return {
      ...cfg,
      shortcuts: { ...cfg.shortcuts },
      market: { ...(cfg.market || DEFAULT_MARKET_CONFIG) },
    };
  },

  async saveConfig(config: AppConfig): Promise<AppConfig> {
    if (isTauriRuntime()) {
      return invoke<AppConfig>("save_config", { config });
    }
    const st = loadMock();
    st.config = config;
    saveMock(st);
    return config;
  },

  async openPortableDir(): Promise<string> {
    if (isTauriRuntime()) {
      return invoke<string>("open_portable_dir");
    }
    return loadMock().config.portable_dir;
  },

  async openQuickCapture(): Promise<void> {
    if (isTauriRuntime()) {
      return invoke("open_quick_capture");
    }
  },

  async quickCaptureSubmit(
    text: string,
    asNewNote = false,
    openWindow?: boolean
  ): Promise<Note> {
    if (isTauriRuntime()) {
      return invoke<Note>("quick_capture_submit", {
        text,
        asNewNote,
        openWindow: openWindow ?? asNewNote,
      });
    }
    const trimmed = text.trim();
    const tags: string[] = [];
    const parts: string[] = [];
    for (const tok of trimmed.split(/\s+/)) {
      if (tok.startsWith("#") && tok.length > 1) tags.push(tok.slice(1));
      else parts.push(tok);
    }
    const clean = parts.join(" ") || trimmed;
    if (asNewNote) {
      const created = await this.createNote({ title: clean.slice(0, 24), content: clean });
      return tags.length ? this.updateNote({ id: created.id, tags }) : created;
    }
    const today = new Date().toISOString().slice(0, 10);
    const title = `每日速记 · ${today}`;
    const time = new Date().toTimeString().slice(0, 5);
    const line = clean.startsWith("- [") ? clean : `- [${time}] ${clean}`;
    const notes = await this.listNotes(false);
    const existing = notes.find((n) => n.title === title);
    if (existing) {
      const mergedTags = Array.from(new Set([...existing.tags, ...tags]));
      return this.updateNote({
        id: existing.id,
        content: existing.content ? `${existing.content}\n${line}` : line,
        tags: mergedTags,
      });
    }
    const created = await this.createNote({ title, content: line });
    return this.updateNote({
      id: created.id,
      tags: Array.from(new Set(["速记", ...tags])),
    });
  },

  async arrangeNotes(layout: "right" | "left" | "grid"): Promise<number> {
    if (isTauriRuntime()) {
      return invoke<number>("arrange_notes", { layout });
    }
    return 0;
  },

  async switchWorkspace(workspace: string): Promise<number> {
    if (isTauriRuntime()) {
      return invoke<number>("switch_workspace", { workspace });
    }
    const st = loadMock();
    st.config.active_workspace = workspace;
    saveMock(st);
    return st.notes.filter((n) => !n.deleted && (workspace === "全部" || n.workspace === workspace)).length;
  },

  async openNoteByTitle(title: string): Promise<Note> {
    if (isTauriRuntime()) {
      return invoke<Note>("open_note_by_title", { title });
    }
    const notes = await this.listNotes(false);
    const found = notes.find((n) => n.title.trim().toLowerCase() === title.trim().toLowerCase());
    if (found) return found;
    return this.createNote({ title: title.trim(), content: "" });
  },

  async saveExportedCardPng(title: string, dataBase64: string): Promise<string> {
    if (isTauriRuntime()) {
      return invoke<string>("save_exported_card_png", { title, dataBase64 });
    }
    // Browser preview: trigger direct PNG download
    const a = document.createElement("a");
    a.href = dataBase64;
    a.download = `${title || "bq-note"}.png`;
    a.click();
    return `${title || "bq-note"}.png`;
  },

  async applyFontSizeToAllNotes(fontSize: number): Promise<number> {
    if (isTauriRuntime()) {
      return invoke<number>("apply_font_size_to_all_notes", { fontSize });
    }
    const st = loadMock();
    let count = 0;
    st.notes.forEach((n) => {
      if (!n.deleted && n.font_size !== fontSize) {
        n.font_size = fontSize;
        count++;
      }
    });
    saveMock(st);
    return count;
  },

  // ---- 自命不凡 (A-Share Market Watch & Price Alerts) ----
  async getMarketSnapshot(): Promise<MarketSnapshot> {
    if (isTauriRuntime()) {
      return invoke<MarketSnapshot>("get_market_snapshot");
    }
    const st = loadMock();
    return buildMockMarketSnapshot(st);
  },

  async refreshMarketQuotes(): Promise<MarketSnapshot> {
    if (isTauriRuntime()) {
      return invoke<MarketSnapshot>("refresh_market_quotes");
    }
    const st = loadMock();
    seedMockMarket(st);
    const now = new Date().toISOString();
    const mode = st.config.market?.source_mode || "auto";
    const usedSource = mode === "auto" ? "tencent" : mode;
    const enabledAlertSymbols = new Set(
      (st.priceAlerts || []).filter((a) => a.enabled).map((a) => a.symbol)
    );
    const activeSymbols = new Set(
      (st.watchlist || [])
        .filter((w) => !w.hidden || enabledAlertSymbols.has(w.symbol))
        .map((w) => w.symbol)
    );

    const updatedQuotes = (st.quotes || []).map((q) => {
      if (!activeSymbols.has(q.symbol)) return q;
      const drift = (Math.random() - 0.48) * q.prev_close * 0.008;
      const nextPrice = Math.max(0.01, Number((q.price + drift).toFixed(2)));
      const change = Number((nextPrice - q.prev_close).toFixed(2));
      const changePct = Number(((change / q.prev_close) * 100).toFixed(2));
      return {
        ...q,
        price: nextPrice,
        high: Number(Math.max(q.high, nextPrice).toFixed(2)),
        low: Number(Math.min(q.low, nextPrice).toFixed(2)),
        change,
        change_pct: changePct,
        updated_at: now,
        source: usedSource,
      };
    });
    st.quotes = updatedQuotes;
    st.activeSource = usedSource;
    st.lastMarketRefreshAt = now;

    // Evaluate enabled price alerts in preview mode (including hidden stocks with enabled alerts)
    const qMap = new Map(updatedQuotes.map((q) => [q.symbol, q]));
    st.priceAlerts = (st.priceAlerts || []).map((alert) => {
      if (!alert.enabled) return alert;
      const q = qMap.get(alert.symbol);
      if (!q) return alert;
      const met =
        (alert.condition === "price_gte" && q.price >= alert.threshold) ||
        (alert.condition === "price_lte" && q.price <= alert.threshold) ||
        (alert.condition === "change_pct_gte" && q.change_pct >= Math.abs(alert.threshold)) ||
        (alert.condition === "change_pct_lte" && q.change_pct <= -Math.abs(alert.threshold));
      if (!met) return alert;

      if (alert.last_triggered_at) {
        if (alert.repeat_mode === "once") return alert;
        if (
          alert.repeat_mode === "daily" &&
          alert.last_triggered_at.slice(0, 10) === now.slice(0, 10)
        ) {
          return alert;
        }
        if (alert.repeat_mode === "cooldown") {
          const elapsed = (Date.now() - new Date(alert.last_triggered_at).getTime()) / 1000;
          if (elapsed < Math.max(1, alert.cooldown_minutes) * 60) return alert;
        }
      }

      st.priceAlertLogs = [
        {
          id: Date.now() + Math.floor(Math.random() * 1000),
          alert_id: alert.id,
          symbol: alert.symbol,
          stock_name: alert.stock_name,
          condition: alert.condition,
          threshold: alert.threshold,
          triggered_price: q.price,
          triggered_change_pct: q.change_pct,
          note: alert.note,
          read: false,
          triggered_at: now,
        },
        ...(st.priceAlertLogs || []),
      ].slice(0, 40);

      return {
        ...alert,
        last_triggered_at: now,
        last_triggered_price: q.price,
        enabled: alert.repeat_mode === "once" ? false : alert.enabled,
      };
    });

    saveMock(st);
    return buildMockMarketSnapshot(st);
  },

  async testMarketSources(): Promise<QuoteSourceHealth[]> {
    if (isTauriRuntime()) {
      return invoke<QuoteSourceHealth[]>("test_market_sources");
    }
    const st = loadMock();
    seedMockMarket(st);
    const now = new Date().toISOString();
    st.sourceHealth = [
      { id: "tencent", label: "腾讯财经", ok: true, latency_ms: 68 + Math.floor(Math.random() * 40), last_checked_at: now, last_error: null },
      { id: "sina", label: "新浪财经", ok: true, latency_ms: 95 + Math.floor(Math.random() * 50), last_checked_at: now, last_error: null },
      { id: "eastmoney", label: "东方财富", ok: true, latency_ms: 120 + Math.floor(Math.random() * 60), last_checked_at: now, last_error: null },
    ];
    saveMock(st);
    return st.sourceHealth.map((h) => ({ ...h }));
  },

  async searchAShares(query: string): Promise<StockSearchResult[]> {
    if (isTauriRuntime()) {
      return invoke<StockSearchResult[]>("search_a_shares", { query });
    }
    const q = query.trim().toLowerCase();
    if (!q) return MOCK_POPULAR_A_SHARES.slice(0, 6);
    const hits = MOCK_POPULAR_A_SHARES.filter(
      (s) =>
        s.name.toLowerCase().includes(q) ||
        s.code.includes(q) ||
        s.symbol.includes(q)
    );
    if (hits.length > 0) return hits.slice(0, 8);
    try {
      const sym = normalizeMockAShare(q);
      const code = sym.slice(2);
      const market = sym.startsWith("sh") ? "沪" : sym.startsWith("sz") ? "深" : "北";
      return [{ symbol: sym, code, name: `A股 ${code}`, market }];
    } catch {
      return [];
    }
  },

  async addWatchStock(symbol: string, name?: string): Promise<WatchStock> {
    if (isTauriRuntime()) {
      return invoke<WatchStock>("add_watch_stock", { symbol, name: name ?? null });
    }
    const sym = normalizeMockAShare(symbol);
    const st = loadMock();
    seedMockMarket(st);
    const existing = (st.watchlist || []).find((w) => w.symbol === sym);
    if (existing) {
      if (existing.hidden) {
        existing.hidden = false;
        saveMock(st);
      }
      return { ...existing };
    }
    const known = MOCK_POPULAR_A_SHARES.find((s) => s.symbol === sym);
    const displayName = name?.trim() || known?.name || `A股 ${sym.slice(2)}`;
    const now = new Date().toISOString();
    const item: WatchStock = {
      symbol: sym,
      name: displayName,
      pinned: false,
      hidden: false,
      sort_order: (st.watchlist?.length || 0) + 1,
      created_at: now,
    };
    st.watchlist = [...(st.watchlist || []), item];
    const base = 18 + (parseInt(sym.slice(2), 10) % 120);
    const pct = Number((((parseInt(sym.slice(5), 10) % 7) - 3) * 0.62).toFixed(2));
    const price = Number((base * (1 + pct / 100)).toFixed(2));
    const isIndex = sym === "sh000001" || sym === "sh000300" || sym.startsWith("sz399");
    const turnoverRate = isIndex ? null : Number((0.45 + (parseInt(sym.slice(4), 10) % 25) * 0.11).toFixed(2));
    const volumeRatio = isIndex ? null : Number((0.75 + (parseInt(sym.slice(5), 10) % 12) * 0.08).toFixed(2));
    st.quotes = [
      ...(st.quotes || []),
      {
        symbol: sym,
        name: displayName,
        price,
        prev_close: base,
        open: Number((base * 1.002).toFixed(2)),
        high: Number((Math.max(price, base) * 1.015).toFixed(2)),
        low: Number((Math.min(price, base) * 0.985).toFixed(2)),
        change: Number((price - base).toFixed(2)),
        change_pct: pct,
        volume: 86420,
        turnover: 124500,
        turnover_rate: turnoverRate,
        volume_ratio: volumeRatio,
        updated_at: now,
        source: st.config.market?.source_mode === "auto" ? "tencent" : (st.config.market?.source_mode || "tencent"),
      },
    ];
    saveMock(st);
    return { ...item };
  },

  async removeWatchStock(symbol: string): Promise<void> {
    if (isTauriRuntime()) {
      return invoke("remove_watch_stock", { symbol });
    }
    const st = loadMock();
    seedMockMarket(st);
    st.watchlist = (st.watchlist || []).filter((w) => w.symbol !== symbol);
    st.quotes = (st.quotes || []).filter((q) => q.symbol !== symbol);
    st.priceAlerts = (st.priceAlerts || []).filter((a) => a.symbol !== symbol);
    saveMock(st);
  },

  async setWatchStockHidden(symbol: string, hidden: boolean): Promise<WatchStock> {
    if (isTauriRuntime()) {
      return invoke<WatchStock>("set_watch_stock_hidden", { symbol, hidden });
    }
    const st = loadMock();
    seedMockMarket(st);
    const target = (st.watchlist || []).find((w) => w.symbol === symbol);
    if (!target) throw new Error("未找到关注标的");
    target.hidden = hidden;
    saveMock(st);
    return { ...target };
  },

  async cleanupInactiveHiddenStocks(): Promise<string[]> {
    if (isTauriRuntime()) {
      return invoke<string[]>("cleanup_inactive_hidden_stocks");
    }
    const st = loadMock();
    seedMockMarket(st);
    const enabledSymbols = new Set(
      (st.priceAlerts || []).filter((a) => a.enabled).map((a) => a.symbol)
    );
    const toRemove = (st.watchlist || [])
      .filter((w) => w.hidden && !enabledSymbols.has(w.symbol))
      .map((w) => w.symbol);
    const removeSet = new Set(toRemove);
    st.watchlist = (st.watchlist || []).filter((w) => !removeSet.has(w.symbol));
    st.quotes = (st.quotes || []).filter((q) => !removeSet.has(q.symbol));
    const remainingSymbols = new Set((st.watchlist || []).map((w) => w.symbol));
    st.priceAlerts = (st.priceAlerts || []).filter(
      (a) => !removeSet.has(a.symbol) && (a.enabled || remainingSymbols.has(a.symbol))
    );
    saveMock(st);
    return toRemove;
  },

  async getStockIntraday(symbol: string, force = false): Promise<StockIntraday> {
    if (isTauriRuntime()) {
      return invoke<StockIntraday>("get_stock_intraday", { symbol, force });
    }
    const st = loadMock();
    seedMockMarket(st);
    const q = (st.quotes || []).find((item) => item.symbol === symbol);
    if (!q) {
      return {
        symbol,
        prev_close: 0,
        trade_date: "",
        points: [],
        source: "empty",
        fetched_at: new Date().toISOString(),
      };
    }
    return buildMockStockIntraday(q);
  },

  async getMarketIntradayBatch(symbols: string[]): Promise<Record<string, StockIntraday>> {
    if (isTauriRuntime()) {
      return invoke<Record<string, StockIntraday>>("get_market_intraday_batch", { symbols });
    }
    const st = loadMock();
    seedMockMarket(st);
    const out: Record<string, StockIntraday> = {};
    const qMap = new Map((st.quotes || []).map((q) => [q.symbol, q]));
    for (const sym of symbols.slice(0, 20)) {
      const q = qMap.get(sym);
      if (q) out[sym] = buildMockStockIntraday(q);
    }
    return out;
  },

  async togglePinWatchStock(symbol: string): Promise<WatchStock> {
    if (isTauriRuntime()) {
      return invoke<WatchStock>("toggle_pin_watch_stock", { symbol });
    }
    const st = loadMock();
    seedMockMarket(st);
    const target = (st.watchlist || []).find((w) => w.symbol === symbol);
    if (!target) throw new Error("未找到关注标的");
    target.pinned = !target.pinned;
    saveMock(st);
    return { ...target };
  },

  async upsertPriceAlert(payload: PriceAlertPayload): Promise<PriceAlert> {
    if (isTauriRuntime()) {
      return invoke<PriceAlert>("upsert_price_alert", { payload });
    }
    const st = loadMock();
    seedMockMarket(st);
    const now = new Date().toISOString();
    const id = payload.id || `alert-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
    const existing = (st.priceAlerts || []).find((a) => a.id === id);
    const saved: PriceAlert = {
      id,
      symbol: payload.symbol,
      stock_name: payload.stock_name,
      condition: payload.condition,
      threshold:
        payload.condition.startsWith("change_pct")
          ? Math.abs(payload.threshold)
          : payload.threshold,
      repeat_mode: payload.repeat_mode,
      cooldown_minutes: Math.max(1, payload.cooldown_minutes),
      note: payload.note.trim(),
      write_to_note: payload.write_to_note,
      enabled: payload.enabled,
      last_triggered_at: existing?.last_triggered_at ?? null,
      last_triggered_price: existing?.last_triggered_price ?? null,
      created_at: existing?.created_at ?? now,
    };
    const idx = (st.priceAlerts || []).findIndex((a) => a.id === id);
    if (idx >= 0) st.priceAlerts![idx] = saved;
    else st.priceAlerts = [saved, ...(st.priceAlerts || [])];
    saveMock(st);
    return { ...saved };
  },

  async deletePriceAlert(id: string): Promise<void> {
    if (isTauriRuntime()) {
      return invoke("delete_price_alert", { id });
    }
    const st = loadMock();
    seedMockMarket(st);
    st.priceAlerts = (st.priceAlerts || []).filter((a) => a.id !== id);
    saveMock(st);
  },

  async resetPriceAlert(id: string): Promise<PriceAlert> {
    if (isTauriRuntime()) {
      return invoke<PriceAlert>("reset_price_alert", { id });
    }
    const st = loadMock();
    seedMockMarket(st);
    const target = (st.priceAlerts || []).find((a) => a.id === id);
    if (!target) throw new Error("未找到提醒规则");
    target.enabled = true;
    target.last_triggered_at = null;
    target.last_triggered_price = null;
    saveMock(st);
    return { ...target };
  },

  async markMarketAlertsRead(): Promise<void> {
    if (isTauriRuntime()) {
      return invoke("mark_market_alerts_read");
    }
    const st = loadMock();
    seedMockMarket(st);
    st.priceAlertLogs = (st.priceAlertLogs || []).map((l) => ({ ...l, read: true }));
    saveMock(st);
  },

  async clearMarketAlertLogs(): Promise<void> {
    if (isTauriRuntime()) {
      return invoke("clear_market_alert_logs");
    }
    const st = loadMock();
    seedMockMarket(st);
    st.priceAlertLogs = [];
    saveMock(st);
  },

  async createStockNote(symbol: string, name: string, summary: string): Promise<Note> {
    if (isTauriRuntime()) {
      return invoke<Note>("create_stock_note", { symbol, name, summary });
    }
    const created = await this.createNote({
      title: `${name} (${symbol.toUpperCase()}) 盯盘笔记`,
      content: summary,
    });
    return this.updateNote({ id: created.id, tags: ["盯盘", "A股"] });
  },

  // ---- v0.3.12 Batch 1: Crash Recovery Drafts & Hub Window Memory ----
  async listRecoveryDrafts(): Promise<RecoveryDraft[]> {
    if (isTauriRuntime()) {
      return invoke<RecoveryDraft[]>("list_recovery_drafts");
    }
    const st = loadMock();
    const noteMap = new Map(st.notes.map((n) => [n.id, n]));
    const rawDrafts = loadMockDrafts();
    const valid: RecoveryDraft[] = [];
    let dirty = false;
    for (const [noteId, draft] of Object.entries(rawDrafts)) {
      const note = noteMap.get(noteId);
      if (
        !note ||
        note.deleted ||
        note.locked ||
        (note.title === draft.title && note.content === draft.content)
      ) {
        delete rawDrafts[noteId];
        dirty = true;
        continue;
      }
      valid.push(draft);
    }
    if (dirty) saveMockDrafts(rawDrafts);
    valid.sort((a, b) => b.saved_at.localeCompare(a.saved_at));
    return valid;
  },

  async getRecoveryDraft(noteId: string): Promise<RecoveryDraft | null> {
    if (isTauriRuntime()) {
      return invoke<RecoveryDraft | null>("get_recovery_draft", { noteId });
    }
    const list = await this.listRecoveryDrafts();
    return list.find((d) => d.note_id === noteId) ?? null;
  },

  async saveRecoveryDraft(noteId: string, title: string, content: string): Promise<boolean> {
    if (isTauriRuntime()) {
      return invoke<boolean>("save_recovery_draft", { noteId, title, content });
    }
    const st = loadMock();
    const note = st.notes.find((n) => n.id === noteId);
    if (!note || note.deleted || note.locked) {
      clearMockDraft(noteId);
      return false;
    }
    if (note.title === title && note.content === content) {
      clearMockDraft(noteId);
      return false;
    }
    const drafts = loadMockDrafts();
    drafts[noteId] = {
      note_id: noteId,
      title,
      content,
      base_updated_at: note.updated_at,
      saved_at: new Date().toISOString(),
    };
    saveMockDrafts(drafts);
    return true;
  },

  async clearRecoveryDraft(noteId: string, expected: RecoveryDraft): Promise<void> {
    if (isTauriRuntime()) {
      return invoke("clear_recovery_draft", { noteId, expected });
    }
    clearMockDraft(noteId);
  },

  async saveRecoveryDraftAsCopy(noteId: string, openWindow: boolean, expected: RecoveryDraft): Promise<Note> {
    if (isTauriRuntime()) {
      return invoke<Note>("save_recovery_draft_as_copy", { noteId, openWindow, expected });
    }
    const draft = await this.getRecoveryDraft(noteId);
    if (!draft) throw new Error("未找到可另存的未提交草稿");
    const orig = await this.getNote(noteId);
    const baseTitle = draft.title.trim() || "无标题便签";
    const created = await this.createNote({
      skin: orig?.skin,
      title: `${baseTitle}（恢复副本）`,
      content: draft.content,
      openWindow,
    });
    const copy = orig
      ? await this.updateNote({
          id: created.id,
          skin: orig.skin,
          paper_color: orig.paper_color,
          celadon_watermark: orig.celadon_watermark,
          ink_variant: orig.ink_variant,
          ink_watermark: orig.ink_watermark,
          workspace: orig.workspace,
          tags: [...orig.tags],
          pinned: false,
          font_size: orig.font_size,
        })
      : created;
    clearMockDraft(noteId);
    return copy;
  },

  async saveHubWindowState(): Promise<HubWindowState | null> {
    if (isTauriRuntime()) {
      return invoke<HubWindowState | null>("save_hub_window_state");
    }
    return null;
  },

  async closeCurrentWindow(): Promise<void> {
    if (!isTauriRuntime()) return;
    try {
      await invoke("close_current_window");
      return;
    } catch {
      // Fall back to direct window APIs if IPC command fails.
    }
    try {
      const win = getCurrentWindow();
      const label = win.label;
      await win.hide();
      if (!["hub", "quick-capture", "clipboard-panel"].includes(label)) {
        try {
          await win.destroy();
        } catch {
          await win.close();
        }
      }
    } catch {
      // ignore final fallback error
    }
  },
};
