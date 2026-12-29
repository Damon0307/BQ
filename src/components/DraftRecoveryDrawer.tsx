import React, { useMemo, useState } from "react";
import { CopyPlus, FileDiff, RotateCcw, Trash2, X } from "lucide-react";
import { computeLineDiff } from "../lib/diff";
import { Note, RecoveryDraft } from "../types";

interface DraftRecoveryDrawerProps {
  note: Note;
  draft: RecoveryDraft;
  variant?: "drawer" | "modal";
  onRestoreToCurrent: (draft: RecoveryDraft) => Promise<void> | void;
  onSaveAsCopy: (draft: RecoveryDraft) => Promise<void> | void;
  onDiscard: (draft: RecoveryDraft) => Promise<void> | void;
  onClose: () => void;
}

export const DraftRecoveryDrawer: React.FC<DraftRecoveryDrawerProps> = ({
  note,
  draft,
  variant = "drawer",
  onRestoreToCurrent,
  onSaveAsCopy,
  onDiscard,
  onClose,
}) => {
  const [busyAction, setBusyAction] = useState<"restore" | "copy" | "discard" | null>(null);
  const [error, setError] = useState("");

  const diffLines = useMemo(
    () => computeLineDiff(note.content, draft.content),
    [note.content, draft.content]
  );

  const savedTimeLabel = useMemo(() => {
    try {
      return new Date(draft.saved_at).toLocaleString("zh-CN", {
        month: "2-digit",
        day: "2-digit",
        hour: "2-digit",
        minute: "2-digit",
        second: "2-digit",
      });
    } catch {
      return draft.saved_at;
    }
  }, [draft.saved_at]);

  const titleChanged = draft.title !== note.title;

  const runAction = async (
    action: "restore" | "copy" | "discard",
    fn: (d: RecoveryDraft) => Promise<void> | void
  ) => {
    if (busyAction) return;
    setBusyAction(action);
    setError("");
    try {
      await fn(draft);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err || "操作失败，请重试"));
    } finally {
      setBusyAction(null);
    }
  };

  const innerContent = (
    <>
      <div
        className="flex items-center justify-between border-b px-3.5 py-2.5 text-xs font-semibold"
        style={{ borderColor: "var(--bq-border)" }}
      >
        <div className="flex min-w-0 items-center gap-1.5">
          <FileDiff size={15} className="shrink-0" style={{ color: "var(--bq-accent)" }} />
          <span className="truncate">未提交草稿恢复对比</span>
          <span className="shrink-0 font-mono text-[10px] font-normal opacity-65">
            {savedTimeLabel}
          </span>
        </div>
        <button
          type="button"
          onClick={onClose}
          title="暂不处理（保留草稿）"
          className="rounded p-1 hover:bg-black/10 cursor-pointer"
        >
          <X size={14} />
        </button>
      </div>

      <div
        className="border-b px-3.5 py-2 text-[11px] leading-relaxed opacity-80"
        style={{ borderColor: "var(--bq-border)", background: "var(--bq-surface)" }}
      >
        原文件尚未被覆盖。你可以确认差异后恢复到当前便签，或直接另存为独立副本以同时保留两份内容。
      </div>

      {error && (
        <div
          role="alert"
          className="border-b px-3.5 py-1.5 text-[11px]"
          style={{
            borderColor: "var(--bq-border)",
            color: "var(--bq-danger)",
            background: "rgba(196,60,53,0.1)",
          }}
        >
          {error}
        </div>
      )}

      {titleChanged && (
        <div
          className="border-b px-3.5 py-2 text-[11px]"
          style={{ borderColor: "var(--bq-border)" }}
        >
          <div className="opacity-65">标题变化：</div>
          <div className="mt-1 space-y-0.5 font-mono">
            <div className="rounded px-1.5 py-0.5" style={{ background: "rgba(220, 38, 38, 0.12)" }}>
              - {note.title || "无标题便签"}
            </div>
            <div className="rounded px-1.5 py-0.5" style={{ background: "rgba(22, 163, 74, 0.12)" }}>
              + {draft.title || "无标题便签"}
            </div>
          </div>
        </div>
      )}

      <div className="bq-selectable min-h-0 flex-1 overflow-y-auto px-3.5 py-2.5 font-mono text-[11px] leading-relaxed">
        <div className="mb-1.5 text-[10px] opacity-60">
          红底为原文件当前内容，绿底为未提交草稿新增/修改内容：
        </div>
        {diffLines.map((line, i) => (
          <div
            key={i}
            className="whitespace-pre-wrap break-words rounded px-1.5 py-0.5"
            style={{
              background:
                line.type === "remove"
                  ? "rgba(220, 38, 38, 0.14)"
                  : line.type === "add"
                    ? "rgba(22, 163, 74, 0.14)"
                    : "transparent",
            }}
          >
            <span className="mr-1.5 inline-block w-3 select-none opacity-60">
              {line.type === "remove" ? "-" : line.type === "add" ? "+" : " "}
            </span>
            {line.text || " "}
          </div>
        ))}
      </div>

      <div
        className="flex flex-wrap items-center justify-between gap-2 border-t px-3.5 py-2.5"
        style={{ borderColor: "var(--bq-border)", background: "var(--bq-surface)" }}
      >
        <button
          type="button"
          disabled={busyAction !== null}
          onClick={() => void runAction("discard", onDiscard)}
          className="inline-flex items-center gap-1 rounded-md border px-2.5 py-1 text-xs opacity-80 transition hover:bg-black/5 hover:opacity-100 disabled:opacity-45 cursor-pointer"
          style={{ borderColor: "var(--bq-border)" }}
        >
          <Trash2 size={12} />
          {busyAction === "discard" ? "清理中..." : "放弃草稿"}
        </button>

        <div className="flex flex-wrap items-center gap-1.5">
          <button
            type="button"
            disabled={busyAction !== null}
            onClick={() => void runAction("copy", onSaveAsCopy)}
            className="inline-flex items-center gap-1 rounded-md border px-2.5 py-1 text-xs font-medium transition hover:opacity-90 disabled:opacity-45 cursor-pointer"
            style={{
              borderColor: "var(--bq-accent)",
              background: "var(--bq-accent-soft)",
              color: "var(--bq-accent)",
            }}
          >
            <CopyPlus size={12} />
            {busyAction === "copy" ? "另存中..." : "另存为副本"}
          </button>

          <button
            type="button"
            disabled={busyAction !== null}
            onClick={() => void runAction("restore", onRestoreToCurrent)}
            className="inline-flex items-center gap-1 rounded-md px-2.5 py-1 text-xs font-medium text-white transition hover:opacity-90 disabled:opacity-45 cursor-pointer"
            style={{ background: "var(--bq-accent)" }}
          >
            <RotateCcw size={12} />
            {busyAction === "restore" ? "恢复中..." : "恢复到当前便签"}
          </button>
        </div>
      </div>
    </>
  );

  if (variant === "modal") {
    return (
      <div
        className="bq-no-drag fixed inset-0 z-50 flex items-center justify-center bg-black/35 p-4"
        onMouseDown={(e) => {
          if (e.target === e.currentTarget) onClose();
        }}
      >
        <div
          role="dialog"
          aria-modal="true"
          aria-label="未提交草稿恢复对比"
          className="flex max-h-[82vh] w-full max-w-2xl flex-col overflow-hidden rounded-xl border shadow-2xl"
          style={{ background: "var(--bq-bg)", borderColor: "var(--bq-border)" }}
        >
          {innerContent}
        </div>
      </div>
    );
  }

  return (
    <div
      role="dialog"
      aria-label="未提交草稿恢复对比"
      className="bq-no-drag absolute inset-x-0 top-[44px] bottom-0 z-30 flex flex-col"
      style={{ background: "var(--bq-bg)" }}
    >
      {innerContent}
    </div>
  );
};
