import React, { useEffect, useState } from "react";
import { History, RotateCcw, X } from "lucide-react";
import { api } from "../lib/api";
import { computeLineDiff } from "../lib/diff";
import { Note, NoteRevision } from "../types";

interface RevisionDrawerProps {
  note: Note;
  onRestored: (note: Note) => void;
  onClose: () => void;
}

export const RevisionDrawer: React.FC<RevisionDrawerProps> = ({
  note,
  onRestored,
  onClose,
}) => {
  const [revisions, setRevisions] = useState<NoteRevision[]>([]);
  const [selectedId, setSelectedId] = useState<number | null>(null);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    let active = true;
    api
      .listRevisions(note.id)
      .then((list) => {
        if (!active) return;
        setRevisions(list);
        if (list.length > 0) setSelectedId(list[0].id);
      })
      .finally(() => active && setLoading(false));
    return () => {
      active = false;
    };
  }, [note.id]);

  const selected = revisions.find((r) => r.id === selectedId) ?? null;
  const diffLines = selected ? computeLineDiff(selected.content, note.content) : [];

  const handleRestore = async () => {
    if (!selected) return;
    const restored = await api.restoreRevision(note.id, selected.id);
    onRestored(restored);
    onClose();
  };

  return (
    <div
      className="bq-no-drag absolute inset-x-0 top-11 bottom-0 z-30 flex flex-col"
      style={{ background: "var(--bq-bg)" }}
    >
      <div
        className="flex items-center justify-between border-b px-3 py-2 text-xs font-semibold"
        style={{ borderColor: "var(--bq-border)" }}
      >
        <div className="flex items-center gap-1.5">
          <History size={14} style={{ color: "var(--bq-accent)" }} />
          <span>历史版本回溯 ({revisions.length})</span>
        </div>
        <button
          type="button"
          onClick={onClose}
          className="rounded p-1 hover:bg-black/10 cursor-pointer"
        >
          <X size={14} />
        </button>
      </div>

      {loading ? (
        <div className="flex flex-1 items-center justify-center text-xs opacity-60">
          正在读取本地快照...
        </div>
      ) : revisions.length === 0 ? (
        <div className="flex flex-1 items-center justify-center px-4 text-center text-xs opacity-60">
          暂无历史快照。修改内容自动保存后会生成版本记录。
        </div>
      ) : (
        <div className="flex min-h-0 flex-1 flex-col">
          <div
            className="flex gap-1.5 overflow-x-auto border-b px-2.5 py-2"
            style={{ borderColor: "var(--bq-border)" }}
          >
            {revisions.map((rev, idx) => {
              const active = rev.id === selectedId;
              const label = new Date(rev.created_at).toLocaleString("zh-CN", {
                month: "2-digit",
                day: "2-digit",
                hour: "2-digit",
                minute: "2-digit",
              });
              return (
                <button
                  key={rev.id}
                  type="button"
                  onClick={() => setSelectedId(rev.id)}
                  className="shrink-0 rounded-md border px-2 py-1 text-[11px] transition cursor-pointer"
                  style={{
                    borderColor: active ? "var(--bq-accent)" : "var(--bq-border)",
                    background: active ? "var(--bq-accent-soft)" : "var(--bq-surface)",
                  }}
                >
                  #{revisions.length - idx} · {label}
                </button>
              );
            })}
          </div>

          <div className="bq-selectable min-h-0 flex-1 overflow-y-auto px-3 py-2 font-mono text-[11px] leading-relaxed">
            <div className="mb-1.5 text-[10px] opacity-60">
              红底为该历史版本独有行，绿底为当前版本新增行：
            </div>
            {diffLines.map((line, i) => (
              <div
                key={i}
                className="whitespace-pre-wrap rounded px-1.5 py-0.5"
                style={{
                  background:
                    line.type === "remove"
                      ? "rgba(220, 38, 38, 0.14)"
                      : line.type === "add"
                        ? "rgba(22, 163, 74, 0.14)"
                        : "transparent",
                }}
              >
                <span className="mr-1.5 inline-block w-3 opacity-60">
                  {line.type === "remove" ? "-" : line.type === "add" ? "+" : " "}
                </span>
                {line.text || " "}
              </div>
            ))}
          </div>

          <div
            className="flex items-center justify-end gap-2 border-t px-3 py-2"
            style={{ borderColor: "var(--bq-border)" }}
          >
            <button
              type="button"
              onClick={onClose}
              className="rounded-md border px-2.5 py-1 text-xs hover:bg-black/5 cursor-pointer"
              style={{ borderColor: "var(--bq-border)" }}
            >
              取消
            </button>
            <button
              type="button"
              onClick={handleRestore}
              className="flex items-center gap-1 rounded-md px-2.5 py-1 text-xs font-medium text-white cursor-pointer"
              style={{ background: "var(--bq-accent)" }}
            >
              <RotateCcw size={12} />
              恢复此版本
            </button>
          </div>
        </div>
      )}
    </div>
  );
};
