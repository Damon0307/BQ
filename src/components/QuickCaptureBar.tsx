import React, { useEffect, useRef, useState } from "react";
import { CornerDownLeft, Sparkles, StickyNote, X } from "lucide-react";
import { listen } from "@tauri-apps/api/event";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { api, isTauriRuntime } from "../lib/api";
import { AppConfig, Note } from "../types";

interface QuickCaptureBarProps {
  onCaptured?: (note: Note) => void;
  onClose?: () => void;
}

/**
 * Spotlight-style Quick Capture bar (Alt+Shift+Space):
 * - Enter: append timestamped entry to today's daily note (with #tag extraction)
 * - Ctrl+Enter: create a brand-new standalone floating sticky note
 * - Esc: hide immediately
 */
export const QuickCaptureBar: React.FC<QuickCaptureBarProps> = ({
  onCaptured,
  onClose,
}) => {
  const [text, setText] = useState("");
  const [config, setConfig] = useState<AppConfig | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const inputRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    void api.getConfig().then(setConfig);
    requestAnimationFrame(() => inputRef.current?.focus());
    if (!isTauriRuntime()) return;
    let unsub: (() => void) | undefined;
    void listen("bq://quick-capture-focus", () => {
      requestAnimationFrame(() => inputRef.current?.focus());
    }).then((u) => {
      unsub = u;
    });
    return () => unsub?.();
  }, []);

  const dismiss = async () => {
    setText("");
    if (isTauriRuntime()) {
      await getCurrentWindow().hide();
    } else {
      onClose?.();
    }
  };

  const submit = async (asNewNote: boolean) => {
    if (!text.trim() || submitting) return;
    setSubmitting(true);
    try {
      const note = await api.quickCaptureSubmit(text, asNewNote, asNewNote);
      setText("");
      onCaptured?.(note);
      if (!isTauriRuntime()) onClose?.();
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div
      className="bq-skin flex h-full w-full flex-col justify-between p-3.5"
      data-skin={config?.default_skin ?? "classic-paper"}
      data-paper={config?.default_paper_color ?? "celadon"}
      data-ink-variant={config?.default_ink_variant ?? "day"}
    >
      <div className="flex items-center gap-2.5">
        <span
          className="flex h-7 w-7 shrink-0 items-center justify-center rounded-lg text-white"
          style={{ background: "var(--bq-accent)" }}
        >
          <Sparkles size={15} />
        </span>

        <input
          ref={inputRef}
          type="text"
          value={text}
          onChange={(e) => setText(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Escape") {
              e.preventDefault();
              void dismiss();
            } else if (e.key === "Enter" && (e.ctrlKey || e.metaKey)) {
              e.preventDefault();
              void submit(true);
            } else if (e.key === "Enter") {
              e.preventDefault();
              void submit(false);
            }
          }}
          placeholder="随时速记一条灵感或待办，支持 #标签..."
          className="min-w-0 flex-1 bg-transparent text-sm outline-none placeholder:opacity-50"
          style={{ color: "var(--bq-text)" }}
          autoFocus
        />

        <button
          type="button"
          onClick={() => void dismiss()}
          className="rounded p-1 opacity-60 hover:bg-black/10 hover:opacity-100 cursor-pointer"
          title="关闭 (Esc)"
        >
          <X size={15} />
        </button>
      </div>

      <div
        className="mt-2.5 flex items-center justify-between border-t pt-2 text-[11px]"
        style={{ borderColor: "var(--bq-border)", color: "var(--bq-text-muted)" }}
      >
        <span>输入 `#标签` 可自动归类 · Esc 收起</span>
        <div className="flex items-center gap-1.5">
          <button
            type="button"
            disabled={!text.trim() || submitting}
            onClick={() => void submit(false)}
            className="flex items-center gap-1 rounded-md px-2.5 py-1 font-medium text-white disabled:opacity-45 cursor-pointer"
            style={{ background: "var(--bq-accent)" }}
          >
            <CornerDownLeft size={11} />
            记入今日速记 (Enter)
          </button>
          <button
            type="button"
            disabled={!text.trim() || submitting}
            onClick={() => void submit(true)}
            className="flex items-center gap-1 rounded-md border px-2 py-1 disabled:opacity-45 hover:bg-black/10 cursor-pointer"
            style={{ borderColor: "var(--bq-border)" }}
          >
            <StickyNote size={11} />
            独立便签 (Ctrl+Enter)
          </button>
        </div>
      </div>
    </div>
  );
};
