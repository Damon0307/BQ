import React, { useEffect, useRef, useState } from "react";
import { Bold, CheckSquare, Clock, Code, Heading2, Minus, Quote } from "lucide-react";
import { api } from "../lib/api";
import { parseMarkdownLines, toggleTodoLineClient } from "../lib/markdown";
import { SkinId } from "../types";

interface NoteEditorProps {
  content: string;
  skin: SkinId;
  fontSize?: number;
  mode: "edit" | "preview";
  onChange: (nextContent: string) => void;
  onChangeFontSize?: (nextSize: number) => void;
  onToggleMode: () => void;
}

/**
 * Renders inline Markdown formatting (bold, italic, inline code, links) safely via React elements.
 */
function renderInline(text: string): React.ReactNode[] {
  const tokens: React.ReactNode[] = [];
  const regex = /(\*\*[^*]+\*\*|`[^`]+`|\[([^\]]+)\]\((https?:\/\/[^)]+)\)|\*[^*]+\*)/g;
  let lastIndex = 0;
  let match: RegExpExecArray | null;
  let key = 0;

  while ((match = regex.exec(text)) !== null) {
    if (match.index > lastIndex) {
      tokens.push(text.slice(lastIndex, match.index));
    }
    const token = match[0];
    if (token.startsWith("**") && token.endsWith("**")) {
      tokens.push(<strong key={key++}>{token.slice(2, -2)}</strong>);
    } else if (token.startsWith("`") && token.endsWith("`")) {
      tokens.push(<code key={key++}>{token.slice(1, -1)}</code>);
    } else if (match[2] && match[3]) {
      tokens.push(
        <a
          key={key++}
          href={match[3]}
          target="_blank"
          rel="noreferrer"
          onClick={(e) => e.stopPropagation()}
        >
          {match[2]}
        </a>
      );
    } else if (token.startsWith("*") && token.endsWith("*")) {
      tokens.push(<em key={key++}>{token.slice(1, -1)}</em>);
    }
    lastIndex = regex.lastIndex;
  }

  if (lastIndex < text.length) {
    tokens.push(text.slice(lastIndex));
  }
  return tokens;
}

const ResolvedImage: React.FC<{ src: string; alt: string }> = ({ src, alt }) => {
  const [url, setUrl] = useState<string>("");

  useEffect(() => {
    let mounted = true;
    api.readAssetDataUrl(src).then((resolved) => {
      if (mounted) setUrl(resolved);
    });
    return () => {
      mounted = false;
    };
  }, [src]);

  if (!url) {
    return (
      <div className="my-1.5 rounded-md border border-dashed px-3 py-2 text-xs opacity-60">
        加载图片附件 ({alt || src})...
      </div>
    );
  }
  return <img src={url} alt={alt} className="max-h-60 object-contain" />;
};

export const NoteEditor: React.FC<NoteEditorProps> = ({
  content,
  skin,
  fontSize = 14,
  mode,
  onChange,
  onChangeFontSize,
  onToggleMode,
}) => {
  const textareaRef = useRef<HTMLTextAreaElement | null>(null);
  const isInk = skin === "ink-wash";
  const clampedSize = Math.min(24, Math.max(12, fontSize || 14));

  const insertSnippet = (before: string, after = "", placeholder = "") => {
    const el = textareaRef.current;
    const start = el?.selectionStart ?? content.length;
    const end = el?.selectionEnd ?? content.length;
    const selected = content.slice(start, end) || placeholder;
    const next = content.slice(0, start) + before + selected + after + content.slice(end);
    onChange(next);
    requestAnimationFrame(() => {
      if (!el) return;
      el.focus();
      const cursor = start + before.length + selected.length;
      el.selectionStart = el.selectionEnd = cursor;
    });
  };

  const insertLinePrefix = (prefix: string) => {
    const el = textareaRef.current;
    const start = el?.selectionStart ?? content.length;
    const lineStart = content.lastIndexOf("\n", start - 1) + 1;
    const next = content.slice(0, lineStart) + prefix + content.slice(lineStart);
    onChange(next);
    requestAnimationFrame(() => {
      if (!el) return;
      el.focus();
      el.selectionStart = el.selectionEnd = start + prefix.length;
    });
  };

  const insertTimestamp = () => {
    const stamp = new Date().toLocaleString("zh-CN", {
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
    });
    insertSnippet(`[${stamp}] `);
  };

  const handlePaste = async (e: React.ClipboardEvent<HTMLTextAreaElement>) => {
    const items = e.clipboardData?.items;
    if (!items) return;
    for (const item of Array.from(items)) {
      if (item.type.startsWith("image/")) {
        e.preventDefault();
        const file = item.getAsFile();
        if (!file) return;
        const ext = item.type.split("/")[1] || "png";
        const reader = new FileReader();
        reader.onload = async () => {
          const dataUrl = String(reader.result || "");
          try {
            const relPath = await api.savePastedImage(dataUrl, ext);
            const el = textareaRef.current;
            const start = el?.selectionStart ?? content.length;
            const end = el?.selectionEnd ?? content.length;
            const snippet = `\n![](${relPath})\n`;
            const next = content.slice(0, start) + snippet + content.slice(end);
            onChange(next);
          } catch (err) {
            console.error("Failed to save pasted image:", err);
          }
        };
        reader.readAsDataURL(file);
        return;
      }
    }
  };

  const handleKeyDown = (e: React.KeyboardEvent<HTMLTextAreaElement>) => {
    if (e.key === "Enter" && !e.shiftKey) {
      const el = e.currentTarget;
      const pos = el.selectionStart;
      const lineStart = content.lastIndexOf("\n", pos - 1) + 1;
      const currentLine = content.slice(lineStart, pos);
      const todoPrefix = currentLine.match(/^(\s*[-*]\s\[[ xX]\]\s)/);
      const bulletPrefix = currentLine.match(/^(\s*[-*]\s)/);
      if (todoPrefix) {
        e.preventDefault();
        const insert = `\n${todoPrefix[1].replace(/\[[xX]\]/, "[ ]")}`;
        const next = content.slice(0, pos) + insert + content.slice(el.selectionEnd);
        onChange(next);
        requestAnimationFrame(() => {
          el.selectionStart = el.selectionEnd = pos + insert.length;
        });
      } else if (bulletPrefix && currentLine.trim() !== "-") {
        e.preventDefault();
        const insert = `\n${bulletPrefix[1]}`;
        const next = content.slice(0, pos) + insert + content.slice(el.selectionEnd);
        onChange(next);
        requestAnimationFrame(() => {
          el.selectionStart = el.selectionEnd = pos + insert.length;
        });
      }
    }
  };

  if (mode === "edit") {
    return (
      <div className="relative flex h-full flex-col">
        {/* Quick Markdown Formatting & Font Size Toolbar */}
        <div
          className="bq-no-drag flex shrink-0 items-center justify-between gap-1 border-b px-2 py-1 text-[11px]"
          style={{
            borderColor: "var(--bq-border)",
            background: "var(--bq-surface)",
            color: "var(--bq-text-muted)",
          }}
        >
          <div className="flex items-center gap-0.5">
            <button
              type="button"
              onClick={() => insertLinePrefix("- [ ] ")}
              title="插入待办项"
              className="rounded p-1 hover:bg-black/10 hover:text-[var(--bq-text)] cursor-pointer"
            >
              <CheckSquare size={12} />
            </button>
            <button
              type="button"
              onClick={() => insertLinePrefix("### ")}
              title="标题"
              className="rounded p-1 hover:bg-black/10 hover:text-[var(--bq-text)] cursor-pointer"
            >
              <Heading2 size={12} />
            </button>
            <button
              type="button"
              onClick={() => insertSnippet("**", "**", "重点")}
              title="加粗"
              className="rounded p-1 hover:bg-black/10 hover:text-[var(--bq-text)] cursor-pointer"
            >
              <Bold size={12} />
            </button>
            <button
              type="button"
              onClick={() => insertLinePrefix("> ")}
              title="引用"
              className="rounded p-1 hover:bg-black/10 hover:text-[var(--bq-text)] cursor-pointer"
            >
              <Quote size={12} />
            </button>
            <button
              type="button"
              onClick={() => insertSnippet("`", "`", "code")}
              title="行内代码"
              className="rounded p-1 hover:bg-black/10 hover:text-[var(--bq-text)] cursor-pointer"
            >
              <Code size={12} />
            </button>
            <button
              type="button"
              onClick={() => insertSnippet("\n---\n")}
              title="分割线"
              className="rounded p-1 hover:bg-black/10 hover:text-[var(--bq-text)] cursor-pointer"
            >
              <Minus size={12} />
            </button>
            <button
              type="button"
              onClick={insertTimestamp}
              title="插入当前时间戳"
              className="rounded p-1 hover:bg-black/10 hover:text-[var(--bq-text)] cursor-pointer"
            >
              <Clock size={12} />
            </button>
          </div>

          {onChangeFontSize && (
            <div className="flex items-center gap-0.5 font-mono text-[10px]">
              <button
                type="button"
                onClick={() => onChangeFontSize(Math.max(12, clampedSize - 1))}
                title="缩小字号"
                className="rounded px-1 py-0.5 hover:bg-black/10 cursor-pointer"
              >
                A-
              </button>
              <span className="opacity-70">{clampedSize}</span>
              <button
                type="button"
                onClick={() => onChangeFontSize(Math.min(24, clampedSize + 1))}
                title="放大字号"
                className="rounded px-1 py-0.5 hover:bg-black/10 cursor-pointer"
              >
                A+
              </button>
            </div>
          )}
        </div>

        <textarea
          ref={textareaRef}
          value={content}
          onChange={(e) => onChange(e.target.value)}
          onPaste={handlePaste}
          onKeyDown={handleKeyDown}
          placeholder="写点什么... 支持 Markdown、- [ ] 待办清单，或 Ctrl+V 直接粘贴截图"
          className="h-full w-full flex-1 resize-none bg-transparent px-3.5 py-2.5 leading-[1.7] outline-none placeholder:opacity-45"
          style={{
            color: "var(--bq-text)",
            fontFamily: "var(--bq-font-body)",
            fontSize: `${clampedSize}px`,
          }}
          spellCheck={false}
        />
      </div>
    );
  }

  // Interactive Markdown Preview
  const parsed = parseMarkdownLines(content);
  const renderedBlocks: React.ReactNode[] = [];
  let inCode = false;
  let codeBuffer: string[] = [];

  parsed.forEach((line, idx) => {
    if (line.kind === "code-fence") {
      if (!inCode) {
        inCode = true;
        codeBuffer = [];
      } else {
        inCode = false;
        renderedBlocks.push(
          <pre key={`code-${idx}`}>
            <code>{codeBuffer.join("\n")}</code>
          </pre>
        );
      }
      return;
    }

    if (inCode) {
      codeBuffer.push(line.text);
      return;
    }

    if (line.kind === "empty") {
      renderedBlocks.push(<div key={`empty-${idx}`} className="h-2" />);
      return;
    }

    if (line.kind === "text" && line.text.trim() === "---") {
      renderedBlocks.push(
        <hr
          key={`hr-${idx}`}
          className="my-2.5 border-0 border-t"
          style={{ borderColor: "var(--bq-border)" }}
        />
      );
      return;
    }

    if (line.kind === "todo") {
      const checked = Boolean(line.checked);
      renderedBlocks.push(
        <label
          key={`todo-${idx}`}
          className="group my-1 flex cursor-pointer items-start gap-2 rounded px-1 py-0.5 transition hover:bg-black/5"
          onClick={(e) => e.stopPropagation()}
        >
          <button
            type="button"
            onClick={() => {
              const next = toggleTodoLineClient(content, line.lineNumber, !checked);
              onChange(next);
            }}
            className="mt-1 flex h-4 w-4 shrink-0 items-center justify-center rounded-full border transition cursor-pointer"
            style={{
              borderColor: checked ? "var(--bq-accent)" : "var(--bq-text-muted)",
              backgroundColor: checked
                ? isInk
                  ? "rgba(184, 59, 46, 0.14)"
                  : "var(--bq-accent)"
                : "transparent",
              color: isInk ? "var(--bq-accent)" : "#fff",
              borderRadius: isInk ? "999px" : "4px",
            }}
            aria-label={checked ? "取消完成" : "标记完成"}
          >
            {checked && (
              <svg viewBox="0 0 12 12" className="h-2.5 w-2.5" fill="none">
                <path
                  d="M2.2 6.3 L4.8 8.9 L9.8 3.2"
                  stroke="currentColor"
                  strokeWidth={isInk ? "2.1" : "1.9"}
                  strokeLinecap="round"
                  strokeLinejoin="round"
                />
              </svg>
            )}
          </button>
          <span
            className={checked ? "line-through opacity-50" : ""}
            style={
              checked && isInk
                ? { textDecorationColor: "var(--bq-accent)" }
                : undefined
            }
          >
            {renderInline(line.text)}
          </span>
        </label>
      );
      return;
    }

    if (line.kind === "image" && line.imageSrc) {
      renderedBlocks.push(
        <ResolvedImage
          key={`img-${idx}`}
          src={line.imageSrc}
          alt={line.imageAlt || "image"}
        />
      );
      return;
    }

    if (line.kind === "heading") {
      if (line.level === 1) {
        renderedBlocks.push(<h1 key={`h-${idx}`}>{renderInline(line.text)}</h1>);
      } else if (line.level === 2) {
        renderedBlocks.push(<h2 key={`h-${idx}`}>{renderInline(line.text)}</h2>);
      } else {
        renderedBlocks.push(<h3 key={`h-${idx}`}>{renderInline(line.text)}</h3>);
      }
      return;
    }

    if (line.kind === "quote") {
      renderedBlocks.push(
        <blockquote key={`q-${idx}`}>{renderInline(line.text)}</blockquote>
      );
      return;
    }

    if (line.kind === "bullet") {
      renderedBlocks.push(
        <div key={`b-${idx}`} className="my-0.5 flex items-start gap-2 pl-1">
          <span
            className="mt-2 h-1.5 w-1.5 shrink-0 rounded-full opacity-60"
            style={{ background: "var(--bq-accent)" }}
          />
          <span>{renderInline(line.text)}</span>
        </div>
      );
      return;
    }

    renderedBlocks.push(
      <p key={`p-${idx}`} className="my-0.5">
        {renderInline(line.text)}
      </p>
    );
  });

  if (inCode && codeBuffer.length > 0) {
    renderedBlocks.push(
      <pre key="code-tail">
        <code>{codeBuffer.join("\n")}</code>
      </pre>
    );
  }

  return (
    <div
      className="bq-markdown h-full w-full overflow-y-auto px-3.5 py-2.5"
      style={{ fontSize: `${clampedSize}px` }}
      onDoubleClick={onToggleMode}
      title="双击切回编辑模式"
    >
      {content.trim() ? (
        renderedBlocks
      ) : (
        <div className="cursor-text opacity-45" onClick={onToggleMode}>
          点击或双击开始记录...
        </div>
      )}
    </div>
  );
};
