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
    try {
      await api.copyTextToClipboard(item.content);
      setCopiedId(item.id);
      window.setTimeout(() => setCopiedId(null), 1200);
    } catch (err) {
      console.error("Failed to copy clipboard item:", err);
    }
  };

  const handleToNote = async (item: ClipboardItem) => {
    try {
      const note = await api.clipboardItemToNote(item);
      onConvertedToNote(note);
    } catch (err) {
      console.error("Failed to convert clipboard item to note:", err);
    }
  };

  const handleDelete = async (id: string) => {
    try {
      await api.deleteClipboardItem(id);
      onRefresh();
    } catch (err) {
      console.error("Failed to delete clipboard item:", err);
    }
  };

  const handleClear = async () => {
    try {
      await api.clearClipboard();
      onRefresh();
    } catch (err) {
      console.error("Failed to clear clipboard:", err);
    }
  };

  return (
    <div className="flex h-full flex-col gap-3.5">
      <div className="flex items-center gap-2.5">
        <div
          className="flex flex-1 items-center gap-2 rounded-xl border px-3 py-2 text-sm"
          style={{
            borderColor: "var(--bq-border)",
            background: "var(--bq-surface)",
          }}
        >
          <Search size={16} className="opacity-55" />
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
          className="rounded-xl border px-3.5 py-2 text-sm opacity-80 transition hover:bg-black/10 hover:opacity-100 cursor-pointer"
          style={{ borderColor: "var(--bq-border)" }}
        >
          清空历史
        </button>
      </div>

      {filtered.length === 0 ? (
        <div
          className="flex flex-1 flex-col items-center justify-center gap-2.5 rounded-xl border border-dashed py-14 text-sm opacity-60"
          style={{ borderColor: "var(--bq-border)" }}
        >
          <Clipboard size={26} />
          <span>暂无剪贴板记录。复制任意文字或图片后会自动捕获到这里。</span>
        </div>
      ) : (
        <div className="space-y-2.5 overflow-y-auto pr-1">
          {filtered.map((item) => (
            <div
              key={item.id}
              className="group rounded-xl border p-4 transition"
              style={{
                borderColor: "var(--bq-border)",
                background: "var(--bq-surface)",
              }}
            >
              <div className="flex items-start justify-between gap-3">
                <div className="min-w-0 flex-1">
                  <div className="mb-1.5 flex items-center gap-1.5 text-xs opacity-65">
                    {item.kind === "image" ? <ImageIcon size={13} /> : <Clipboard size={13} />}
                    <span>
                      {new Date(item.created_at).toLocaleString("zh-CN", {
                        month: "2-digit",
                        day: "2-digit",
                        hour: "2-digit",
                        minute: "2-digit",
                      })}
                    </span>
                  </div>
                  <p className="line-clamp-3 whitespace-pre-wrap break-all font-mono text-sm leading-relaxed">
                    {item.preview}
                  </p>
                </div>

                <div className="flex shrink-0 items-center gap-1.5">
                  <button
                    type="button"
                    onClick={() => void handleToNote(item)}
                    title="一键钉为桌面便签"
                    className="flex items-center gap-1 rounded-lg px-3 py-1.5 text-xs font-medium text-white transition opacity-95 hover:opacity-100 cursor-pointer"
                    style={{ background: "var(--bq-accent)" }}
                  >
                    <StickyNote size={13} />
                    转便签
                  </button>
                  <button
                    type="button"
                    onClick={() => void handleCopy(item)}
                    title="复制回剪贴板"
                    className="rounded-lg border p-2 text-xs transition hover:bg-black/10 cursor-pointer"
                    style={{ borderColor: "var(--bq-border)" }}
                  >
                    {copiedId === item.id ? (
                      <span className="text-xs">已复制</span>
                    ) : (
                      <Copy size={14} />
                    )}
                  </button>
                  <button
                    type="button"
                    onClick={() => void handleDelete(item.id)}
                    title="删除记录"
                    className="rounded-lg p-2 opacity-65 transition hover:bg-black/10 hover:opacity-100 cursor-pointer"
                    style={{ color: "var(--bq-danger)" }}
                  >
                    <Trash2 size={14} />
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
