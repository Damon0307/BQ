import React, { useCallback, useEffect, useRef, useState } from "react";
import {
  ArchiveRestore,
  Bell,
  Camera,
  CheckSquare,
  Clipboard,
  Download,
  EyeOff,
  FolderOpen,
  Ghost,
  Lock,
  Minus,
  Pin,
  Plus,
  Search,
  Settings,
  StickyNote,
  Trash2,
  X,
} from "lucide-react";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { listen } from "@tauri-apps/api/event";
import { api, isTauriRuntime } from "../lib/api";
import {
  AppConfig,
  BackupInfo,
  ClipboardItem,
  Note,
  Reminder,
  SkinId,
  TodoItem,
} from "../types";
import { ClipboardPanel } from "./ClipboardPanel";
import { InkBrushDivider, InkDecorations, VermilionSeal } from "./InkDecorations";
import { SkinPicker } from "./SkinPicker";
import { TodoAggregateView } from "./TodoAggregateView";

type HubTab = "notes" | "todos" | "clipboard" | "reminders" | "trash" | "settings";

interface HubWindowProps {
  onOpenNoteInPreview?: (note: Note) => void;
  onSwitchToDesktopStage?: () => void;
}

const SKIN_BADGE: Record<SkinId, { label: string; dot: string }> = {
  "ink-wash": { label: "水墨丹青", dot: "#b83b2e" },
  "classic-paper": { label: "暖纸便利贴", dot: "#d99b18" },
  "minimal-light": { label: "极简雾白", dot: "#2563eb" },
  "midnight-dark": { label: "暗夜护眼", dot: "#475569" },
};

export const HubWindow: React.FC<HubWindowProps> = ({
  onOpenNoteInPreview,
  onSwitchToDesktopStage,
}) => {
  const [tab, setTab] = useState<HubTab>("notes");
  const [notes, setNotes] = useState<Note[]>([]);
  const [trashNotes, setTrashNotes] = useState<Note[]>([]);
  const [todos, setTodos] = useState<TodoItem[]>([]);
  const [clipboard, setClipboard] = useState<ClipboardItem[]>([]);
  const [reminders, setReminders] = useState<Reminder[]>([]);
  const [backups, setBackups] = useState<BackupInfo[]>([]);
  const [config, setConfig] = useState<AppConfig | null>(null);
  const [query, setQuery] = useState("");
  const [skinFilter, setSkinFilter] = useState<SkinId | "all">("all");
  const [toast, setToast] = useState<string>("");

  const searchInputRef = useRef<HTMLInputElement | null>(null);

  const showToast = (msg: string) => {
    setToast(msg);
    window.setTimeout(() => setToast(""), 2400);
  };

  const refreshAll = useCallback(async () => {
    const [allWithDeleted, todoList, clipList, remList, backupList, cfg] =
      await Promise.all([
        api.listNotes(true),
        api.listTodos(),
        api.listClipboard(),
        api.listReminders(),
        api.listBackups(),
        api.getConfig(),
      ]);
    setNotes(allWithDeleted.filter((n) => !n.deleted));
    setTrashNotes(allWithDeleted.filter((n) => n.deleted));
    setTodos(todoList);
    setClipboard(clipList);
    setReminders(remList);
    setBackups(backupList);
    setConfig(cfg);
  }, []);

  useEffect(() => {
    void refreshAll();
  }, [refreshAll]);

  // Listen to backend Tauri events for instant sync
  useEffect(() => {
    if (!isTauriRuntime()) return;
    let unsubs: (() => void)[] = [];
    void Promise.all([
      listen("bq://notes-changed", () => void refreshAll()),
      listen("bq://clipboard-updated", () => void refreshAll()),
      listen("bq://reminders-changed", () => void refreshAll()),
      listen("bq://focus-search", () => {
        setTab("notes");
        requestAnimationFrame(() => searchInputRef.current?.focus());
      }),
    ]).then((list) => {
      unsubs = list;
    });
    return () => {
      unsubs.forEach((u) => u());
    };
  }, [refreshAll]);

  // Live FTS5 / local search
  const [searchResults, setSearchResults] = useState<Note[] | null>(null);
  useEffect(() => {
    if (!query.trim()) {
      setSearchResults(null);
      return;
    }
    const timer = window.setTimeout(() => {
      void api.searchNotes(query).then(setSearchResults);
    }, 120);
    return () => window.clearTimeout(timer);
  }, [query]);

  const displayedNotes = (searchResults ?? notes).filter(
    (n) => skinFilter === "all" || n.skin === skinFilter
  );

  const activeSkin: SkinId = config?.default_skin ?? "ink-wash";
  const isInk = activeSkin === "ink-wash";

  const handleCreateNote = async (skin?: SkinId) => {
    const created = await api.createNote({ skin, openWindow: true });
    await refreshAll();
    onOpenNoteInPreview?.(created);
    showToast("已新建便签并打开桌面窗口");
  };

  const handleOpenNote = async (note: Note) => {
    if (isTauriRuntime()) {
      await api.openNoteWindow(note.id);
    } else {
      onOpenNoteInPreview?.(note);
    }
  };

  const handleToggleTodo = async (todo: TodoItem) => {
    await api.toggleTodo(todo.note_id, todo.line_number, !todo.checked);
    await refreshAll();
  };

  const handleCreateBackup = async () => {
    const info = await api.createBackup();
    await refreshAll();
    showToast(`备份完成：${info.filename}`);
  };

  const handleUnlockAllClickThrough = async () => {
    await api.unlockClickThroughAll();
    await refreshAll();
    showToast("已解除所有便签的鼠标穿透状态");
  };

  const handleUpdateConfig = async (patch: Partial<AppConfig>) => {
    if (!config) return;
    const saved = await api.saveConfig({ ...config, ...patch });
    setConfig(saved);
    showToast("设置已保存至 ./data/config.json");
  };

  const handleHeaderDrag = async (e: React.MouseEvent) => {
    if ((e.target as HTMLElement).closest(".bq-no-drag")) return;
    if (isTauriRuntime()) {
      try {
        await getCurrentWindow().startDragging();
      } catch {
        // ignore
      }
    }
  };

  const pendingTodoCount = todos.filter((t) => !t.checked).length;

  return (
    <div
      className="bq-skin flex h-full w-full flex-col"
      data-skin={activeSkin}
      data-paper={config?.default_paper_color ?? "yellow"}
      data-ink-variant={config?.default_ink_variant ?? "xuan"}
      data-ink-font={config?.ink_font_style ?? "kai"}
    >
      {isInk && (
        <InkDecorations
          watermark={config?.default_ink_watermark ?? "mountain"}
          variant={config?.default_ink_variant ?? "xuan"}
        />
      )}

      {/* Top Window Chrome */}
      <header
        className="bq-drag-region relative z-10 flex h-12 shrink-0 items-center justify-between px-4"
        style={{
          background: "var(--bq-bg-header)",
          borderBottom: isInk ? "none" : "1px solid var(--bq-border)",
        }}
        onMouseDown={handleHeaderDrag}
      >
        <div className="flex items-center gap-2.5">
          <VermilionSeal char="笺" title="BQ 便携便签" />
          <div>
            <div
              className="text-sm font-bold leading-none"
              style={{ fontFamily: "var(--bq-font-title)" }}
            >
              BQ 便携便签 · 管理中心
            </div>
            <div className="mt-0.5 text-[10px] opacity-60">
              绿色便携 · 独立 Markdown + SQLite 索引
            </div>
          </div>
        </div>

        {/* Quick Global Actions */}
        <div className="bq-no-drag flex items-center gap-1.5">
          {!isTauriRuntime() && onSwitchToDesktopStage && (
            <button
              type="button"
              onClick={onSwitchToDesktopStage}
              className="rounded-lg border px-2.5 py-1 text-xs font-medium transition hover:bg-black/10 cursor-pointer"
              style={{
                borderColor: "var(--bq-accent)",
                color: "var(--bq-accent)",
              }}
            >
              返回桌面多便签视图
            </button>
          )}

          <button
            type="button"
            onClick={() => void handleCreateNote("ink-wash")}
            className="flex items-center gap-1 rounded-lg px-2.5 py-1 text-xs font-medium text-white shadow-sm transition opacity-95 hover:opacity-100 cursor-pointer"
            style={{ background: "var(--bq-accent)" }}
          >
            <Plus size={13} />
            新建水墨便签
          </button>

          <button
            type="button"
            onClick={() => void handleCreateNote("classic-paper")}
            className="flex items-center gap-1 rounded-lg border px-2.5 py-1 text-xs transition hover:bg-black/10 cursor-pointer"
            style={{ borderColor: "var(--bq-border)", background: "var(--bq-surface)" }}
          >
            <Plus size={13} />
            新建便利贴
          </button>

          <button
            type="button"
            onClick={() => void api.startCapturePin()}
            title="轻量截图贴图 (Alt+Shift+A)"
            className="rounded-lg border p-1.5 transition hover:bg-black/10 cursor-pointer"
            style={{ borderColor: "var(--bq-border)" }}
          >
            <Camera size={14} />
          </button>

          <button
            type="button"
            onClick={() => void handleUnlockAllClickThrough()}
            title="解除所有便签鼠标穿透 (Alt+Shift+T)"
            className="rounded-lg border p-1.5 transition hover:bg-black/10 cursor-pointer"
            style={{ borderColor: "var(--bq-border)" }}
          >
            <Ghost size={14} />
          </button>

          <button
            type="button"
            onClick={() => void api.triggerBossKey()}
            title="老板键：一键隐藏/恢复全部窗口 (Alt+Shift+Q)"
            className="rounded-lg border p-1.5 transition hover:bg-black/10 cursor-pointer"
            style={{ borderColor: "var(--bq-border)" }}
          >
            <EyeOff size={14} />
          </button>

          {isTauriRuntime() && (
            <>
              <button
                type="button"
                onClick={() => void getCurrentWindow().minimize()}
                className="ml-1 rounded p-1.5 opacity-70 hover:bg-black/10 hover:opacity-100 cursor-pointer"
                title="最小化"
              >
                <Minus size={14} />
              </button>
              <button
                type="button"
                onClick={() => void getCurrentWindow().hide()}
                className="rounded p-1.5 opacity-70 hover:bg-black/10 hover:opacity-100 cursor-pointer"
                title="隐藏到系统托盘"
              >
                <X size={14} />
              </button>
            </>
          )}
        </div>
      </header>

      {isInk && <InkBrushDivider variant={config?.default_ink_variant} />}

      {/* Main Content Layout */}
      <div className="relative z-10 flex min-h-0 flex-1">
        {/* Left Navigation Sidebar */}
        <aside
          className="flex w-44 shrink-0 flex-col justify-between border-r p-2.5"
          style={{
            borderColor: "var(--bq-border)",
            background: "var(--bq-surface)",
          }}
        >
          <nav className="space-y-1 text-xs">
            {[
              { id: "notes" as HubTab, label: "全部便签", icon: StickyNote, badge: notes.length },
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
                id: "trash" as HubTab,
                label: "回收站",
                icon: Trash2,
                badge: trashNotes.length,
              },
              { id: "settings" as HubTab, label: "皮肤与便携设置", icon: Settings, badge: 0 },
            ].map((item) => {
              const Icon = item.icon;
              const active = tab === item.id;
              return (
                <button
                  key={item.id}
                  type="button"
                  onClick={() => setTab(item.id)}
                  className="flex w-full items-center justify-between rounded-lg px-2.5 py-2 font-medium transition cursor-pointer"
                  style={{
                    background: active ? "var(--bq-accent-soft)" : "transparent",
                    color: active ? "var(--bq-accent)" : "var(--bq-text)",
                  }}
                >
                  <span className="flex items-center gap-2">
                    <Icon size={15} />
                    {item.label}
                  </span>
                  {item.badge > 0 && (
                    <span
                      className="rounded-full px-1.5 py-0.5 text-[10px]"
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
            className="rounded-lg border p-2.5 text-[11px]"
            style={{ borderColor: "var(--bq-border)" }}
          >
            <div className="mb-1 flex items-center gap-1 font-semibold opacity-80">
              <FolderOpen size={12} />
              便携目录
            </div>
            <div className="truncate font-mono text-[10px] opacity-65" title={config?.portable_dir}>
              {config?.portable_dir || "./data"}
            </div>
            <button
              type="button"
              onClick={() => void handleCreateBackup()}
              className="mt-2 flex w-full items-center justify-center gap-1 rounded-md border py-1 text-[11px] transition hover:bg-black/10 cursor-pointer"
              style={{ borderColor: "var(--bq-border)" }}
            >
              <Download size={11} />
              立即备份 (.zip)
            </button>
          </div>
        </aside>

        {/* Right Workspace Panel */}
        <main className="min-w-0 flex-1 overflow-y-auto p-4">
          {tab === "notes" && (
            <div className="flex h-full flex-col gap-3">
              {/* Search & Skin Filter */}
              <div className="flex flex-wrap items-center gap-2">
                <div
                  className="flex min-w-[220px] flex-1 items-center gap-2 rounded-xl border px-3 py-2 text-xs"
                  style={{
                    borderColor: "var(--bq-border)",
                    background: "var(--bq-surface)",
                  }}
                >
                  <Search size={14} className="opacity-55" />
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
                      <X size={13} />
                    </button>
                  )}
                </div>

                <div className="flex items-center gap-1 text-xs">
                  {(
                    [
                      ["all", "全部"],
                      ["ink-wash", "水墨"],
                      ["classic-paper", "暖纸"],
                      ["minimal-light", "雾白"],
                      ["midnight-dark", "暗夜"],
                    ] as const
                  ).map(([id, label]) => (
                    <button
                      key={id}
                      type="button"
                      onClick={() => setSkinFilter(id)}
                      className="rounded-lg border px-2.5 py-1.5 transition cursor-pointer"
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

              {/* Notes Card Grid */}
              {displayedNotes.length === 0 ? (
                <div
                  className="flex flex-1 flex-col items-center justify-center rounded-xl border border-dashed py-16 text-sm opacity-55"
                  style={{ borderColor: "var(--bq-border)" }}
                >
                  未找到匹配的便签，点击右上角立即新建一张吧。
                </div>
              ) : (
                <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3">
                  {displayedNotes.map((note) => {
                    const badge = SKIN_BADGE[note.skin] ?? SKIN_BADGE["classic-paper"];
                    return (
                      <div
                        key={note.id}
                        onClick={() => void handleOpenNote(note)}
                        className="group relative flex cursor-pointer flex-col justify-between rounded-xl border p-3.5 transition hover:-translate-y-0.5 hover:shadow-md"
                        style={{
                          borderColor: "var(--bq-border)",
                          background: "var(--bq-surface)",
                        }}
                      >
                        <div>
                          <div className="mb-1.5 flex items-center justify-between gap-2">
                            <span
                              className="truncate text-sm font-semibold"
                              style={{ fontFamily: "var(--bq-font-title)" }}
                            >
                              {note.title || "无标题便签"}
                            </span>
                            <div className="flex shrink-0 items-center gap-1">
                              {note.pinned && (
                                <Pin
                                  size={12}
                                  className="fill-current"
                                  style={{ color: "var(--bq-accent)" }}
                                />
                              )}
                              {note.locked && (
                                <Lock size={12} style={{ color: "var(--bq-accent)" }} />
                              )}
                              {note.click_through && (
                                <Ghost size={12} style={{ color: "var(--bq-accent)" }} />
                              )}
                            </div>
                          </div>

                          <p className="line-clamp-4 whitespace-pre-wrap text-xs leading-relaxed opacity-75">
                            {note.locked && !note.is_unlocked
                              ? "🔒 此便签内容已采用 AES-256-GCM 加密保护，打开后输入密码查看。"
                              : (note.content || "（空白便签）")
                                  .replace(/\*\*([^*]+)\*\*/g, "$1")
                                  .replace(/`([^`]+)`/g, "$1")}
                          </p>
                        </div>

                        <div
                          className="mt-3 flex items-center justify-between border-t pt-2 text-[10px] opacity-65"
                          style={{ borderColor: "var(--bq-border)" }}
                        >
                          <span className="flex items-center gap-1.5">
                            <span
                              className="inline-block h-2 w-2 rounded-full"
                              style={{ background: badge.dot }}
                            />
                            {badge.label}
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
            <div className="space-y-3">
              <div className="text-xs opacity-70">
                可在任意便签标题栏点击铃铛设置单次/每天/工作日/每周定时提醒。
              </div>
              {reminders.length === 0 ? (
                <div
                  className="rounded-xl border border-dashed py-12 text-center text-xs opacity-55"
                  style={{ borderColor: "var(--bq-border)" }}
                >
                  暂无定时提醒。
                </div>
              ) : (
                <div className="space-y-2">
                  {reminders.map((rem) => (
                    <div
                      key={rem.id}
                      className="flex items-center justify-between rounded-xl border px-3.5 py-2.5 text-xs"
                      style={{
                        borderColor: "var(--bq-border)",
                        background: "var(--bq-surface)",
                      }}
                    >
                      <div>
                        <div className="font-semibold">{rem.note_title}</div>
                        <div className="mt-0.5 opacity-70">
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
                          await api.deleteReminder(rem.id);
                          await refreshAll();
                        }}
                        className="rounded p-1.5 hover:bg-black/10 cursor-pointer"
                        style={{ color: "var(--bq-danger)" }}
                      >
                        <Trash2 size={14} />
                      </button>
                    </div>
                  ))}
                </div>
              )}
            </div>
          )}

          {tab === "trash" && (
            <div className="space-y-3">
              <div className="flex items-center justify-between text-xs">
                <span className="opacity-70">
                  回收站中的便签仍保留在 `./data/trash/`，可随时一键恢复。
                </span>
                {trashNotes.length > 0 && (
                  <button
                    type="button"
                    onClick={async () => {
                      await api.emptyTrash();
                      await refreshAll();
                      showToast("已清空回收站");
                    }}
                    className="rounded-lg border px-2.5 py-1 cursor-pointer"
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
                  className="rounded-xl border border-dashed py-12 text-center text-xs opacity-55"
                  style={{ borderColor: "var(--bq-border)" }}
                >
                  回收站空空如也。
                </div>
              ) : (
                <div className="space-y-2">
                  {trashNotes.map((n) => (
                    <div
                      key={n.id}
                      className="flex items-center justify-between rounded-xl border px-3.5 py-2.5 text-xs"
                      style={{
                        borderColor: "var(--bq-border)",
                        background: "var(--bq-surface)",
                      }}
                    >
                      <div className="min-w-0 flex-1 pr-3">
                        <div className="truncate font-semibold">{n.title}</div>
                        <div className="truncate opacity-65">{n.content}</div>
                      </div>
                      <div className="flex shrink-0 items-center gap-1.5">
                        <button
                          type="button"
                          onClick={async () => {
                            await api.restoreNote(n.id);
                            await refreshAll();
                            showToast("已恢复便签");
                          }}
                          className="flex items-center gap-1 rounded-lg border px-2 py-1 hover:bg-black/10 cursor-pointer"
                          style={{ borderColor: "var(--bq-border)" }}
                        >
                          <ArchiveRestore size={12} />
                          恢复
                        </button>
                        <button
                          type="button"
                          onClick={async () => {
                            await api.permanentDeleteNote(n.id);
                            await refreshAll();
                          }}
                          className="rounded-lg p-1.5 hover:bg-black/10 cursor-pointer"
                          style={{ color: "var(--bq-danger)" }}
                          title="彻底删除"
                        >
                          <Trash2 size={13} />
                        </button>
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </div>
          )}

          {tab === "settings" && config && (
            <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
              <section
                className="rounded-xl border p-4"
                style={{
                  borderColor: "var(--bq-border)",
                  background: "var(--bq-surface)",
                }}
              >
                <h3 className="mb-3 text-sm font-bold">默认皮肤与水墨美学</h3>
                <SkinPicker
                  skin={config.default_skin}
                  paperColor={config.default_paper_color}
                  inkVariant={config.default_ink_variant}
                  inkWatermark={config.default_ink_watermark}
                  onChange={(patch) => {
                    void handleUpdateConfig({
                      default_skin: patch.skin ?? config.default_skin,
                      default_paper_color:
                        patch.paper_color ?? config.default_paper_color,
                      default_ink_variant:
                        patch.ink_variant ?? config.default_ink_variant,
                      default_ink_watermark:
                        patch.ink_watermark ?? config.default_ink_watermark,
                    });
                  }}
                />

                <div
                  className="mt-4 border-t pt-3 text-xs"
                  style={{ borderColor: "var(--bq-border)" }}
                >
                  <div className="mb-1.5 font-medium opacity-75">水墨皮肤字体韵味</div>
                  <div className="grid grid-cols-3 gap-1.5">
                    {[
                      { id: "kai", label: "楷韵（文楷/楷体）" },
                      { id: "song", label: "宋雅（宋体）" },
                      { id: "sans", label: "现代无衬线" },
                    ].map((f) => (
                      <button
                        key={f.id}
                        type="button"
                        onClick={() => void handleUpdateConfig({ ink_font_style: f.id })}
                        className="rounded-md border px-2 py-1.5 text-center transition cursor-pointer"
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
                  <p className="mt-1.5 text-[11px] opacity-60">
                    提示：将 `.ttf`/`.otf` 字体（如霞鹜文楷）放入 `./data/fonts/` 即可零安装自动加载。
                  </p>
                </div>
              </section>

              <section
                className="space-y-4 rounded-xl border p-4 text-xs"
                style={{
                  borderColor: "var(--bq-border)",
                  background: "var(--bq-surface)",
                }}
              >
                <h3 className="text-sm font-bold">便携特性与全局快捷键</h3>

                <label className="flex cursor-pointer items-center justify-between">
                  <span>开机自动静默启动（仅写入当前用户 Run，关闭即清理）</span>
                  <input
                    type="checkbox"
                    checked={config.auto_start}
                    onChange={(e) =>
                      void handleUpdateConfig({ auto_start: e.target.checked })
                    }
                    className="accent-[var(--bq-accent)]"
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
                    className="accent-[var(--bq-accent)]"
                  />
                </label>

                <div
                  className="space-y-1.5 border-t pt-3"
                  style={{ borderColor: "var(--bq-border)" }}
                >
                  <div className="font-semibold opacity-80">全局热键一览</div>
                  {[
                    ["新建桌面便签", config.shortcuts.new_note],
                    ["显隐全部便签", config.shortcuts.toggle_all],
                    ["全局快搜 / 管理中心", config.shortcuts.quick_search],
                    ["老板键（隐藏/恢复全部）", config.shortcuts.boss_key],
                    ["轻量截图贴图", config.shortcuts.capture_pin],
                    ["剪贴板历史面板", config.shortcuts.clipboard_panel],
                    ["解除全部鼠标穿透", config.shortcuts.unlock_click_through],
                  ].map(([label, key]) => (
                    <div key={label} className="flex items-center justify-between py-0.5">
                      <span className="opacity-75">{label}</span>
                      <kbd
                        className="rounded border px-1.5 py-0.5 font-mono text-[11px]"
                        style={{ borderColor: "var(--bq-border)" }}
                      >
                        {key}
                      </kbd>
                    </div>
                  ))}
                </div>

                <div
                  className="border-t pt-3"
                  style={{ borderColor: "var(--bq-border)" }}
                >
                  <div className="mb-1.5 flex items-center justify-between font-semibold opacity-80">
                    <span>本地备份记录 ({backups.length})</span>
                    <button
                      type="button"
                      onClick={() => void handleCreateBackup()}
                      className="rounded px-2 py-0.5 text-[11px] text-white cursor-pointer"
                      style={{ background: "var(--bq-accent)" }}
                    >
                      立即备份
                    </button>
                  </div>
                  {backups.slice(0, 4).map((b) => (
                    <div
                      key={b.filename}
                      className="flex items-center justify-between py-0.5 font-mono text-[11px] opacity-70"
                    >
                      <span className="truncate">{b.filename}</span>
                      <span>{(b.size_bytes / 1024).toFixed(1)} KB</span>
                    </div>
                  ))}
                </div>
              </section>
            </div>
          )}
        </main>
      </div>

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
