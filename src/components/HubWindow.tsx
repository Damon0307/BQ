import { flushMemos } from "./StockMemo";
import { BackupImport } from "./BackupImport";
import {Landscape,useView} from "./Seasons";
import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  ArchiveRestore,
  Bell,
  CalendarDays,
  Camera,
  CheckSquare,
  ChevronDown,
  ChevronUp,
  Clipboard,
  Compass,
  Download,
  ExternalLink,
  EyeOff,
  FileDiff,
  FolderOpen,
  Ghost,
  Layers,
  LayoutGrid,
  Lock,
  Minus,
  Square,
  Copy,
  PanelRight,
  Pin,
  Plus,
  RotateCcw,
  Search,
  Settings,
  Sparkles,
  StickyNote,
  Tag,
  Trash2,
  X,
  Zap,
} from "lucide-react";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { listen } from "@tauri-apps/api/event";
import { api, errorMessage, isTauriRuntime } from "../lib/api";
import { SerialTaskQueue } from "../lib/asyncQueue";
import { getLunarInfo } from "../lib/lunar";
import { getBuiltInTemplates, NoteTemplate } from "../lib/templates";
import { startWindowDragSafely } from "../lib/window";
import {
  AppConfig,
  BackupInfo,
  ClipboardItem,
  MarketConfig,
  MarketSnapshot,
  Note,
  PriceAlertLog,
  RecoveryDraft,
  Reminder,
  ShortcutConfig,
  SkinId,
  TodoItem,
} from "../types";
import { NoteSummary } from "./NoteImage";
import { CalendarTimelineView } from "./CalendarTimelineView";
import { ClipboardPanel } from "./ClipboardPanel";
import { DraftRecoveryDrawer } from "./DraftRecoveryDrawer";
import {
  CeladonSmokeDecorations,
  TibetSnowDecorations,
  VermilionSeal,
} from "./InkDecorations";
import { MarketWatchView } from "./MarketWatchView";
import { SkinPicker } from "./SkinPicker";
import { TodoAggregateView } from "./TodoAggregateView";

type HubTab =
  | "notes"
  | "calendar"
  | "todos"
  | "clipboard"
  | "reminders"
  | "market"
  | "trash"
  | "settings";

interface HubWindowProps {
  onOpenNoteInPreview?: (note: Note) => void;
  onSwitchToDesktopStage?: () => void;
  onOpenQuickCapturePreview?: () => void;
}

const SKIN_BADGE: Record<SkinId, { label: string; dot: string }> = {
  jiangnan:{label:"江南听雨",dot:"#497a83"},
  bamboo:{label:"竹影书斋",dot:"#617342"},
  changan:{label:"长安夜色",dot:"#b88645"},
  "classic-paper": { label: "青瓦炊烟", dot: "#1f766a" },
  "tibet-snow": { label: "雪域圣山", dot: "#14729e" },
  "minimal-light": { label: "极简雾白", dot: "#2563eb" },
  "midnight-dark": { label: "暗夜护眼", dot: "#475569" },
};

const DEFAULT_SHORTCUTS: ShortcutConfig = {
  new_note: "Alt+Shift+N",
  toggle_all: "Alt+Shift+S",
  quick_search: "Alt+Shift+F",
  quick_capture: "Alt+Shift+Space",
  boss_key: "Alt+Shift+Q",
  capture_pin: "Alt+Shift+A",
  clipboard_panel: "Alt+Shift+V",
  unlock_click_through: "Alt+Shift+T",
};

const SHORTCUT_FIELDS: { key: keyof ShortcutConfig; label: string }[] = [
  { key: "quick_capture", label: "全局快速捕获条（一行速记）" },
  { key: "new_note", label: "新建桌面便签" },
  { key: "toggle_all", label: "显隐全部便签" },
  { key: "quick_search", label: "全局快搜 / 管理中心" },
  { key: "boss_key", label: "老板键（隐藏/恢复全部）" },
  { key: "capture_pin", label: "轻量截图贴图" },
  { key: "clipboard_panel", label: "剪贴板历史面板" },
  { key: "unlock_click_through", label: "解除全部鼠标穿透" },
];

const SEAL_PRESETS = ["钉", "静", "悟", "安", "笺", "禅", "慎"];

function formatRecordedShortcut(e: React.KeyboardEvent): string | null {
  const ignored = ["Control", "Shift", "Alt", "Meta"];
  if (ignored.includes(e.key)) return null;
  const parts: string[] = [];
  if (e.ctrlKey) parts.push("Ctrl");
  if (e.altKey) parts.push("Alt");
  if (e.shiftKey) parts.push("Shift");
  if (parts.length === 0) return null;

  let keyName = e.key.length === 1 ? e.key.toUpperCase() : e.key;
  if (keyName === " ") keyName = "Space";
  parts.push(keyName);
  return parts.join("+");
}

export const HubWindow: React.FC<HubWindowProps> = ({
  onOpenNoteInPreview,
  onSwitchToDesktopStage,
  onOpenQuickCapturePreview,
}) => {
  const [maximized,setMaximized] = useState(false);
  useEffect(()=>{
    if (!isTauriRuntime()) return;
    const win=getCurrentWindow();
    let disposed=false;
    const sync=()=>void win.isMaximized().then(value=>{
      if (!disposed) setMaximized(value);
    }).catch(()=>{});
    sync();
    const off=win.onResized(sync);
    return ()=>{disposed=true;void off.then(fn=>fn());};
  },[]);
  const toggleMax = async () => {
    if (!isTauriRuntime()) return;
    try {
      const win=getCurrentWindow();
      if (await win.isMaximized()) await win.unmaximize();
      else await win.maximize();
      setMaximized(await win.isMaximized());
      void api.saveHubWindowState().catch(() => {});
    } catch { showToast("窗口大小调整失败，请重试"); }
  };
  const [tab, setTab] = useState<HubTab>("notes");
  const [notes, setNotes] = useState<Note[]>([]);
  const [trashNotes, setTrashNotes] = useState<Note[]>([]);
  const [todos, setTodos] = useState<TodoItem[]>([]);
  const [clipboard, setClipboard] = useState<ClipboardItem[]>([]);
  const [reminders, setReminders] = useState<Reminder[]>([]);
  const [importEpoch, imported] = useState(0);
  const [backups, setBackups] = useState<BackupInfo[]>([]);
  const [recoveryDrafts, setRecoveryDrafts] = useState<RecoveryDraft[]>([]);
  const [inspectingDraft, setInspectingDraft] = useState<RecoveryDraft | null>(null);
  const [marketSnapshot, setMarketSnapshot] = useState<MarketSnapshot | null>(null);
  const [config, setConfig] = useState<AppConfig | null>(null);
  const [query, setQuery] = useState("");
  const [skinFilter, setSkinFilter] = useState<SkinId | "all">("all");
  const [tagFilter, setTagFilter] = useState<string | null>(null);
  const [showTemplates, setShowTemplates] = useState(false);
  const [addingWs, setAddingWs] = useState(false);
  const [wsDraft, setWsDraft] = useState("");
  const [recordingKey, setRecordingKey] = useState<keyof ShortcutConfig | null>(null);
  const [creatingNote, setCreatingNote] = useState(false);
  const [fontSizeDraft, setFontSizeDraft] = useState(16);
  const [sealDraft, setSealDraft] = useState("钉");
  const [portableExpanded, setPortableExpanded] = useState(false);
  const [toast, setToast] = useState<string>("");

  const configRef = useRef<AppConfig | null>(null);
  const [configSaveQueue] = useState(() => new SerialTaskQueue());
  const refreshSeqRef = useRef(0);
  const searchInputRef = useRef<HTMLInputElement | null>(null);
  const toastTimerRef = useRef<number | null>(null);
  const refreshTimerRef = useRef<number | null>(null);
  const fontDraftTimerRef = useRef<number | null>(null);
  const sealDraftTimerRef = useRef<number | null>(null);
  const templatesMenuRef = useRef<HTMLDivElement | null>(null);
  const templates = useMemo(() => getBuiltInTemplates(), []);
  const lunar = useMemo(() => getLunarInfo(), []);

  useEffect(() => {
    if (!config) return;
    if (!fontDraftTimerRef.current) setFontSizeDraft(config.default_font_size ?? 16);
    if (!sealDraftTimerRef.current) setSealDraft(config.seal_char ?? "钉");
  }, [config?.default_font_size, config?.seal_char]);

  const showToast = useCallback((msg: string) => {
    setToast(msg);
    if (toastTimerRef.current) window.clearTimeout(toastTimerRef.current);
    toastTimerRef.current = window.setTimeout(() => {
      toastTimerRef.current = null;
      setToast("");
    }, 2400);
  }, []);

  useEffect(() => {
    return () => {
      if (toastTimerRef.current) window.clearTimeout(toastTimerRef.current);
      if (refreshTimerRef.current) window.clearTimeout(refreshTimerRef.current);
      if (fontDraftTimerRef.current) window.clearTimeout(fontDraftTimerRef.current);
      if (sealDraftTimerRef.current) window.clearTimeout(sealDraftTimerRef.current);
    };
  }, []);

  // Close template dropdown when clicking outside or pressing Escape
  useEffect(() => {
    if (!showTemplates) return;
    const onPointerDown = (e: MouseEvent) => {
      if (
        templatesMenuRef.current &&
        !templatesMenuRef.current.contains(e.target as Node)
      ) {
        setShowTemplates(false);
      }
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") setShowTemplates(false);
    };
    document.addEventListener("mousedown", onPointerDown);
    window.addEventListener("keydown", onKeyDown);
    return () => {
      document.removeEventListener("mousedown", onPointerDown);
      window.removeEventListener("keydown", onKeyDown);
    };
  }, [showTemplates]);

  const refreshAll = useCallback(async () => {
    const seq = ++refreshSeqRef.current;
    try {
      const [
        allWithDeleted,
        todoList,
        clipList,
        remList,
        backupList,
        cfg,
        marketSnap,
        draftList,
      ] = await Promise.all([
        api.listNotes(true),
        api.listTodos(),
        api.listClipboard(),
        api.listReminders(),
        api.listBackups(),
        api.getConfig(),
        api.getMarketSnapshot(),
        api.listRecoveryDrafts(),
      ]);
      // Ignore stale full-refresh responses that finish after a newer refresh has started.
      if (seq !== refreshSeqRef.current) return;
      setNotes(allWithDeleted.filter((n) => !n.deleted));
      setTrashNotes(allWithDeleted.filter((n) => n.deleted));
      setTodos(todoList);
      setClipboard(clipList);
      setReminders(remList);
      setBackups(backupList);
      setRecoveryDrafts(draftList);
      configRef.current = cfg;
      setConfig(cfg);
      setMarketSnapshot(marketSnap);
    } catch (err) {
      console.error("Failed to refresh hub data:", err);
    }
  }, []);

  const handleRestoreRecoveryDraft = async (draft: RecoveryDraft) => {
    await api.updateNote({
      id: draft.note_id,
      title: draft.title,
      content: draft.content,
    }, draft);
    setInspectingDraft(null);
    await refreshAll();
    showToast("已恢复未提交草稿到原便签");
  };

  const handleSaveRecoveryDraftAsCopy = async (draft: RecoveryDraft) => {
    const copy = await api.saveRecoveryDraftAsCopy(draft.note_id, true, draft);
    setInspectingDraft(null);
    await refreshAll();
    if (!isTauriRuntime() && onOpenNoteInPreview) {
      onOpenNoteInPreview(copy);
    }
    showToast(`已另存为副本「${copy.title}」，原便签未改动`);
  };

  const handleDiscardRecoveryDraft = async (draft: RecoveryDraft) => {
    await api.clearRecoveryDraft(draft.note_id, draft);
    setInspectingDraft(null);
    await refreshAll();
    showToast("已放弃该未提交草稿");
  };

  useEffect(() => {
    void refreshAll();
  }, [refreshAll]);

  useEffect(() => {
    if (!isTauriRuntime()) return;
    let cancelled = false;
    let unsubs: (() => void)[] = [];
    const scheduleRefresh = () => {
      if (refreshTimerRef.current) window.clearTimeout(refreshTimerRef.current);
      refreshTimerRef.current = window.setTimeout(() => {
        refreshTimerRef.current = null;
        if (!cancelled) void refreshAll();
      }, 150);
    };
    void Promise.all([
      listen("bq://notes-changed", scheduleRefresh),
      listen("bq://clipboard-updated", () => {
        void api
          .listClipboard()
          .then((list) => {
            if (!cancelled) setClipboard(list);
          })
          .catch(() => {});
      }),
      listen("bq://reminders-changed", () => {
        void api
          .listReminders()
          .then((list) => {
            if (!cancelled) setReminders(list);
          })
          .catch(() => {});
      }),
      listen<MarketSnapshot>("bq://market-updated", (ev) => {
        if (!cancelled) setMarketSnapshot(ev.payload);
      }),
      listen<PriceAlertLog>("bq://market-alert-fired", (ev) => {
        if (!cancelled) {
          showToast(
            `自命不凡 · ${ev.payload.stock_name} 触价 ${ev.payload.triggered_price.toFixed(2)}`
          );
        }
      }),
      listen("bq://focus-search", () => {
        setTab("notes");
        requestAnimationFrame(() => searchInputRef.current?.focus());
      }),
    ]).then((list) => {
      if (cancelled) {
        list.forEach((u) => u());
      } else {
        unsubs = list;
      }
    });
    return () => {
      cancelled = true;
      if (refreshTimerRef.current) {
        window.clearTimeout(refreshTimerRef.current);
        refreshTimerRef.current = null;
      }
      unsubs.forEach((u) => u());
    };
  }, [refreshAll, showToast]);

  const [searchResults, setSearchResults] = useState<Note[] | null>(null);
  useEffect(() => {
    if (!query.trim()) {
      setSearchResults(null);
      return;
    }
    let active = true;
    const timer = window.setTimeout(() => {
      void api
        .searchNotes(query)
        .then((list) => {
          if (active) setSearchResults(list);
        })
        .catch(() => {});
    }, 120);
    return () => {
      active = false;
      window.clearTimeout(timer);
    };
  }, [query]);

  const activeWorkspace = config?.active_workspace || "全部";
  const workspaces = config?.workspaces?.length
    ? config.workspaces
    : ["默认", "工作", "生活", "灵感"];

  const tagCounts = useMemo(() => {
    const map = new Map<string, number>();
    for (const n of notes) {
      for (const t of n.tags) {
        map.set(t, (map.get(t) ?? 0) + 1);
      }
    }
    return Array.from(map.entries()).sort((a, b) => b[1] - a[1]);
  }, [notes]);

  const displayedNotes = (searchResults ?? notes).filter((n) => {
    if (activeWorkspace !== "全部" && (n.workspace || "默认") !== activeWorkspace) {
      return false;
    }
    if (skinFilter !== "all" && n.skin !== skinFilter) return false;
    if (tagFilter && !n.tags.includes(tagFilter)) return false;
    return true;
  });

  const view=useView(config?.appearance);
  const activeSkin: SkinId = config?.default_skin ?? "classic-paper";
  const isTibetSnow = activeSkin === "tibet-snow";
  const isCeladon = activeSkin === "classic-paper";
  const sealChar = (config?.seal_char || "钉").trim().slice(0, 1) || "钉";

  const handleCreateNote = async (skin?: SkinId) => {
    if (creatingNote) return;
    setCreatingNote(true);
    try {
      const created = await api.createNote({ skin, openWindow: true });
      await refreshAll();
      onOpenNoteInPreview?.(created);
      showToast("已新建便签并打开桌面窗口");
    } catch {
      showToast("新建便签失败，请稍后重试");
    } finally {
      setCreatingNote(false);
    }
  };

  const handleCreateFromTemplate = async (tpl: NoteTemplate) => {
    setShowTemplates(false);
    try {
      const created = await api.createNote({
        skin: tpl.skin,
        title: tpl.title,
        content: tpl.content,
        openWindow: true,
      });
      const withTags = await api.updateNote({ id: created.id, tags: tpl.tags });
      await refreshAll();
      onOpenNoteInPreview?.(withTags);
      showToast(`已按「${tpl.name}」模板创建便签`);
    } catch {
      showToast("模板创建失败，请稍后重试");
    }
  };

  const handleCreateNoteForDate = async (dateKey: string) => {
    try {
      const created = await api.createNote({
        title: `每日记录 · ${dateKey}`,
        content: `> ${dateKey} 随手记\n\n- [ ] `,
        openWindow: true,
      });
      const withTags = await api.updateNote({ id: created.id, tags: ["日志"] });
      await refreshAll();
      onOpenNoteInPreview?.(withTags);
      showToast(`已新建 ${dateKey} 记录并打开便签窗口`);
    } catch {
      showToast("创建记录失败，请稍后重试");
    }
  };

  const handleOpenNote = async (note: Note) => {
    try {
      if (isTauriRuntime()) {
        await api.openNoteWindow(note.id);
      } else {
        onOpenNoteInPreview?.(note);
      }
    } catch {
      showToast("打开便签窗口失败");
    }
  };

  const handleSwitchWorkspace = async (ws: string) => {
    try {
      await api.switchWorkspace(ws);
      await refreshAll();
      showToast(ws === "全部" ? "已切换至全部工作区" : `已筛选分组：${ws}`);
    } catch {
      showToast("切换分组失败");
    }
  };

  const handleAddWorkspace = async () => {
    const clean = wsDraft.trim();
    if (!clean || !config) {
      setAddingWs(false);
      return;
    }
    await handleUpdateConfig((prev) => ({
      workspaces: prev.workspaces.includes(clean)
        ? prev.workspaces
        : [...prev.workspaces, clean],
    }));
    setWsDraft("");
    setAddingWs(false);
  };

  const handleArrange = async (layout: "right" | "grid") => {
    try {
      const count = await api.arrangeNotes(layout);
      showToast(
        count > 0
          ? `已将 ${count} 张桌面便签${layout === "right" ? "靠右整齐平铺" : "网格平铺"}`
          : "当前没有已打开的桌面便签窗口"
      );
    } catch {
      showToast("整理平铺失败");
    }
  };

  const handleToggleTodo = async (todo: TodoItem) => {
    try {
      await api.toggleTodo(todo.note_id, todo.line_number, !todo.checked);
      await refreshAll();
    } catch {
      showToast("更新待办状态失败");
    }
  };

  const handleCreateBackup = async () => {
    try {
      await flushMemos();
      const info = await api.createBackup();
      await refreshAll();
      showToast(`备份完成：${info.filename}`);
    } catch (e) {
      showToast(e instanceof Error ? e.message : errorMessage(e, "创建备份失败"));
    }
  };

  const handleOpenPortableDir = async () => {
    try {
      const path = await api.openPortableDir();
      showToast(`便携数据目录：${path}`);
    } catch {
      showToast("无法打开便携数据目录");
    }
  };

  const handleUnlockAllClickThrough = async () => {
    try {
      await api.unlockClickThroughAll();
      await refreshAll();
      showToast("已解除所有便签的鼠标穿透状态");
    } catch {
      showToast("解除穿透失败");
    }
  };

  // Serialize config writes and merge each patch against the LATEST persisted configRef so
  // rapid consecutive edits (e.g. changing two toggles quickly) never overwrite each other
  // with stale closure snapshots.
  const handleUpdateConfig = (
    patch: Partial<AppConfig> | ((prev: AppConfig) => Partial<AppConfig>)
  ): Promise<void> => {
    return configSaveQueue.enqueue(async () => {
      const cur = configRef.current;
      if (!cur) return;
      const partial = typeof patch === "function" ? patch(cur) : patch;
      try {
        const saved = await api.saveConfig({ ...cur, ...partial });
        configRef.current = saved;
        setConfig(saved);
        if (saved.ui_scale) {
          document.documentElement.dataset.uiScale = saved.ui_scale;
        }
        showToast("设置已保存并立即生效");
      } catch (err) {
        showToast(errorMessage(err, "保存设置失败"));
      }
    });
  };

  const handleApplyFontSizeToAll = async (size: number) => {
    try {
      const count = await api.applyFontSizeToAllNotes(size);
      await refreshAll();
      showToast(
        count > 0
          ? `已将 ${count} 条便签的正文字号统一调整为 ${size}px`
          : `全部便签均已为 ${size}px`
      );
    } catch {
      showToast("批量调整字号失败");
    }
  };

  // Best-effort Screen Wake Lock fallback in browser preview mode (Windows desktop uses Win32 SetThreadExecutionState)
  useEffect(() => {
    if (isTauriRuntime() || !config?.prevent_sleep) return;
    let sentinel: { release?: () => Promise<void> } | null = null;
    let cancelled = false;
    const nav = navigator as Navigator & {
      wakeLock?: { request: (type: "screen") => Promise<{ release: () => Promise<void> }> };
    };
    const requestLock = async () => {
      try {
        if (nav.wakeLock && !cancelled && document.visibilityState === "visible") {
          sentinel = await nav.wakeLock.request("screen");
        }
      } catch {
        // Ignore browsers/iframes blocking wake lock
      }
    };
    void requestLock();
    const onVis = () => {
      if (document.visibilityState === "visible" && !sentinel) {
        void requestLock();
      }
    };
    document.addEventListener("visibilitychange", onVis);
    return () => {
      cancelled = true;
      document.removeEventListener("visibilitychange", onVis);
      void sentinel?.release?.().catch(() => {});
    };
  }, [config?.prevent_sleep]);

  const handleUpdateMarketConfig = async (patch: Partial<MarketConfig>) => {
    if (!configRef.current) return;
    await handleUpdateConfig((prev) => ({
      market: {
        source_mode: prev.market?.source_mode ?? "auto",
        refresh_interval_secs: prev.market?.refresh_interval_secs ?? 10,
        trading_hours_only: prev.market?.trading_hours_only ?? true,
        color_scheme: prev.market?.color_scheme ?? "soft-cn",
        sort_mode: prev.market?.sort_mode ?? "default",
        chart_scale_mode: prev.market?.chart_scale_mode ?? "auto",
        ...patch,
      },
    }));
    try {
      const snap = await api.getMarketSnapshot();
      setMarketSnapshot(snap);
    } catch {
      showToast("刷新盯盘数据失败");
    }
  };

  const pendingTodoCount = todos.filter((t) => !t.checked).length;
  const unreadMarketAlerts = (marketSnapshot?.alert_logs ?? []).filter((l) => !l.read).length;

  return (
    <div
      className="bq-skin bq-hub flex h-full w-full flex-col"
      data-phase={view.phase} data-season={view.season}
      data-density={config?.appearance?.density}
      data-skin={activeSkin}
      data-paper={config?.default_paper_color ?? "celadon"}
      data-ink-variant={config?.default_ink_variant ?? "glacier"}
      data-ink-font={config?.ink_font_style ?? "sans"}
    >
      {((isTibetSnow&&config?.default_ink_watermark!=="none")||(isCeladon&&config?.default_celadon_watermark!=="none")||["jiangnan","bamboo","changan"].includes(activeSkin))&&<Landscape skin={activeSkin} {...view}/>}
      {isTibetSnow && (
        <TibetSnowDecorations
          watermark={config?.default_ink_watermark ?? "peaks"}
          variant={config?.default_ink_variant ?? "glacier"}
        />
      )}
      {isCeladon && (
        <CeladonSmokeDecorations
          tone={config?.default_paper_color ?? "celadon"}
          watermark={config?.default_celadon_watermark ?? "smoke"}
        />
      )}

      {/* Top Window Chrome */}
      <header
        className="bq-drag-region relative z-20 flex h-14 shrink-0 items-center justify-between px-5"
        style={{
          background: "var(--bq-bg-header)",
          borderBottom: "1px solid var(--bq-border)",
        }}
        onMouseDown={(e) => void startWindowDragSafely(e)}
        onDoubleClick={(e)=>{
          if (!(e.target as Element).closest(".bq-no-drag,button,input")) void toggleMax();
        }}
      >
        <div className="flex min-w-0 items-center gap-3 overflow-hidden whitespace-nowrap">
          <VermilionSeal char={sealChar} title="BQ 便携便签 v1.0.4" />
          <div>
            <div className="flex items-center gap-2.5">
              <span
                className="text-base font-bold leading-none"
                style={{ fontFamily: "var(--bq-font-title)" }}
              >
                BQ 便携便签
              </span>
              {(config?.show_lunar_calendar ?? true) && (
                <span
                  className="hidden rounded-full px-2.5 py-0.5 text-xs lg:inline-block"
                  style={{
                    background: "var(--bq-accent-soft)",
                    color: "var(--bq-accent)",
                  }}
                  title={lunar.poeticHint}
                >
                  {lunar.lunarYear}
                  {lunar.lunarDate} · {lunar.solarTerm}
                </span>
              )}
            </div>
            <div className="mt-1 text-xs opacity-65">
              {(config?.show_lunar_calendar ?? true)
                ? lunar.poeticHint
                : "v1.0.4 绿色便携 · 独立 Markdown + SQLite 索引"}
            </div>
          </div>
        </div>

        {/* Quick Global Actions */}
        <div
          className="bq-no-drag relative flex shrink-0 items-center gap-1 whitespace-nowrap lg:gap-2 max-lg:[&_button]:px-1.5"
          onMouseDown={(e) => e.stopPropagation()}
        >
          {!isTauriRuntime() && onSwitchToDesktopStage && (
            <button
              type="button"
              onClick={onSwitchToDesktopStage}
              className="rounded-lg border px-2.5 py-1.5 text-[13px] font-medium transition hover:bg-black/10 cursor-pointer"
              style={{
                borderColor: "var(--bq-accent)",
                color: "var(--bq-accent)",
              }}
            >
              桌面视图
            </button>
          )}

          <button
            type="button"
            onClick={() => {
              if (isTauriRuntime()) void api.openQuickCapture().catch(() => {});
              else onOpenQuickCapturePreview?.();
            }}
            title="全局快速捕获条（一行速记）"
            className="flex items-center gap-1 rounded-lg border px-2.5 py-1.5 text-[13px] transition hover:bg-black/10 cursor-pointer"
            style={{ borderColor: "var(--bq-border)", background: "var(--bq-surface)" }}
          >
            <Zap size={14} style={{ color: "var(--bq-accent)" }} />
            速记
          </button>

          <button
            type="button"
            disabled={creatingNote}
            onClick={() => void handleCreateNote()}
            title="按当前默认皮肤新建一张桌面便签"
            className="flex items-center gap-1 rounded-lg px-3 py-1.5 text-[13px] font-medium text-white shadow-sm transition opacity-95 hover:opacity-100 disabled:cursor-wait disabled:opacity-60 cursor-pointer"
            style={{ background: "var(--bq-accent)" }}
          >
            <Plus size={14} />
            {creatingNote ? "创建中..." : "新建便签"}
          </button>

          <div ref={templatesMenuRef} className="relative">
            <button
              type="button"
              onClick={() => setShowTemplates((v) => !v)}
              className="flex items-center gap-1 rounded-lg border px-2.5 py-1.5 text-[13px] transition hover:bg-black/10 cursor-pointer"
              style={{
                borderColor: showTemplates ? "var(--bq-accent)" : "var(--bq-border)",
                background: showTemplates ? "var(--bq-accent-soft)" : "var(--bq-surface)",
                color: showTemplates ? "var(--bq-accent)" : "var(--bq-text)",
              }}
              title="从精选模板快速新建便签"
            >
              <Sparkles size={14} />
              模板
            </button>

            {showTemplates && (
              <div
                className="absolute top-11 right-0 z-50 w-72 rounded-xl border p-2.5 text-sm shadow-2xl"
                style={{
                  background: "var(--bq-bg)",
                  borderColor: "var(--bq-border)",
                }}
              >
                <div className="mb-1.5 px-2 text-xs font-semibold opacity-70">
                  一键模板新建
                </div>
              <div className="space-y-1">
                {templates.map((tpl) => (
                  <button
                    key={tpl.id}
                    type="button"
                    onClick={() => void handleCreateFromTemplate(tpl)}
                    className="flex w-full items-center justify-between rounded-lg px-2.5 py-2 text-left transition hover:bg-black/10 cursor-pointer"
                  >
                    <div>
                      <div className="font-semibold">{tpl.name}</div>
                      <div className="text-xs opacity-65">{tpl.desc}</div>
                    </div>
                    <span
                      className="h-3 w-3 rounded-full"
                      style={{ background: SKIN_BADGE[tpl.skin].dot }}
                    />
                  </button>
                ))}
              </div>
              </div>
            )}
          </div>

          <button
            type="button"
            onClick={() => void handleArrange("right")}
            title="一键整理：将桌面便签靠右整齐平铺"
            className="rounded-lg border p-2 transition hover:bg-black/10 cursor-pointer"
            style={{ borderColor: "var(--bq-border)" }}
          >
            <PanelRight size={15} />
          </button>

          <button
            type="button"
            onClick={() => void handleArrange("grid")}
            title="一键整理：将桌面便签网格平铺"
            className="rounded-lg border p-2 transition hover:bg-black/10 cursor-pointer"
            style={{ borderColor: "var(--bq-border)" }}
          >
            <LayoutGrid size={15} />
          </button>

          <button
            type="button"
            onClick={() => void api.startCapturePin().catch(() => showToast("截图贴图启动失败"))}
            title="轻量截图贴图"
            className="rounded-lg border p-2 transition hover:bg-black/10 cursor-pointer"
            style={{ borderColor: "var(--bq-border)" }}
          >
            <Camera size={15} />
          </button>

          <button
            type="button"
            onClick={() => void handleUnlockAllClickThrough()}
            title="解除所有便签鼠标穿透"
            className="rounded-lg border p-2 transition hover:bg-black/10 cursor-pointer"
            style={{ borderColor: "var(--bq-border)" }}
          >
            <Ghost size={15} />
          </button>

          <button
            type="button"
            onClick={() => void api.triggerBossKey().catch(() => showToast("老板键执行失败"))}
            title="老板键：一键隐藏/恢复全部窗口"
            className="rounded-lg border p-2 transition hover:bg-black/10 cursor-pointer"
            style={{ borderColor: "var(--bq-border)" }}
          >
            <EyeOff size={15} />
          </button>

          {isTauriRuntime() && (
            <>
              <button
                type="button"
                onClick={() => void getCurrentWindow().minimize().catch(() => {})}
                className="ml-1 rounded p-2 opacity-75 hover:bg-black/10 hover:opacity-100 cursor-pointer"
                title="最小化"
              >
                <Minus size={15} />
              </button>
              <button type="button" onClick={()=>void toggleMax()}
                title={maximized?"还原窗口":"最大化"}
                aria-label={maximized?"还原窗口":"最大化"}
                className="rounded p-2 opacity-75 hover:bg-black/10 hover:opacity-100 cursor-pointer">
                {maximized ? <Copy size={14}/> : <Square size={14}/>}
              </button>
              <button
                type="button"
                onClick={() => void api.closeCurrentWindow()}
                className="rounded p-2 opacity-75 hover:bg-black/10 hover:opacity-100 cursor-pointer"
                title="隐藏到系统托盘"
              >
                <X size={15} />
              </button>
            </>
          )}
        </div>
      </header>

      {/* Uncommitted Draft Recovery Banner (only rendered when uncommitted drafts actually exist) */}
      {recoveryDrafts.length > 0 && (
        <div
          role="status"
          data-bq-recovery-banner="hub"
          className="bq-no-drag relative z-20 flex flex-wrap items-center justify-between gap-2 border-b px-4 py-2 text-xs"
          style={{
            borderColor: "var(--bq-border)",
            background: "var(--bq-accent-soft)",
            color: "var(--bq-text)",
          }}
        >
          <div className="flex min-w-0 items-center gap-2">
            <FileDiff size={15} className="shrink-0" style={{ color: "var(--bq-accent)" }} />
            <span className="truncate font-medium">
              检测到 {recoveryDrafts.length} 份上次退出前未提交的草稿（原便签文件未被覆盖）
            </span>
          </div>
          <div className="flex flex-wrap items-center gap-1.5">
            {recoveryDrafts.slice(0, 3).map((d) => {
              const targetNote = notes.find((n) => n.id === d.note_id);
              const label = targetNote?.title || d.title || "未命名便签";
              return (
                <button
                  key={d.note_id}
                  type="button"
                  onClick={() => setInspectingDraft(d)}
                  className="inline-flex items-center gap-1 rounded-md border px-2.5 py-1 text-xs font-medium transition hover:opacity-90 cursor-pointer"
                  style={{
                    borderColor: "var(--bq-accent)",
                    background: "var(--bq-bg)",
                    color: "var(--bq-accent)",
                  }}
                >
                  对比与另存：{label.slice(0, 12)}
                </button>
              );
            })}
          </div>
        </div>
      )}

      {/* Main Content Layout */}
      <div className="relative z-10 flex min-h-0 flex-1">
        {/* Left Navigation Sidebar */}
        <aside
          className="flex w-44 lg:w-52 shrink-0 flex-col justify-between overflow-y-auto border-r p-3"
          style={{
            borderColor: "var(--bq-border)",
            background: "var(--bq-surface)",
          }}
        >
          <nav className="space-y-1.5 text-sm">
            {[
              { id: "notes" as HubTab, label: "全部便签", icon: StickyNote, badge: notes.length },
              {
                id: "calendar" as HubTab,
                label: "日历时间轴",
                icon: CalendarDays,
                badge: 0,
              },
              {
                id: "todos" as HubTab,
                label: "待办汇总",
                icon: CheckSquare,
                badge: pendingTodoCount,
              },
              {
                id: "clipboard" as HubTab,
                label: "剪贴板历史",
                icon: Clipboard,
                badge: clipboard.length,
              },
              {
                id: "reminders" as HubTab,
                label: "定时提醒",
                icon: Bell,
                badge: reminders.filter((r) => r.enabled).length,
              },
              {
                id: "market" as HubTab,
                label: "自命不凡",
                icon: Compass,
                badge: unreadMarketAlerts,
              },
              {
                id: "trash" as HubTab,
                label: "回收站",
                icon: Trash2,
                badge: trashNotes.length,
              },
              { id: "settings" as HubTab, label: "皮肤与排版设置", icon: Settings, badge: 0 },
            ].map((item) => {
              const Icon = item.icon;
              const active = tab === item.id;
              return (
                <button
                  key={item.id}
                  type="button"
                  onClick={() => setTab(item.id)}
                  className="flex w-full items-center justify-between rounded-lg px-3 py-2.5 font-medium transition cursor-pointer"
                  style={{
                    background: active ? "var(--bq-accent-soft)" : "transparent",
                    color: active ? "var(--bq-accent)" : "var(--bq-text)",
                  }}
                >
                  <span className="flex items-center gap-2.5">
                    <Icon size={16} />
                    {item.label}
                  </span>
                  {item.badge > 0 && (
                    <span
                      className="rounded-full px-2 py-0.5 text-xs font-medium"
                      style={{
                        background: active
                          ? "var(--bq-accent)"
                          : "rgba(120, 113, 108, 0.16)",
                        color: active ? "#fff" : "var(--bq-text-muted)",
                      }}
                    >
                      {item.badge}
                    </span>
                  )}
                </button>
              );
            })}
          </nav>

          <div
            className="mt-2 rounded-xl border text-xs"
            style={{ borderColor: "var(--bq-border)" }}
          >
            <button
              type="button"
              data-bq-portable-toggle="true"
              aria-expanded={portableExpanded}
              onClick={() => setPortableExpanded((v) => !v)}
              title={portableExpanded ? "收起便携目录与备份操作" : "展开查看便携目录与备份/导入"}
              className="flex w-full items-center justify-between rounded-xl px-3 py-2 font-semibold opacity-85 transition hover:bg-black/5 hover:opacity-100 cursor-pointer"
            >
              <span className="flex items-center gap-1.5">
                <FolderOpen size={13} />
                便携目录
              </span>
              {portableExpanded ? <ChevronUp size={13} /> : <ChevronDown size={13} />}
            </button>
            {portableExpanded && (
              <div
                className="space-y-2 border-t px-3 pb-3 pt-2.5"
                style={{ borderColor: "var(--bq-border)" }}
              >
                <div className="flex items-center justify-between gap-1.5">
                  <div
                    className="min-w-0 flex-1 truncate font-mono text-[11px] opacity-70"
                    title={config?.portable_dir}
                  >
                    {config?.portable_dir || "./data"}
                  </div>
                  <button
                    type="button"
                    onClick={() => void handleOpenPortableDir()}
                    title="在资源管理器中打开 ./data 目录"
                    className="shrink-0 rounded p-1 opacity-75 hover:bg-black/10 hover:opacity-100 cursor-pointer"
                  >
                    <ExternalLink size={12} />
                  </button>
                </div>
                <button
                  type="button"
                  onClick={() => void handleCreateBackup()}
                  className="flex w-full items-center justify-center gap-1.5 rounded-lg border py-1.5 text-xs font-medium transition hover:bg-black/10 cursor-pointer"
                  style={{ borderColor: "var(--bq-border)" }}
                >
                  <Download size={12} />
                  立即备份 (.zip)
                </button>
                <BackupImport refresh={async () => { imported(n=>n+1); await refreshAll(); }}/>
              </div>
            )}
          </div>
        </aside>

        {/* Right Workspace Panel */}
        <main className="min-w-0 flex-1 overflow-y-auto p-5">
          {tab === "notes" && (
            <div className="flex h-full flex-col gap-4">
              {/* Desktop Workspace Scene Switcher */}
              <div className="flex flex-wrap items-center gap-2 text-[13px]">
                <span className="flex items-center gap-1.5 font-medium opacity-70">
                  <Layers size={14} />
                  桌面分组：
                </span>
                {["全部", ...workspaces].map((ws) => {
                  const active = activeWorkspace === ws;
                  return (
                    <button
                      key={ws}
                      type="button"
                      onClick={() => void handleSwitchWorkspace(ws)}
                      className="rounded-lg border px-3 py-1 font-medium transition cursor-pointer"
                      style={{
                        borderColor: active ? "var(--bq-accent)" : "var(--bq-border)",
                        background: active ? "var(--bq-accent-soft)" : "var(--bq-surface)",
                        color: active ? "var(--bq-accent)" : "var(--bq-text)",
                      }}
                    >
                      {ws}
                    </button>
                  );
                })}
                {addingWs ? (
                  <input
                    type="text"
                    value={wsDraft}
                    onChange={(e) => setWsDraft(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === "Enter") void handleAddWorkspace();
                      if (e.key === "Escape") setAddingWs(false);
                    }}
                    onBlur={() => void handleAddWorkspace()}
                    autoFocus
                    placeholder="新分组名"
                    className="w-24 rounded-lg border px-2.5 py-1 text-[13px] outline-none"
                    style={{
                      borderColor: "var(--bq-accent)",
                      background: "var(--bq-surface)",
                      color: "var(--bq-text)",
                    }}
                  />
                ) : (
                  <button
                    type="button"
                    onClick={() => setAddingWs(true)}
                    className="rounded-lg border border-dashed px-2.5 py-1 opacity-70 hover:opacity-100 cursor-pointer"
                    style={{ borderColor: "var(--bq-border)" }}
                  >
                    + 新分组
                  </button>
                )}
              </div>

              {/* Search & Skin Filter */}
              <div className="flex flex-wrap items-center gap-2.5">
                <div
                  className="flex min-w-[240px] flex-1 items-center gap-2.5 rounded-xl border px-3.5 py-2.5 text-sm"
                  style={{
                    borderColor: "var(--bq-border)",
                    background: "var(--bq-surface)",
                  }}
                >
                  <Search size={16} className="opacity-55" />
                  <input
                    ref={searchInputRef}
                    type="text"
                    value={query}
                    onChange={(e) => setQuery(e.target.value)}
                    placeholder="SQLite FTS5 全文秒搜标题、正文或标签..."
                    className="w-full bg-transparent outline-none"
                    style={{ color: "var(--bq-text)" }}
                  />
                  {query && (
                    <button
                      type="button"
                      onClick={() => setQuery("")}
                      className="opacity-55 hover:opacity-100 cursor-pointer"
                    >
                      <X size={15} />
                    </button>
                  )}
                </div>

                <div className="flex flex-wrap items-center gap-1.5 text-[13px]">
                  {(
                    [
                      ["all", "全部"],
                      ["classic-paper", "青烟"],
                      ["tibet-snow", "雪山"],
                      ["minimal-light", "雾白"],
                      ["midnight-dark", "暗夜"],["jiangnan","江南"],["bamboo","竹影"],["changan","长安"],
                    ] as const
                  ).map(([id, label]) => (
                    <button
                      key={id}
                      type="button"
                      onClick={() => setSkinFilter(id)}
                      className="rounded-lg border px-3 py-2 font-medium transition cursor-pointer"
                      style={{
                        borderColor:
                          skinFilter === id ? "var(--bq-accent)" : "var(--bq-border)",
                        background:
                          skinFilter === id ? "var(--bq-accent-soft)" : "var(--bq-surface)",
                        color: skinFilter === id ? "var(--bq-accent)" : "var(--bq-text)",
                      }}
                    >
                      {label}
                    </button>
                  ))}
                </div>
              </div>

              {/* Tag Filter Pill Strip */}
              {tagCounts.length > 0 && (
                <div className="flex flex-wrap items-center gap-2 text-xs">
                  <span className="flex items-center gap-1 opacity-65">
                    <Tag size={13} />
                    标签筛选：
                  </span>
                  <button
                    type="button"
                    onClick={() => setTagFilter(null)}
                    className="rounded-full border px-2.5 py-0.5 transition cursor-pointer"
                    style={{
                      borderColor: tagFilter === null ? "var(--bq-accent)" : "var(--bq-border)",
                      background:
                        tagFilter === null ? "var(--bq-accent-soft)" : "var(--bq-surface)",
                      color: tagFilter === null ? "var(--bq-accent)" : "var(--bq-text)",
                    }}
                  >
                    全部
                  </button>
                  {tagCounts.map(([tag, count]) => (
                    <button
                      key={tag}
                      type="button"
                      onClick={() => setTagFilter(tagFilter === tag ? null : tag)}
                      className="rounded-full border px-2.5 py-0.5 transition cursor-pointer"
                      style={{
                        borderColor: tagFilter === tag ? "var(--bq-accent)" : "var(--bq-border)",
                        background:
                          tagFilter === tag ? "var(--bq-accent-soft)" : "var(--bq-surface)",
                        color: tagFilter === tag ? "var(--bq-accent)" : "var(--bq-text)",
                      }}
                    >
                      #{tag} <span className="opacity-65">{count}</span>
                    </button>
                  ))}
                </div>
              )}

              {/* Notes Card Grid */}
              {displayedNotes.length === 0 ? (
                <div
                  className="flex flex-1 flex-col items-center justify-center rounded-xl border border-dashed py-16 text-base opacity-60"
                  style={{ borderColor: "var(--bq-border)" }}
                >
                  当前分组/筛选下暂无便签，点击右上角新建或速记一条吧。
                </div>
              ) : (
                <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-3">
                  {displayedNotes.map((note) => {
                    const badge = SKIN_BADGE[note.skin] ?? SKIN_BADGE["classic-paper"];
                    return (
                      <div
                        key={note.id}
                        onClick={() => void handleOpenNote(note)}
                        className="group relative flex cursor-pointer flex-col justify-between rounded-xl border p-4 transition hover:-translate-y-0.5 hover:shadow-md"
                        style={{
                          borderColor: "var(--bq-border)",
                          background: "var(--bq-surface)",
                        }}
                      >
                        <div>
                          <div className="mb-2 flex items-center justify-between gap-2">
                            <span
                              className="truncate text-base font-semibold leading-snug"
                              style={{ fontFamily: "var(--bq-font-title)" }}
                            >
                              {note.title || "无标题便签"}
                            </span>
                            <div className="flex shrink-0 items-center gap-1.5">
                              {note.pinned && (
                                <Pin
                                  size={14}
                                  className="fill-current"
                                  style={{ color: "var(--bq-accent)" }}
                                />
                              )}
                              {note.locked && (
                                <Lock size={14} style={{ color: "var(--bq-accent)" }} />
                              )}
                              {note.click_through && (
                                <Ghost size={14} style={{ color: "var(--bq-accent)" }} />
                              )}
                            </div>
                          </div>

                          {note.locked && !note.is_unlocked
                            ? <p className="text-sm opacity-75">🔒 已加密，打开后输入密码查看。</p>
                            : <NoteSummary text={note.content}/>} 

                          {note.tags.length > 0 && (
                            <div className="mt-2.5 flex flex-wrap gap-1.5">
                              {note.tags.slice(0, 4).map((t) => (
                                <span
                                  key={t}
                                  className="rounded-full px-2 py-0.5 text-xs"
                                  style={{
                                    background: "var(--bq-accent-soft)",
                                    color: "var(--bq-accent)",
                                  }}
                                >
                                  #{t}
                                </span>
                              ))}
                            </div>
                          )}
                        </div>

                        <div
                          className="mt-3.5 flex items-center justify-between border-t pt-2.5 text-xs opacity-70"
                          style={{ borderColor: "var(--bq-border)" }}
                        >
                          <span className="flex items-center gap-1.5">
                            <span
                              className="inline-block h-2.5 w-2.5 rounded-full"
                              style={{ background: badge.dot }}
                            />
                            {badge.label} · {note.workspace || "默认"}
                          </span>
                          <span>
                            {new Date(note.updated_at).toLocaleString("zh-CN", {
                              month: "2-digit",
                              day: "2-digit",
                              hour: "2-digit",
                              minute: "2-digit",
                            })}
                          </span>
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}
            </div>
          )}

          {tab === "calendar" && (
            <CalendarTimelineView
              notes={notes}
              skinBadge={SKIN_BADGE}
              showLunarCalendar={config?.show_lunar_calendar ?? true}
              onOpenNote={(note) => void handleOpenNote(note)}
              onToggleTodo={(t) => void handleToggleTodo(t)}
              onCreateNoteForDate={(dateKey) => void handleCreateNoteForDate(dateKey)}
            />
          )}

          {tab === "todos" && (
            <TodoAggregateView
              todos={todos}
              onToggle={(t) => void handleToggleTodo(t)}
              onOpenNote={(id) => {
                const target = notes.find((n) => n.id === id);
                if (target) void handleOpenNote(target);
              }}
            />
          )}

          {tab === "clipboard" && (
            <ClipboardPanel
              items={clipboard}
              onRefresh={() => void refreshAll()}
              onConvertedToNote={(note) => {
                void refreshAll();
                onOpenNoteInPreview?.(note);
                showToast("已一键转换为桌面便签");
              }}
            />
          )}

          {tab === "reminders" && (
            <div className="space-y-3.5">
              {config && (
                <label className="flex cursor-pointer items-center justify-between gap-4 rounded-xl border p-4"
                  style={{background:"var(--bq-surface)", borderColor:"var(--bq-border)"}}>
                  <span className="space-y-1">
                    <strong className="block text-sm">喝水活动提醒</strong>
                    <span className="block text-xs leading-5 opacity-75">
                      开启后，BQ 每运行 60 分钟提醒你喝水、起身活动。弹窗 12 秒后自动消失。
                    </span>
                  </span>
                  <input type="checkbox" role="switch" aria-label="喝水活动提醒"
                    checked={config.break_reminder_enabled ?? false}
                    onChange={(e) => void handleUpdateConfig({break_reminder_enabled:e.target.checked})}
                    className="h-5 w-5 shrink-0 accent-[var(--bq-accent)]" />
                </label>
              )}
              <div className="text-sm opacity-75">
                可在任意便签标题栏点击铃铛设置单次/每天/工作日/每周定时提醒。
              </div>
              {reminders.length === 0 ? (
                <div
                  className="rounded-xl border border-dashed py-14 text-center text-sm opacity-60"
                  style={{ borderColor: "var(--bq-border)" }}
                >
                  暂无便签定时提醒。
                </div>
              ) : (
                <div className="space-y-2.5">
                  {reminders.map((rem) => (
                    <div
                      key={rem.id}
                      className="flex items-center justify-between rounded-xl border px-4 py-3 text-sm"
                      style={{
                        borderColor: "var(--bq-border)",
                        background: "var(--bq-surface)",
                      }}
                    >
                      <div>
                        <div className="font-semibold">{rem.note_title}</div>
                        <div className="mt-1 text-xs opacity-75">
                          {new Date(rem.fire_at).toLocaleString("zh-CN")} ·{" "}
                          {rem.repeat_rule === "none"
                            ? "仅一次"
                            : rem.repeat_rule === "daily"
                              ? "每天重复"
                              : rem.repeat_rule === "weekdays"
                                ? "工作日重复"
                                : "每周重复"}
                        </div>
                      </div>
                      <button
                        type="button"
                        onClick={async () => {
                          try {
                            await api.deleteReminder(rem.id);
                            await refreshAll();
                            showToast("已删除提醒");
                          } catch {
                            showToast("删除提醒失败");
                          }
                        }}
                        className="rounded p-2 hover:bg-black/10 cursor-pointer"
                        style={{ color: "var(--bq-danger)" }}
                        title="删除提醒"
                      >
                        <Trash2 size={16} />
                      </button>
                    </div>
                  ))}
                </div>
              )}
            </div>
          )}

          {tab === "market" && (
            <MarketWatchView key={importEpoch}
              snapshot={marketSnapshot}
              isDarkTheme={activeSkin === "midnight-dark"||activeSkin==="changan"||view.phase==="夜晚"}
              onSnapshotChange={setMarketSnapshot}
              onUpdateMarketConfig={handleUpdateMarketConfig}
              onCreatedNote={(note) => {
                void refreshAll();
                onOpenNoteInPreview?.(note);
              }}
              onToast={showToast}
            />
          )}

          {tab === "trash" && (
            <div className="space-y-3.5">
              <div className="flex items-center justify-between text-sm">
                <span className="opacity-75">
                  回收站中的便签仍保留在 `./data/trash/`，可随时一键恢复。
                </span>
                {trashNotes.length > 0 && (
                  <button
                    type="button"
                    onClick={async () => {
                      try {
                        await api.emptyTrash();
                        await refreshAll();
                        showToast("已清空回收站");
                      } catch {
                        showToast("清空回收站失败");
                      }
                    }}
                    className="rounded-lg border px-3 py-1.5 text-sm cursor-pointer"
                    style={{
                      borderColor: "var(--bq-danger)",
                      color: "var(--bq-danger)",
                    }}
                  >
                    清空回收站
                  </button>
                )}
              </div>

              {trashNotes.length === 0 ? (
                <div
                  className="rounded-xl border border-dashed py-14 text-center text-sm opacity-60"
                  style={{ borderColor: "var(--bq-border)" }}
                >
                  回收站空空如也。
                </div>
              ) : (
                <div className="space-y-2.5">
                  {trashNotes.map((n) => (
                    <div
                      key={n.id}
                      className="flex items-center justify-between rounded-xl border px-4 py-3 text-sm"
                      style={{
                        borderColor: "var(--bq-border)",
                        background: "var(--bq-surface)",
                      }}
                    >
                      <div className="min-w-0 flex-1 pr-3">
                        <div className="truncate font-semibold">{n.title}</div>
                        <div className="mt-0.5 truncate text-xs opacity-70">{n.content}</div>
                      </div>
                      <div className="flex shrink-0 items-center gap-2">
                        <button
                          type="button"
                          onClick={async () => {
                            try {
                              await api.restoreNote(n.id);
                              await refreshAll();
                              showToast("已恢复便签");
                            } catch {
                              showToast("恢复便签失败");
                            }
                          }}
                          className="flex items-center gap-1 rounded-lg border px-3 py-1.5 text-xs hover:bg-black/10 cursor-pointer"
                          style={{ borderColor: "var(--bq-border)" }}
                        >
                          <ArchiveRestore size={14} />
                          恢复
                        </button>
                        <button
                          type="button"
                          onClick={async () => {
                            try {
                              await api.permanentDeleteNote(n.id);
                              await refreshAll();
                              showToast("已彻底删除便签");
                            } catch {
                              showToast("彻底删除失败");
                            }
                          }}
                          className="rounded-lg p-2 hover:bg-black/10 cursor-pointer"
                          style={{ color: "var(--bq-danger)" }}
                          title="彻底删除"
                        >
                          <Trash2 size={15} />
                        </button>
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </div>
          )}

          {tab === "settings" && config && (
            <div className="grid grid-cols-1 gap-5 lg:grid-cols-2">
              <section
                className="space-y-4 rounded-xl border p-5"
                style={{
                  borderColor: "var(--bq-border)",
                  background: "var(--bq-surface)",
                }}
              >
                <h3 className="text-base font-bold">默认皮肤与阅读排版</h3>
                <SkinPicker
                  skin={config.default_skin}
                  paperColor={config.default_paper_color}
                  celadonWatermark={config.default_celadon_watermark ?? "smoke"}
                  inkVariant={config.default_ink_variant}
                  inkWatermark={config.default_ink_watermark}
                  onChange={(patch) => {
                    void handleUpdateConfig((prev) => ({
                      default_skin: patch.skin ?? prev.default_skin,
                      ...(patch.ink_variant?{appearance:{...prev.appearance,day:"off"}}:{}),
                      default_paper_color:
                        patch.paper_color ?? prev.default_paper_color,
                      default_celadon_watermark:
                        patch.celadon_watermark ?? prev.default_celadon_watermark,
                      default_ink_variant:
                        patch.ink_variant ?? prev.default_ink_variant,
                      default_ink_watermark:
                        patch.ink_watermark ?? prev.default_ink_watermark,
                    }));
                  }}
                />

                <section className="space-y-2">
                  <h4 className="font-semibold">四季与时辰</h4>
                  <label className="flex items-center justify-between">季节
                    <select aria-label="季节" value={config.appearance?.season??""} style={{background:"var(--bq-bg)",padding:"5px 10px",borderRadius:8}}
                     onChange={e=>{const season=e.target.value;void handleUpdateConfig(prev=>({appearance:{...prev.appearance,season}}))}}>
                     <option value="">固定原景</option>
                     {["自动","春","夏","秋","冬"].map(s=><option key={s}>{s}</option>)}
                    </select>
                  </label>
                  {["day","terms"].map(k=><label key={k} className="flex items-center gap-2 text-sm">
                    <input type="checkbox" checked={config.appearance?.[k]==="on"} onChange={e=>{
                      const value=e.target.checked?"on":"off";
                      void handleUpdateConfig(prev=>({appearance:{...prev.appearance,[k]:value}}))
                    }}/>{k==="day"?"跟随本地昼夜":"节气点缀"}
                    <span className="opacity-70">{k==="day"&&view.phase?view.branch+" · "+view.phase:k==="terms"?view.term:""}</span>
                  </label>)}
                  <p className="text-xs opacity-70">适用于风景主题。雾白、暗夜和素色便签保留原样。关闭昼夜即可固定天色。</p>
                  <h4 className="font-semibold">风景浓度</h4>
                  <div className="flex gap-2">
                    {["淡雅","标准","浓郁"].map(level=><button key={level} aria-pressed={(config.appearance?.density??"标准")===level}
                     className="rounded-lg border py-1 flex-1" style={{background:(config.appearance?.density??"标准")===level?"var(--bq-accent-soft)":"transparent",borderColor:"var(--bq-border)"}}
                     onClick={()=>void handleUpdateConfig(prev=>({appearance:{...prev.appearance,density:level}}))}>{level}</button>)}
                  </div>
                  <label className="flex gap-2 items-center text-sm"><input type="checkbox" checked={config.appearance?.snap!=="off"}
                   onChange={e=>{const snap=e.target.checked?"on":"off";void handleUpdateConfig(prev=>({appearance:{...prev.appearance,snap}}))}}/>便签磁吸对齐（按住 Alt 开始拖动可跳过）</label>
                </section>
                {/* Global Typography & Readability Controls */}
                <div
                  className="space-y-3 border-t pt-3.5 text-sm"
                  style={{ borderColor: "var(--bq-border)" }}
                >
                  <div>
                    <div className="mb-2 font-semibold opacity-85">界面显示比例（全局文字大小）</div>
                    <div className="grid grid-cols-3 gap-2">
                      {[
                        { id: "compact", label: "紧凑" },
                        { id: "comfortable", label: "舒适清晰（默认）" },
                        { id: "large", label: "超大护眼" },
                      ].map((s) => (
                        <button
                          key={s.id}
                          type="button"
                          onClick={() => void handleUpdateConfig({ ui_scale: s.id })}
                          className="rounded-lg border px-2.5 py-2 text-center text-xs font-medium transition cursor-pointer"
                          style={{
                            borderColor:
                              (config.ui_scale ?? "comfortable") === s.id
                                ? "var(--bq-accent)"
                                : "var(--bq-border)",
                            background:
                              (config.ui_scale ?? "comfortable") === s.id
                                ? "var(--bq-accent-soft)"
                                : "transparent",
                            color:
                              (config.ui_scale ?? "comfortable") === s.id
                                ? "var(--bq-accent)"
                                : "var(--bq-text)",
                          }}
                        >
                          {s.label}
                        </button>
                      ))}
                    </div>
                  </div>

                  <div>
                    <div className="mb-1.5 flex items-center justify-between">
                      <span className="font-semibold opacity-85">
                        默认便签正文字号
                      </span>
                      <div className="flex items-center gap-2">
                        <span className="font-mono font-semibold" style={{ color: "var(--bq-accent)" }}>
                          {fontSizeDraft}px
                        </span>
                        <button
                          type="button"
                          onClick={() => void handleApplyFontSizeToAll(fontSizeDraft)}
                          className="rounded-md border px-2 py-0.5 text-xs transition hover:bg-black/10 cursor-pointer"
                          style={{ borderColor: "var(--bq-border)" }}
                          title="将当前字号一键应用到所有已有便签"
                        >
                          应用到全部便签
                        </button>
                      </div>
                    </div>
                    <input
                      type="range"
                      min={14}
                      max={24}
                      value={fontSizeDraft}
                      onChange={(e) => {
                        const val = Number(e.target.value);
                        setFontSizeDraft(val);
                        if (fontDraftTimerRef.current) {
                          window.clearTimeout(fontDraftTimerRef.current);
                        }
                        fontDraftTimerRef.current = window.setTimeout(() => {
                          fontDraftTimerRef.current = null;
                          void handleUpdateConfig({ default_font_size: val });
                        }, 180);
                      }}
                      className="w-full accent-[var(--bq-accent)]"
                    />
                  </div>
                </div>

                {/* Custom Seal Engraving */}
                <div
                  className="space-y-2.5 border-t pt-3.5 text-sm"
                  style={{ borderColor: "var(--bq-border)" }}
                >
                  <div className="flex items-center justify-between">
                    <span className="font-medium opacity-85">自定义便签印章刻字</span>
                    <div className="flex items-center gap-2">
                      <VermilionSeal char={(sealDraft || "钉").trim().slice(0, 1) || "钉"} />
                      <input
                        type="text"
                        maxLength={2}
                        value={sealDraft}
                        onChange={(e) => {
                          const next = e.target.value;
                          setSealDraft(next);
                          if (sealDraftTimerRef.current) {
                            window.clearTimeout(sealDraftTimerRef.current);
                          }
                          sealDraftTimerRef.current = window.setTimeout(() => {
                            sealDraftTimerRef.current = null;
                            void handleUpdateConfig({
                              seal_char: next.trim() || "钉",
                            });
                          }, 250);
                        }}
                        onBlur={() => {
                          if (sealDraftTimerRef.current) {
                            window.clearTimeout(sealDraftTimerRef.current);
                            sealDraftTimerRef.current = null;
                            void handleUpdateConfig({
                              seal_char: sealDraft.trim() || "钉",
                            });
                          }
                        }}
                        className="w-16 rounded-md border px-2 py-1 text-center text-sm outline-none"
                        style={{
                          borderColor: "var(--bq-border)",
                          background: "var(--bq-bg)",
                          color: "var(--bq-text)",
                        }}
                      />
                    </div>
                  </div>
                  <div className="flex flex-wrap gap-1.5">
                    {SEAL_PRESETS.map((ch) => (
                      <button
                        key={ch}
                        type="button"
                        onClick={() => {
                          if (sealDraftTimerRef.current) {
                            window.clearTimeout(sealDraftTimerRef.current);
                            sealDraftTimerRef.current = null;
                          }
                          setSealDraft(ch);
                          void handleUpdateConfig({ seal_char: ch });
                        }}
                        className="rounded border px-2.5 py-1 font-serif text-sm transition cursor-pointer"
                        style={{
                          borderColor:
                            sealChar === ch ? "var(--bq-accent)" : "var(--bq-border)",
                          background:
                            sealChar === ch ? "var(--bq-accent-soft)" : "transparent",
                        }}
                      >
                        {ch}
                      </button>
                    ))}
                  </div>
                </div>

                <div
                  className="space-y-2.5 border-t pt-3.5 text-sm"
                  style={{ borderColor: "var(--bq-border)" }}
                >
                  <div className="font-medium opacity-85">便签阅读字体风格</div>
                  <div className="grid grid-cols-3 gap-2">
                    {[
                      { id: "sans", label: "现代清晰（默认）" },
                      { id: "kai", label: "楷韵（文楷/楷体）" },
                      { id: "song", label: "宋雅（宋体）" },
                    ].map((f) => (
                      <button
                        key={f.id}
                        type="button"
                        onClick={() => void handleUpdateConfig({ ink_font_style: f.id })}
                        className="rounded-lg border px-2.5 py-2 text-center text-xs font-medium transition cursor-pointer"
                        style={{
                          borderColor:
                            config.ink_font_style === f.id
                              ? "var(--bq-accent)"
                              : "var(--bq-border)",
                          background:
                            config.ink_font_style === f.id
                              ? "var(--bq-accent-soft)"
                              : "transparent",
                        }}
                      >
                        {f.label}
                      </button>
                    ))}
                  </div>
                  <label className="flex cursor-pointer items-center justify-between pt-1">
                    <span>显示纯离线农历与二十四节气氛围</span>
                    <input
                      type="checkbox"
                      checked={config.show_lunar_calendar ?? true}
                      onChange={(e) =>
                        void handleUpdateConfig({ show_lunar_calendar: e.target.checked })
                      }
                      className="h-4 w-4 accent-[var(--bq-accent)]"
                    />
                  </label>
                </div>
              </section>

              <section
                className="space-y-4 rounded-xl border p-5 text-sm"
                style={{
                  borderColor: "var(--bq-border)",
                  background: "var(--bq-surface)",
                }}
              >
                <h3 className="text-base font-bold">便携、安全与全局快捷键</h3>

                <label className="flex cursor-pointer items-center justify-between">
                  <span>开机自动静默启动（关闭即清理注册表）</span>
                  <input
                    type="checkbox"
                    checked={config.auto_start}
                    onChange={(e) =>
                      void handleUpdateConfig({ auto_start: e.target.checked })
                    }
                    className="h-4 w-4 accent-[var(--bq-accent)]"
                  />
                </label>

                <label className="flex cursor-pointer items-center justify-between">
                  <span>阻止屏幕休眠（防息屏，开启后保持屏幕常亮，退出 BQ 后自动恢复）</span>
                  <input
                    type="checkbox"
                    data-bq-settings-prevent-sleep="true"
                    checked={Boolean(config.prevent_sleep)}
                    onChange={(e) =>
                      void handleUpdateConfig({ prevent_sleep: e.target.checked })
                    }
                    className="h-4 w-4 accent-[var(--bq-accent)]"
                  />
                </label>

                <label className="flex cursor-pointer items-center justify-between">
                  <span>开启后台剪贴板历史监听（支持一键转便签）</span>
                  <input
                    type="checkbox"
                    checked={config.clipboard_monitor_enabled}
                    onChange={(e) =>
                      void handleUpdateConfig({
                        clipboard_monitor_enabled: e.target.checked,
                      })
                    }
                    className="h-4 w-4 accent-[var(--bq-accent)]"
                  />
                </label>

                <div className="flex items-center justify-between">
                  <span>加密便签解锁后自动重新上锁</span>
                  <select
                    value={config.auto_lock_minutes}
                    onChange={(e) =>
                      void handleUpdateConfig({
                        auto_lock_minutes: Number(e.target.value),
                      })
                    }
                    className="rounded-md border px-2.5 py-1.5 text-sm outline-none"
                    style={{
                      borderColor: "var(--bq-border)",
                      background: "var(--bq-bg)",
                      color: "var(--bq-text)",
                    }}
                  >
                    <option value={0}>不自动重锁</option>
                    <option value={5}>5 分钟后自动重锁</option>
                    <option value={15}>15 分钟后自动重锁</option>
                    <option value={30}>30 分钟后自动重锁</option>
                    <option value={60}>60 分钟后自动重锁</option>
                  </select>
                </div>

                <div
                  className="space-y-2 border-t pt-3.5"
                  style={{ borderColor: "var(--bq-border)" }}
                >
                  <div className="flex items-center justify-between">
                    <span className="font-semibold opacity-85">
                      全局热键（点击右侧按钮后按下组合键修改）
                    </span>
                    <button
                      type="button"
                      onClick={() =>
                        void handleUpdateConfig({ shortcuts: { ...DEFAULT_SHORTCUTS } })
                      }
                      className="flex items-center gap-1 text-xs opacity-75 hover:opacity-100 cursor-pointer"
                    >
                      <RotateCcw size={12} />
                      恢复默认
                    </button>
                  </div>

                  {SHORTCUT_FIELDS.map(({ key, label }) => {
                    const isRecording = recordingKey === key;
                    return (
                      <div key={key} className="flex items-center justify-between py-0.5">
                        <span className="opacity-80">{label}</span>
                        <button
                          type="button"
                          onClick={() => setRecordingKey(isRecording ? null : key)}
                          onKeyDown={(e) => {
                            if (!isRecording) return;
                            e.preventDefault();
                            if (e.key === "Escape") {
                              setRecordingKey(null);
                              return;
                            }
                            const combo = formatRecordedShortcut(e);
                            if (combo) {
                              setRecordingKey(null);
                              void handleUpdateConfig((prev) => ({
                                shortcuts: { ...prev.shortcuts, [key]: combo },
                              }));
                            }
                          }}
                          onBlur={() => isRecording && setRecordingKey(null)}
                          className="rounded border px-2.5 py-1 font-mono text-xs transition cursor-pointer"
                          style={{
                            borderColor: isRecording
                              ? "var(--bq-accent)"
                              : "var(--bq-border)",
                            background: isRecording
                              ? "var(--bq-accent-soft)"
                              : "transparent",
                            color: isRecording ? "var(--bq-accent)" : "var(--bq-text)",
                          }}
                        >
                          {isRecording
                            ? "请按组合键 (Esc取消)..."
                            : config.shortcuts[key] || DEFAULT_SHORTCUTS[key]}
                        </button>
                      </div>
                    );
                  })}
                </div>

                <div
                  className="border-t pt-3.5"
                  style={{ borderColor: "var(--bq-border)" }}
                >
                  <div className="mb-2 flex items-center justify-between font-semibold opacity-85">
                    <span>本地备份记录 ({backups.length})</span>
                    <div className="flex items-center gap-2">
                      <button
                        type="button"
                        onClick={() => void handleOpenPortableDir()}
                        className="rounded-md border px-2.5 py-1 text-xs hover:bg-black/10 cursor-pointer"
                        style={{ borderColor: "var(--bq-border)" }}
                      >
                        打开目录
                      </button>
                      <button
                        type="button"
                        onClick={() => void handleCreateBackup()}
                        className="rounded-md px-2.5 py-1 text-xs text-white cursor-pointer"
                        style={{ background: "var(--bq-accent)" }}
                      >
                        立即备份
                      </button>
                    </div>
                  </div>
                  {backups.slice(0, 4).map((b) => (
                    <div
                      key={b.filename}
                      className="flex items-center justify-between py-0.5 font-mono text-xs opacity-75"
                    >
                      <span className="truncate" title={b.filename}>{b.filename.startsWith("bq-before-import") ? "导入前 · " : ""}{new Date(b.created_at).toLocaleString("zh-CN")} · {b.filename.slice(-10)}</span>
                      <span>{(b.size_bytes / 1024).toFixed(1)} KB</span>
                    </div>
                  ))}
                </div>
              </section>
            </div>
          )}
        </main>
      </div>

      {/* Uncommitted Draft Recovery Diff Modal */}
      {inspectingDraft && (() => {
        const target = notes.find((n) => n.id === inspectingDraft.note_id);
        if (!target) return null;
        return (
          <DraftRecoveryDrawer
            note={target}
            draft={inspectingDraft}
            variant="modal"
            onRestoreToCurrent={handleRestoreRecoveryDraft}
            onSaveAsCopy={handleSaveRecoveryDraftAsCopy}
            onDiscard={handleDiscardRecoveryDraft}
            onClose={() => setInspectingDraft(null)}
          />
        );
      })()}

      {/* Subtle Toast Notification */}
      {toast && (
        <div
          className="fixed bottom-4 left-1/2 z-50 -translate-x-1/2 rounded-full px-4 py-1.5 text-xs font-medium text-white shadow-lg"
          style={{ background: "var(--bq-accent)" }}
        >
          {toast}
        </div>
      )}
    </div>
  );
};
