import React, { useMemo, useState } from "react";
import { Clipboard, Copy, Image as ImageIcon, Search, StickyNote, Trash2 } from "lucide-react";
import { api } from "../lib/api";
import { ClipboardItem, Note } from "../types";

interface ClipboardPanelProps {
  items: ClipboardItem[];
  onRefresh: () => void;
  onConvertedToNote: (note: Note) => void;
}

export const ClipboardPanel: React.FC<ClipboardPanelProps> = ({
  items,
  onRefresh,
  onConvertedToNote,
}) => {
  const [query, setQuery] = useState("");
  const [copiedId, setCopiedId] = useState<string | null>(null);

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return items;
    return items.filter(
      (i) =>
        i.preview.toLowerCase().includes(q) || i.content.toLowerCase().includes(q)
    );
  }, [items, query]);

  const handleCopy = async (item: ClipboardItem) => {
    await api.copyTextToClipboard(item.content);
    setCopiedId(item.id);
    window.setTimeout(() => setCopiedId(null), 1200);
  };

  const handleToNote = async (item: ClipboardItem) => {
    const note = await api.clipboardItemToNote(item);
    onConvertedToNote(note);
  };

  const handleDelete = async (id: string) => {
    await api.deleteClipboardItem(id);
    onRefresh();
  };

  const handleClear = async () => {
    await api.clearClipboard();
    onRefresh();
  };

  return (
    <div className="flex h-full flex-col gap-3">
      <div className="flex items-center gap-2">
        <div
          className="flex flex-1 items-center gap-2 rounded-lg border px-2.5 py-1.5 text-xs"
          style={{
            borderColor: "var(--bq-border)",
            background: "var(--bq-surface)",
          }}
        >
          <Search size={14} className="opacity-55" />
          <input
            type="text"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="搜索剪贴板历史（文本 / 代码 / 图片）..."
            className="w-full bg-transparent outline-none"
            style={{ color: "var(--bq-text)" }}
          />
        </div>
        <button
          type="button"
          onClick={() => void handleClear()}
          className="rounded-lg border px-2.5 py-1.5 text-xs opacity-75 transition hover:bg-black/10 hover:opacity-100 cursor-pointer"
          style={{ borderColor: "var(--bq-border)" }}
        >
          清空历史
        </button>
      </div>

      {filtered.length === 0 ? (
        <div
          className="flex flex-1 flex-col items-center justify-center gap-2 rounded-xl border border-dashed py-12 text-xs opacity-55"
          style={{ borderColor: "var(--bq-border)" }}
        >
          <Clipboard size={24} />
          <span>暂无剪贴板记录。复制任意文字或图片后会自动捕获到这里。</span>
        </div>
      ) : (
        <div className="space-y-2 overflow-y-auto pr-1">
          {filtered.map((item) => (
            <div
              key={item.id}
              className="group rounded-xl border p-3 transition"
              style={{
                borderColor: "var(--bq-border)",
                background: "var(--bq-surface)",
              }}
            >
              <div className="flex items-start justify-between gap-2">
                <div className="min-w-0 flex-1">
                  <div className="mb-1 flex items-center gap-1.5 text-[11px] opacity-60">
                    {item.kind === "image" ? <ImageIcon size={12} /> : <Clipboard size={12} />}
                    <span>
                      {new Date(item.created_at).toLocaleString("zh-CN", {
                        month: "2-digit",
                        day: "2-digit",
                        hour: "2-digit",
                        minute: "2-digit",
                      })}
                    </span>
                  </div>
                  <p className="line-clamp-3 whitespace-pre-wrap break-all font-mono text-xs leading-relaxed">
                    {item.preview}
                  </p>
                </div>

                <div className="flex shrink-0 items-center gap-1">
                  <button
                    type="button"
                    onClick={() => void handleToNote(item)}
                    title="一键钉为桌面便签"
                    className="flex items-center gap-1 rounded-lg px-2 py-1 text-[11px] font-medium text-white transition opacity-90 hover:opacity-100 cursor-pointer"
                    style={{ background: "var(--bq-accent)" }}
                  >
                    <StickyNote size={12} />
                    转便签
                  </button>
                  <button
                    type="button"
                    onClick={() => void handleCopy(item)}
                    title="复制回剪贴板"
                    className="rounded-lg border p-1.5 text-xs transition hover:bg-black/10 cursor-pointer"
                    style={{ borderColor: "var(--bq-border)" }}
                  >
                    {copiedId === item.id ? (
                      <span className="text-[10px]">已复制</span>
                    ) : (
                      <Copy size={12} />
                    )}
                  </button>
                  <button
                    type="button"
                    onClick={() => void handleDelete(item.id)}
                    title="删除记录"
                    className="rounded-lg p-1.5 opacity-60 transition hover:bg-black/10 hover:opacity-100 cursor-pointer"
                    style={{ color: "var(--bq-danger)" }}
                  >
                    <Trash2 size={12} />
                  </button>
                </div>
              </div>
            </div>
          ))}
        </div>
      )}
    </div>
  );
};
