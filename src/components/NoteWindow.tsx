import React, { useEffect, useMemo, useRef, useState } from "react";
import {
  ArrowDownWideNarrow,
  Bell,
  Check,
  ChevronDown,
  ChevronUp,
  Copy,
  Eye,
  Ghost,
  History,
  ImageDown,
  Lock,
  Palette,
  PanelTop,
  Pencil,
  Pin,
  Tag,
  Timer,
  Trash2,
  Unlock,
  X,
} from "lucide-react";
import { invoke } from "@tauri-apps/api/core";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { api, isTauriRuntime } from "../lib/api";
import { renderNoteCardPngDataUrl } from "../lib/exportCard";
import { getTodoStats, sortCompletedTodosToBottom } from "../lib/markdown";
import { InkFontStyle, Note, NoteUpdatePayload, Reminder } from "../types";
import {
  CeladonSmokeDecorations,
  TibetSnowDecorations,
  VermilionSeal,
} from "./InkDecorations";
import { LockOverlay } from "./LockOverlay";
import { NoteEditor } from "./NoteEditor";
import { PomodoroBar } from "./PomodoroBar";
import { ReminderPopover } from "./ReminderPopover";
import { RevisionDrawer } from "./RevisionDrawer";
import { SkinPicker } from "./SkinPicker";

interface NoteWindowProps {
  note: Note;
  inkFontStyle?: InkFontStyle | string;
  sealChar?: string;
  workspaces?: string[];
  allNoteTitles?: string[];
  reminder?: Reminder | null;
  reminderAlert?: boolean;
  isStandaloneWindow?: boolean;
  onUpdated: (updated: Note) => void;
  onDeleted: (id: string) => void;
  onOpenLinkedNote?: (note: Note) => void;
  onReminderSaved?: (rem: Reminder) => void;
  onReminderDeleted?: (id: string) => void;
  onClosePreview?: () => void;
  onStartDragPreview?: (e: React.MouseEvent) => void;
}

export const NoteWindow: React.FC<NoteWindowProps> = ({
  note,
  inkFontStyle = "sans",
  sealChar = "钉",
  workspaces = ["默认", "工作", "生活", "灵感"],
  allNoteTitles = [],
  reminder,
  reminderAlert = false,
  isStandaloneWindow = false,
  onUpdated,
  onDeleted,
  onOpenLinkedNote,
  onReminderSaved,
  onReminderDeleted,
  onClosePreview,
  onStartDragPreview,
}) => {
  const [title, setTitle] = useState(note.title);
  const [content, setContent] = useState(note.content);
  const [mode, setMode] = useState<"edit" | "preview">(
    note.content.trim() ? "preview" : "edit"
  );
  const [showSkinPicker, setShowSkinPicker] = useState(false);
  const [showPomodoro, setShowPomodoro] = useState(false);
  const [showRevisions, setShowRevisions] = useState(false);
  const [showReminder, setShowReminder] = useState(false);
  const [showTagInput, setShowTagInput] = useState(false);
  const [tagDraft, setTagDraft] = useState("");
  const [copiedMd, setCopiedMd] = useState(false);
  const [exportedHint, setExportedHint] = useState("");
  const [lockModal, setLockModal] = useState<"set-lock" | "remove-lock" | null>(null);
  const [dockPeeking, setDockPeeking] = useState(false);

  const closing = useRef(false);
  const [windowError, setWindowError] = useState("");
  const saveTimerRef = useRef<number | null>(null);
  const draft = useRef<{title:string; content:string} | null>(null);
  const saving = useRef<Promise<void> | null>(null);
  const isCeladon = note.skin === "classic-paper";
  const isTibetSnow = note.skin === "tibet-snow";
  const pinSealText = (sealChar || "钉").trim().slice(0, 1) || "钉";

  const todoStats = useMemo(() => getTodoStats(content), [content]);
  const hasActiveOverlay =
    showSkinPicker || showReminder || showRevisions || lockModal !== null || showTagInput;

  useEffect(() => {
    if (note.locked && !note.is_unlocked) {
      setShowRevisions(false);
    } else if (draft.current) return;
    setTitle(note.title);
    setContent(note.content);
  }, [note.id, note.title, note.content, note.is_unlocked]);

  // Close open popovers on Escape & allow Ctrl++ / Ctrl+- font size zoom
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape" && (showSkinPicker || showReminder)) {
        setShowSkinPicker(false);
        setShowReminder(false);
        return;
      }
      if ((e.ctrlKey || e.metaKey) && (e.key === "=" || e.key === "+")) {
        e.preventDefault();
        const next = Math.min(28, (note.font_size || 16) + 1);
        void commitUpdate({ font_size: next });
      } else if ((e.ctrlKey || e.metaKey) && e.key === "-") {
        e.preventDefault();
        const next = Math.max(12, (note.font_size || 16) - 1);
        void commitUpdate({ font_size: next });
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [showSkinPicker, showReminder, note.id, note.font_size]);

  const commitUpdate = async (patch: Omit<NoteUpdatePayload, "id">) => {
    const updated = await api.updateNote({ id: note.id, ...patch });
    onUpdated(updated);
  };

  const flush = async (): Promise<boolean> => {
    try {
      while (draft.current || saving.current) {
        if (saving.current) { await saving.current; continue; }
        const patch = draft.current!;
        saving.current = commitUpdate(patch).then(() => {
          if (draft.current === patch) { draft.current = null; setWindowError(""); }
        }).finally(() => { saving.current = null; });
        await saving.current;
      }
      return true;
    } catch {
      setWindowError("保存失败，草稿仍在。请检查目录写入权限后重试。");
      return false;
    }
  };
  const scheduleContentSave = (nextTitle: string, nextContent: string) => {
    draft.current = {title:nextTitle,content:nextContent};
    if (saveTimerRef.current) window.clearTimeout(saveTimerRef.current);
    saveTimerRef.current = window.setTimeout(() => void flush(), 420);
  };

  const closeNote = async () => {
    if (closing.current) return;
    closing.current = true;
    try {
      if (saveTimerRef.current) window.clearTimeout(saveTimerRef.current);
      if (!(await flush())) return;
      if (isStandaloneWindow && isTauriRuntime()) {
        await invoke("dismiss_note_window", { id: note.id });
      } else {
        onClosePreview?.();
      }
    } catch {
      setWindowError("窗口未能关闭，请重试。便签仍保留在管理中心。");
    } finally {
      closing.current = false;
    }
  };

  useEffect(() => {
    const save = () => { void flush(); };
    window.addEventListener("blur",save);
    const off = isStandaloneWindow && isTauriRuntime()
      ? getCurrentWindow().onCloseRequested(event => {
          event.preventDefault();
          void closeNote();
        }) : null;
    return () => {
      window.removeEventListener("blur",save);
      if (saveTimerRef.current) window.clearTimeout(saveTimerRef.current);
      void off?.then(fn=>fn());
      void flush();
    };
  },[note.id,isStandaloneWindow]);

  const handleWheelOpacity = (e: React.WheelEvent) => {
    if (!e.ctrlKey) return;
    e.preventDefault();
    const delta = e.deltaY < 0 ? 0.05 : -0.05;
    const nextOpacity = Math.min(1, Math.max(0.3, Number((note.opacity + delta).toFixed(2))));
    void commitUpdate({ opacity: nextOpacity });
  };

  const handleHeaderMouseDown = async (e: React.MouseEvent) => {
    if (e.button !== 0 || (e.target as Element).closest(".bq-no-drag, button, input")) return;
    if (isStandaloneWindow && isTauriRuntime()) {
      try {
        await getCurrentWindow().startDragging();
      } catch {
        // ignore drag cancel
      }
    } else if (onStartDragPreview) {
      onStartDragPreview(e);
    }
  };

  const handleToggleCollapse = () => {
    setShowSkinPicker(false);
    setShowReminder(false);
    void commitUpdate({ collapsed: !note.collapsed });
  };

  const handleCycleEdgeDock = async () => {
    const order = ["none", "top", "left", "right"];
    const next = order[(order.indexOf(note.edge_dock) + 1) % order.length];
    await commitUpdate({ edge_dock: next });
    if (next !== "none") {
      await api.dockNoteWindow(note.id, next, false);
    }
  };

  const handleMouseLeaveDock = () => {
    // Never auto-hide while the user has a popover/drawer open
    if (hasActiveOverlay) return;
    if (note.edge_dock !== "none") {
      setDockPeeking(true);
      void api.dockNoteWindow(note.id, note.edge_dock, true);
    }
  };

  const handleMouseEnterDock = () => {
    if (dockPeeking && note.edge_dock !== "none") {
      setDockPeeking(false);
      void api.dockNoteWindow(note.id, note.edge_dock, false);
    }
  };

  const handleAddTag = async () => {
    const clean = tagDraft.trim().replace(/^#+/, "");
    if (!clean) {
      setShowTagInput(false);
      return;
    }
    if (!note.tags.includes(clean)) {
      await commitUpdate({ tags: [...note.tags, clean] });
    }
    setTagDraft("");
    setShowTagInput(false);
  };

  const handleRemoveTag = async (tag: string) => {
    await commitUpdate({ tags: note.tags.filter((t) => t !== tag) });
  };

  const handleSinkCompletedTodos = async () => {
    const sorted = sortCompletedTodosToBottom(content);
    if (sorted !== content) {
      setContent(sorted);
      scheduleContentSave(title,sorted);
      await flush();
    }
  };

  const handleCopyMarkdown = async () => {
    const md = `# ${title}\n\n${content}`;
    await api.copyTextToClipboard(md);
    setCopiedMd(true);
    window.setTimeout(() => setCopiedMd(false), 1400);
  };

  const handleExportPngCard = async () => {
    try {
      const dataUrl = renderNoteCardPngDataUrl(
        { ...note, title, content },
        pinSealText
      );
      await api.saveExportedCardPng(title || "bq-note", dataUrl);
      setExportedHint(isTauriRuntime() ? "已存至 ./data/exports/" : "长图已下载");
      window.setTimeout(() => setExportedHint(""), 2200);
    } catch (err) {
      console.error("Failed to export card:", err);
    }
  };

  const handleOpenWikiLink = async (targetTitle: string) => {
    const target = await api.openNoteByTitle(targetTitle);
    onOpenLinkedNote?.(target);
  };

  const handleDelete = async () => {
    if (!(await flush())) return;
    await api.softDeleteNote(note.id);
    onDeleted(note.id);
  };

  return (
    <div
      className={`bq-skin flex h-full w-full flex-col ${reminderAlert ? "bq-reminder-alert" : ""}`}
      data-skin={note.skin}
      data-paper={note.paper_color}
      data-ink-variant={note.ink_variant}
      data-ink-font={inkFontStyle}
      style={{
        opacity: note.opacity,
        pointerEvents: note.click_through && !isStandaloneWindow ? "none" : "auto",
      }}
      onWheel={handleWheelOpacity}
      onMouseLeave={handleMouseLeaveDock}
      onMouseEnter={handleMouseEnterDock}
    >
      {/* Pure vector lightweight skin atmosphere layers (zero GPU filters) */}
      {isCeladon && (
        <CeladonSmokeDecorations
          tone={note.paper_color}
          watermark={note.celadon_watermark || "smoke"}
        />
      )}
      {isTibetSnow && (
        <TibetSnowDecorations
          variant={note.ink_variant}
          watermark={note.ink_watermark}
        />
      )}

      {/* Custom Frameless Title Bar */}
      <header
        className="bq-drag-region relative z-20 flex h-11 shrink-0 cursor-move items-center justify-between gap-2 px-3"
        style={{
          background: "var(--bq-bg-header)",
          borderBottom: "1px solid var(--bq-border)",
        }}
        onMouseDown={handleHeaderMouseDown}
        onDoubleClick={e => {
          if (!(e.target as Element).closest(".bq-no-drag, button, input")) handleToggleCollapse();
        }}
      >
        <div className="flex min-w-0 flex-1 items-center gap-2">
          {note.pinned && pinSealText !== "钉" ? (
            <VermilionSeal
              char={pinSealText}
              title="已置顶（点击取消）"
              active={note.pinned}
              onClick={() => void commitUpdate({ pinned: !note.pinned })}
            />
          ) : (
            <button
              type="button"
              onClick={() => void commitUpdate({ pinned: !note.pinned })}
              title={note.pinned ? "取消置顶" : "置顶窗口"}
              className="bq-no-drag rounded p-1.5 transition hover:bg-black/10 cursor-pointer"
              style={{
                color: note.pinned ? "var(--bq-accent)" : "var(--bq-text-muted)",
              }}
            >
              <Pin size={15} className={note.pinned ? "fill-current" : ""} />
            </button>
          )}

          <input
            type="text"
            value={title}
            onChange={(e) => {
              setTitle(e.target.value);
              scheduleContentSave(e.target.value, content);
            }}
            className="bq-no-drag min-w-0 flex-1 truncate bg-transparent text-[15px] font-semibold outline-none"
            style={{
              color: "var(--bq-text)",
              fontFamily: "var(--bq-font-title)",
            }}
            placeholder="无标题便签"
          />

          {/* Collapsed Todo Progress Summary Pill */}
          {note.collapsed && todoStats.total > 0 && (
            <span
              className="shrink-0 rounded-full px-2 py-0.5 font-mono text-xs font-semibold"
              style={{
                background: "var(--bq-accent-soft)",
                color: "var(--bq-accent)",
              }}
              title="待办完成进度"
            >
              {todoStats.done}/{todoStats.total}
            </span>
          )}
        </div>

        {/* Compact Action Controls */}
        <div className="bq-no-drag flex shrink-0 items-center gap-0.5">
          <button
            type="button"
            onClick={() => setMode((m) => (m === "edit" ? "preview" : "edit"))}
            title={mode === "edit" ? "切换预览 / 勾选待办与双链" : "切换编辑源码（含格式与计算条）"}
            className="rounded p-1.5 opacity-80 transition hover:bg-black/10 hover:opacity-100 cursor-pointer"
          >
            {mode === "edit" ? <Eye size={15} /> : <Pencil size={15} />}
          </button>

          <button
            type="button"
            onClick={() => {
              setShowSkinPicker((v) => !v);
              setShowReminder(false);
            }}
            title="皮肤、分组、字号与透明度"
            className="rounded p-1.5 opacity-80 transition hover:bg-black/10 hover:opacity-100 cursor-pointer"
            style={showSkinPicker ? { color: "var(--bq-accent)", opacity: 1 } : undefined}
          >
            <Palette size={15} />
          </button>

          <button
            type="button"
            onClick={() => setShowPomodoro((v) => !v)}
            title="内嵌番茄钟 / 倒计时"
            className="rounded p-1.5 opacity-80 transition hover:bg-black/10 hover:opacity-100 cursor-pointer"
            style={showPomodoro ? { color: "var(--bq-accent)", opacity: 1 } : undefined}
          >
            <Timer size={15} />
          </button>

          <button
            type="button"
            onClick={() => {
              setShowReminder((v) => !v);
              setShowSkinPicker(false);
            }}
            title="定时提醒"
            className="rounded p-1.5 opacity-80 transition hover:bg-black/10 hover:opacity-100 cursor-pointer"
            style={reminder?.enabled ? { color: "var(--bq-accent)", opacity: 1 } : undefined}
          >
            <Bell size={15} />
          </button>

          <button
            type="button"
            onClick={handleToggleCollapse}
            title={note.collapsed ? "展开便签" : "卷帘折叠"}
            className="rounded p-1.5 opacity-80 transition hover:bg-black/10 hover:opacity-100 cursor-pointer"
          >
            {note.collapsed ? <ChevronDown size={15} /> : <ChevronUp size={15} />}
          </button>

          <button
            type="button"
            aria-label="关闭桌面便签"
            onClick={() => void closeNote()}
            title="关闭桌面窗口（保留在管理中心）"
            className="bq-no-drag grid h-8 w-8 cursor-pointer place-items-center rounded-md hover:bg-black/10"
          >
            <X size={16} />
          </button>
        </div>
      </header>

      {windowError && <div role="alert" className="relative z-40 shrink-0 bg-amber-100 px-3 py-1 text-xs text-amber-950">{windowError}</div>}

      {/* Click-outside dismiss layer for popovers */}
      {(showSkinPicker || showReminder) && !note.collapsed && (
        <div
          className="bq-no-drag absolute inset-0 top-11 z-30 bg-black/5"
          onMouseDown={() => {
            setShowSkinPicker(false);
            setShowReminder(false);
          }}
        />
      )}

      {/* Skin + Workspace + Font Size + Opacity Popover */}
      {showSkinPicker && !note.collapsed && (
        <div
          className="bq-no-drag absolute top-12 right-2.5 z-40 max-h-[calc(100%-92px)] w-72 overflow-y-auto rounded-xl border p-3.5 shadow-xl"
          style={{
            background: "var(--bq-bg)",
            borderColor: "var(--bq-border)",
          }}
          onMouseDown={(e) => e.stopPropagation()}
        >
          <div className="mb-2.5 flex items-center justify-between text-sm font-semibold">
            <span>外观、字号与分组</span>
            <button
              type="button"
              onClick={() => setShowSkinPicker(false)}
              className="rounded p-1 opacity-70 hover:bg-black/10 hover:opacity-100 cursor-pointer"
              title="收起面板 (Esc)"
            >
              <X size={15} />
            </button>
          </div>

          <SkinPicker
            skin={note.skin}
            paperColor={note.paper_color}
            celadonWatermark={note.celadon_watermark || "smoke"}
            inkVariant={note.ink_variant}
            inkWatermark={note.ink_watermark}
            onChange={(patch) => void commitUpdate(patch)}
          />

          <div
            className="mt-3 space-y-2.5 border-t pt-3 text-[13px]"
            style={{ borderColor: "var(--bq-border)" }}
          >
            <div>
              <div className="mb-1.5 font-medium opacity-80">所属桌面分组</div>
              <div className="flex flex-wrap gap-1.5">
                {workspaces.map((ws) => (
                  <button
                    key={ws}
                    type="button"
                    onClick={() => void commitUpdate({ workspace: ws })}
                    className="rounded-md border px-2.5 py-1 text-xs transition cursor-pointer"
                    style={{
                      borderColor:
                        (note.workspace || "默认") === ws
                          ? "var(--bq-accent)"
                          : "var(--bq-border)",
                      background:
                        (note.workspace || "默认") === ws
                          ? "var(--bq-accent-soft)"
                          : "var(--bq-surface)",
                      color:
                        (note.workspace || "默认") === ws
                          ? "var(--bq-accent)"
                          : "var(--bq-text)",
                    }}
                  >
                    {ws}
                  </button>
                ))}
              </div>
            </div>

            <div>
              <div className="mb-1 flex items-center justify-between opacity-80">
                <span>正文清晰字号 (Ctrl+±)</span>
                <span className="font-mono font-semibold">{note.font_size || 16}px</span>
              </div>
              <input
                type="range"
                min={13}
                max={28}
                value={note.font_size || 16}
                onChange={(e) =>
                  void commitUpdate({ font_size: Number(e.target.value) })
                }
                className="w-full accent-[var(--bq-accent)]"
              />
            </div>

            <div>
              <div className="mb-1 flex items-center justify-between opacity-80">
                <span>窗口透明度 (Ctrl+滚轮)</span>
                <span className="font-mono font-semibold">{Math.round(note.opacity * 100)}%</span>
              </div>
              <input
                type="range"
                min={30}
                max={100}
                value={Math.round(note.opacity * 100)}
                onChange={(e) =>
                  void commitUpdate({ opacity: Number(e.target.value) / 100 })
                }
                className="w-full accent-[var(--bq-accent)]"
              />
            </div>
          </div>
        </div>
      )}

      {/* Reminder Popover */}
      {showReminder && !note.collapsed && (
        <ReminderPopover
          note={note}
          existing={reminder}
          onSaved={(rem) => onReminderSaved?.(rem)}
          onDeleted={(id) => onReminderDeleted?.(id)}
          onClose={() => setShowReminder(false)}
        />
      )}

      {/* Main Body */}
      {!note.collapsed && (
        <>
          {showPomodoro && (
            <PomodoroBar skin={note.skin} onClose={() => setShowPomodoro(false)} />
          )}

          {/* Compact Tags Strip */}
          {(note.tags.length > 0 || showTagInput) && (
            <div
              className="bq-no-drag relative z-10 flex flex-wrap items-center gap-1.5 px-4 pt-2 text-xs"
              style={{ color: "var(--bq-text-muted)" }}
            >
              {note.tags.map((tag) => (
                <span
                  key={tag}
                  className="inline-flex items-center gap-1 rounded-full px-2.5 py-0.5 text-xs"
                  style={{
                    background: "var(--bq-accent-soft)",
                    color: "var(--bq-accent)",
                  }}
                >
                  #{tag}
                  <button
                    type="button"
                    onClick={() => void handleRemoveTag(tag)}
                    className="opacity-65 hover:opacity-100 cursor-pointer"
                    title="移除标签"
                  >
                    ×
                  </button>
                </span>
              ))}
              {showTagInput && (
                <input
                  type="text"
                  value={tagDraft}
                  onChange={(e) => setTagDraft(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === "Enter") {
                      e.preventDefault();
                      void handleAddTag();
                    } else if (e.key === "Escape") {
                      setShowTagInput(false);
                      setTagDraft("");
                    }
                  }}
                  onBlur={() => void handleAddTag()}
                  autoFocus
                  placeholder="输入标签回车"
                  className="w-28 rounded-full border px-2.5 py-0.5 text-xs outline-none"
                  style={{
                    borderColor: "var(--bq-accent)",
                    background: "var(--bq-surface)",
                    color: "var(--bq-text)",
                  }}
                />
              )}
            </div>
          )}

          <div className="relative z-10 min-h-0 flex-1 overflow-hidden">
            <NoteEditor
              content={content}
              skin={note.skin}
              fontSize={note.font_size || 16}
              mode={mode}
              allNoteTitles={allNoteTitles}
              onChange={(next) => {
                setContent(next);
                scheduleContentSave(title, next);
              }}
              onChangeFontSize={(sz) => void commitUpdate({ font_size: sz })}
              onOpenWikiLink={(t) => void handleOpenWikiLink(t)}
              onToggleMode={() => setMode((m) => (m === "edit" ? "preview" : "edit"))}
            />
          </div>

          {/* Slim Bottom Status & Power-User Bar */}
          <footer
            className="bq-no-drag relative z-10 flex items-center justify-between border-t px-3 py-1.5 text-xs"
            style={{
              borderColor: "var(--bq-border)",
              color: "var(--bq-text-muted)",
              background: "var(--bq-surface)",
            }}
          >
            <div className="flex items-center gap-1.5">
              <button
                type="button"
                onClick={() => void commitUpdate({ click_through: !note.click_through })}
                title="鼠标穿透模式（桌面贴纸，按 Alt+Shift+T 或托盘解除）"
                className="flex items-center gap-1 rounded px-1.5 py-0.5 transition hover:bg-black/10 cursor-pointer"
                style={
                  note.click_through
                    ? { color: "var(--bq-accent)", background: "var(--bq-accent-soft)" }
                    : undefined
                }
              >
                <Ghost size={13} />
                <span>{note.click_through ? "穿透中" : "穿透"}</span>
              </button>

              <button
                type="button"
                onClick={() => void handleCycleEdgeDock()}
                title="拖近屏幕边缘会自动贴边，也可手动切换（无/顶/左/右）"
                className="flex items-center gap-1 rounded px-1.5 py-0.5 transition hover:bg-black/10 cursor-pointer"
                style={
                  note.edge_dock !== "none"
                    ? { color: "var(--bq-accent)", background: "var(--bq-accent-soft)" }
                    : undefined
                }
              >
                <PanelTop size={13} />
                <span>
                  {note.edge_dock === "none"
                    ? "贴边"
                    : note.edge_dock === "top"
                      ? "顶贴"
                      : note.edge_dock === "left"
                        ? "左贴"
                        : "右贴"}
                </span>
              </button>

              {/* Quick A- / A+ font size stepper available in both Preview & Edit modes */}
              <div
                className="flex items-center rounded border px-0.5 font-mono text-[11px]"
                style={{ borderColor: "var(--bq-border)" }}
                title="快捷调整字号（也可按 Ctrl++ / Ctrl+-）"
              >
                <button
                  type="button"
                  onClick={() =>
                    void commitUpdate({
                      font_size: Math.max(12, (note.font_size || 16) - 1),
                    })
                  }
                  className="px-1 py-0.5 hover:bg-black/10 cursor-pointer"
                >
                  A-
                </button>
                <span className="px-1 opacity-75">{note.font_size || 16}</span>
                <button
                  type="button"
                  onClick={() =>
                    void commitUpdate({
                      font_size: Math.min(28, (note.font_size || 16) + 1),
                    })
                  }
                  className="px-1 py-0.5 hover:bg-black/10 cursor-pointer"
                >
                  A+
                </button>
              </div>

              {todoStats.total > 0 && (
                <button
                  type="button"
                  onClick={() => void handleSinkCompletedTodos()}
                  title="点击一键将已完成待办沉底"
                  className="flex items-center gap-1 rounded px-1.5 py-0.5 font-mono text-xs transition hover:bg-black/10 cursor-pointer"
                  style={{
                    color:
                      todoStats.done === todoStats.total
                        ? "var(--bq-accent)"
                        : "var(--bq-text-muted)",
                  }}
                >
                  <ArrowDownWideNarrow size={12} />
                  {todoStats.done}/{todoStats.total}
                </button>
              )}
            </div>

            <div className="flex items-center gap-0.5">
              {exportedHint ? (
                <span className="px-1 text-xs" style={{ color: "var(--bq-accent)" }}>
                  {exportedHint}
                </span>
              ) : (
                <button
                  type="button"
                  onClick={() => void handleExportPngCard()}
                  title="一键导出高清皮肤长图 (PNG)"
                  className="rounded p-1 transition hover:bg-black/10 cursor-pointer"
                >
                  <ImageDown size={14} />
                </button>
              )}

              <button
                type="button"
                onClick={() => setShowTagInput(true)}
                title="添加 #标签"
                className="rounded p-1 transition hover:bg-black/10 cursor-pointer"
              >
                <Tag size={14} />
              </button>

              <button
                type="button"
                onClick={() => void handleCopyMarkdown()}
                title="一键复制 Markdown 全文"
                className="rounded p-1 transition hover:bg-black/10 cursor-pointer"
                style={copiedMd ? { color: "var(--bq-accent)" } : undefined}
              >
                {copiedMd ? <Check size={14} /> : <Copy size={14} />}
              </button>

              <button
                type="button"
                onClick={async () => { if (await flush()) setShowRevisions(true); }}
                title="历史版本回溯"
                className="rounded p-1 transition hover:bg-black/10 cursor-pointer"
              >
                <History size={14} />
              </button>

              <button
                type="button"
                onClick={async () => {
                  if (!(await flush())) return;
                  if (!note.locked) {
                    setLockModal("set-lock");
                  } else if (note.is_unlocked) {
                    setLockModal("remove-lock");
                  }
                }}
                title={note.locked ? "管理加密锁" : "给此便签加密码锁"}
                className="rounded p-1 transition hover:bg-black/10 cursor-pointer"
                style={note.locked ? { color: "var(--bq-accent)" } : undefined}
              >
                {note.locked ? <Unlock size={14} /> : <Lock size={14} />}
              </button>

              <button
                type="button"
                onClick={() => void handleDelete()}
                title="移入回收站"
                className="rounded p-1 transition hover:bg-black/10 cursor-pointer"
                style={{ color: "var(--bq-danger)" }}
              >
                <Trash2 size={14} />
              </button>
            </div>
          </footer>
        </>
      )}

      {/* Revision History Drawer */}
      {showRevisions && (
        <RevisionDrawer
          note={note}
          onRestored={(restored) => {
            setTitle(restored.title);
            setContent(restored.content);
            onUpdated(restored);
          }}
          onClose={() => setShowRevisions(false)}
        />
      )}

      {/* Encrypted Note Lock Screen */}
      {note.locked && !note.is_unlocked && !note.collapsed && (
        <LockOverlay
          note={note}
          mode="unlock"
          onSuccess={(unlocked) => onUpdated(unlocked)}
        />
      )}

      {/* Set / Remove Lock Dialog */}
      {lockModal && !note.collapsed && (
        <LockOverlay
          note={note}
          mode={lockModal}
          onSuccess={(updated) => {
            setLockModal(null);
            onUpdated(updated);
          }}
          onCancel={() => setLockModal(null)}
        />
      )}
    </div>
  );
};
