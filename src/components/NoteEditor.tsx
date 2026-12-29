import {officePaste,readCells} from "../lib/office";
import React, { useEffect, useMemo, useRef, useState } from "react";
import {
  Bold,
  Calculator,
  CheckSquare,
  Clock,
  Code,
  Heading2,
  Link2,
  Minus,
  Quote,
  Redo2,
  Undo2,
} from "lucide-react";
import { ResolvedImage } from "./NoteImage";
import { splitNote, joinNote, insertImage } from "../lib/noteImages";
import { api } from "../lib/api";
import { extractLineCalculation } from "../lib/calc";
import { parseMarkdownLines, toggleTodoLineClient } from "../lib/markdown";
import {
  CaretSnapshot,
  classifyTextEdit,
  EditChangeKind,
} from "../lib/undoHistory";
import { SkinId } from "../types";

interface NoteEditorProps {
  content: string;
  skin: SkinId;
  fontSize?: number;
  mode: "edit" | "preview";
  allNoteTitles?: string[];
  caretRestore?: { caret: CaretSnapshot; seq: number } | null;
  canUndo?: boolean;
  canRedo?: boolean;
  onUndo?: () => void;
  onRedo?: () => void;
  onChange: (nextContent: string) => void;
  onRecordChange?: (
    prevContent: string,
    nextContent: string,
    kind: EditChangeKind,
    caretBefore: CaretSnapshot,
    caretAfter: CaretSnapshot
  ) => void;
  onChangeFontSize?: (nextSize: number) => void;
  onOpenWikiLink?: (title: string) => void;
  onToggleMode: () => void;
  onImageTask?: (task: Promise<void>) => void;
}

/**
 * Renders inline Markdown formatting (bold, italic, inline code, links, [[wikilinks]]) safely.
 */
function renderInline(
  text: string,
  onOpenWikiLink?: (title: string) => void
): React.ReactNode[] {
  const tokens: React.ReactNode[] = [];
  const regex =
    /(\[\[([^\]]+)\]\]|\*\*[^*]+\*\*|`[^`]+`|\[([^\]]+)\]\((https?:\/\/[^)]+)\)|\*[^*]+\*)/g;
  let lastIndex = 0;
  let match: RegExpExecArray | null;
  let key = 0;

  while ((match = regex.exec(text)) !== null) {
    if (match.index > lastIndex) {
      tokens.push(text.slice(lastIndex, match.index));
    }
    const token = match[0];
    if (match[2]) {
      const targetTitle = match[2].trim();
      tokens.push(
        <button
          key={key++}
          type="button"
          onClick={(e) => {
            e.stopPropagation();
            onOpenWikiLink?.(targetTitle);
          }}
          title={`点击跳转到便签「${targetTitle}」（不存在则自动新建）`}
          className="mx-0.5 inline-flex items-center gap-0.5 rounded px-1.5 py-0.5 text-[0.9em] font-medium transition hover:opacity-85 cursor-pointer"
          style={{
            background: "var(--bq-accent-soft)",
            color: "var(--bq-accent)",
          }}
        >
          <Link2 size={11} className="inline shrink-0" />
          {targetTitle}
        </button>
      );
    } else if (token.startsWith("**") && token.endsWith("**")) {
      tokens.push(<strong key={key++}>{token.slice(2, -2)}</strong>);
    } else if (token.startsWith("`") && token.endsWith("`")) {
      tokens.push(<code key={key++}>{token.slice(1, -1)}</code>);
    } else if (match[3] && match[4]) {
      tokens.push(
        <a
          key={key++}
          href={match[4]}
          target="_blank"
          rel="noreferrer"
          onClick={(e) => e.stopPropagation()}
        >
          {match[3]}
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

const CalcPill: React.FC<{ lineText: string }> = ({ lineText }) => {
  const [copied, setCopied] = useState(false);
  const calc = useMemo(() => extractLineCalculation(lineText), [lineText]);
  if (!calc) return null;
  return (
    <button
      type="button"
      onClick={(e) => {
        e.stopPropagation();
        void api
          .copyTextToClipboard(calc.result)
          .then(() => {
            setCopied(true);
            window.setTimeout(() => setCopied(false), 1100);
          })
          .catch(() => {});
      }}
      title="点击复制计算结果"
      className="ml-2 inline-flex items-center gap-1 rounded-md border px-1.5 py-0.5 font-mono text-[0.82em] font-semibold transition hover:opacity-90 cursor-pointer"
      style={{
        borderColor: "var(--bq-accent)",
        background: "var(--bq-accent-soft)",
        color: "var(--bq-accent)",
      }}
    >
      <Calculator size={10} />
      {copied ? "已复制" : `= ${calc.result}`}
    </button>
  );
};

export const NoteEditor: React.FC<NoteEditorProps> = ({
  content: whole,
  skin,
  fontSize = 16,
  mode,
  allNoteTitles = [],
  caretRestore = null,
  canUndo = false,
  canRedo = false,
  onUndo,
  onRedo,
  onChange: publish,
  onRecordChange,
  onImageTask,
  onChangeFontSize,
  onOpenWikiLink,
  onToggleMode,
}) => {
  const textareaRef = useRef<HTMLTextAreaElement | null>(null);
  const [active, setActive] = useState(0);
  const [pending, setPending] = useState<{ index: number; url: string } | null>(null);
  const [pasteError, setPasteError] = useState("");
  const caretAfterImage = useRef<{ index: number; cursor: number } | null>(null);
  const fields = useRef<(HTMLTextAreaElement | null)[]>([]);
  const lastCaretRef = useRef<CaretSnapshot>({
    mode: "edit",
    target: "body",
    blockIndex: 0,
    selectionStart: 0,
    selectionEnd: 0,
  });
  const composingRef = useRef(false);
  const compositionStartRef = useRef<{
    whole: string;
    blockIndex: number;
    caret: CaretSnapshot;
  } | null>(null);
  const lastAppliedRestoreSeqRef = useRef<number>(-1);

  const blocks = useMemo(() => splitNote(whole), [whole]);
  const index = Math.min(active, blocks.length - 1);

  // Restore the caret after image paste/remove during the commit phase.
  React.useLayoutEffect(() => {
    const caret = caretAfterImage.current;
    if (!caret) return;
    caretAfterImage.current = null;
    const target = fields.current[caret.index];
    if (!target) return;
    target.focus({ preventScroll: true });
    const clamped = Math.min(Math.max(0, caret.cursor), target.value.length);
    target.setSelectionRange(clamped, clamped);
    lastCaretRef.current = {
      mode: "edit",
      target: "body",
      blockIndex: caret.index,
      selectionStart: clamped,
      selectionEnd: clamped,
    };
    target.scrollIntoView({ block: "nearest" });
  }, [whole]);

  // Restore exact block focus & cursor selection after Ctrl+Z / Ctrl+Y undo/redo.
  React.useLayoutEffect(() => {
    if (!caretRestore || caretRestore.caret.target !== "body" || mode !== "edit") return;
    if (lastAppliedRestoreSeqRef.current === caretRestore.seq) return;
    const targetIdx = Math.min(Math.max(0, caretRestore.caret.blockIndex), blocks.length - 1);
    const target = fields.current[targetIdx];
    if (!target) return;
    lastAppliedRestoreSeqRef.current = caretRestore.seq;
    setActive(targetIdx);
    textareaRef.current = target;
    target.focus({ preventScroll: true });
    const len = target.value.length;
    const start = Math.min(Math.max(0, caretRestore.caret.selectionStart), len);
    const end = Math.min(Math.max(start, caretRestore.caret.selectionEnd), len);
    target.setSelectionRange(start, end);
    lastCaretRef.current = {
      mode: "edit",
      target: "body",
      blockIndex: targetIdx,
      selectionStart: start,
      selectionEnd: end,
    };
    target.scrollIntoView({ block: "nearest" });
  }, [caretRestore, mode, blocks.length, whole]);

  const latest = useRef({ whole, publish, onRecordChange });
  latest.current = { whole, publish, onRecordChange };
  const content = mode === "edit" ? blocks[index].text : whole;

  const syncCaretFromElement = (i: number, el: HTMLTextAreaElement) => {
    lastCaretRef.current = {
      mode: "edit",
      target: "body",
      blockIndex: i,
      selectionStart: el.selectionStart ?? 0,
      selectionEnd: el.selectionEnd ?? 0,
    };
  };

  const commitBodyChange = (
    nextWhole: string,
    kind: EditChangeKind,
    caretBefore: CaretSnapshot,
    caretAfter: CaretSnapshot
  ) => {
    const prevWhole = latest.current.whole;
    latest.current.whole = nextWhole;
    lastCaretRef.current = caretAfter;
    if (latest.current.onRecordChange) {
      latest.current.onRecordChange(prevWhole, nextWhole, kind, caretBefore, caretAfter);
    } else {
      latest.current.publish(nextWhole);
    }
  };

  const editBlock = (
    i: number,
    value: string,
    kind?: EditChangeKind,
    caretBefore?: CaretSnapshot,
    caretAfter?: CaretSnapshot
  ) => {
    const list = splitNote(latest.current.whole);
    if (!list[i]) return;
    const prevBlockText = list[i].text;
    list[i].text = value;
    const nextWhole = joinNote(list);
    if (composingRef.current && !kind) {
      latest.current.whole = nextWhole;
      latest.current.publish(nextWhole);
      return;
    }
    const effKind = kind ?? classifyTextEdit(prevBlockText, value);
    const effBefore: CaretSnapshot =
      caretBefore ??
      (lastCaretRef.current.blockIndex === i
        ? { ...lastCaretRef.current, mode: "edit", target: "body" }
        : {
            mode: "edit",
            target: "body",
            blockIndex: i,
            selectionStart: prevBlockText.length,
            selectionEnd: prevBlockText.length,
          });
    const effAfter: CaretSnapshot = caretAfter ?? {
      mode: "edit",
      target: "body",
      blockIndex: i,
      selectionStart: value.length,
      selectionEnd: value.length,
    };
    commitBodyChange(nextWhole, effKind, effBefore, effAfter);
  };

  const [wikiSuggest, setWikiSuggest] = useState<{
    query: string;
    startIdx: number;
  } | null>(null);
  const isWarmAccent = skin === "tibet-snow";
  const clampedSize = Math.min(28, Math.max(12, fontSize || 16));

  useEffect(() => {
    if (mode !== "edit" || CSS.supports("field-sizing", "content")) return;
    const resize = () =>
      fields.current.forEach((el) => {
        if (el) {
          el.style.height = "auto";
          el.style.height = el.scrollHeight + "px";
        }
      });
    resize();
    window.addEventListener("resize", resize);
    return () => window.removeEventListener("resize", resize);
  }, [whole, mode, clampedSize]);

  const filteredWikiTitles = useMemo(() => {
    if (!wikiSuggest) return [];
    const q = wikiSuggest.query.trim().toLowerCase();
    return allNoteTitles
      .filter((t) => t && (!q || t.toLowerCase().includes(q)))
      .slice(0, 6);
  }, [wikiSuggest, allNoteTitles]);

  const insertSnippet = (
    before: string,
    after = "",
    placeholder = "",
    kind: EditChangeKind = "format"
  ) => {
    const el = textareaRef.current;
    const start = el?.selectionStart ?? content.length;
    const end = el?.selectionEnd ?? content.length;
    const selected = content.slice(start, end) || placeholder;
    const next = content.slice(0, start) + before + selected + after + content.slice(end);
    const cursor = start + before.length + selected.length;
    editBlock(
      index,
      next,
      kind,
      { mode: "edit", target: "body", blockIndex: index, selectionStart: start, selectionEnd: end },
      { mode: "edit", target: "body", blockIndex: index, selectionStart: cursor, selectionEnd: cursor }
    );
    requestAnimationFrame(() => {
      if (!el) return;
      el.focus();
      el.selectionStart = el.selectionEnd = cursor;
    });
  };

  const insertLinePrefix = (prefix: string, kind: EditChangeKind = "format") => {
    const el = textareaRef.current;
    const start = el?.selectionStart ?? content.length;
    const end = el?.selectionEnd ?? start;
    const lineStart = content.lastIndexOf("\n", start - 1) + 1;
    const next = content.slice(0, lineStart) + prefix + content.slice(lineStart);
    const cursor = start + prefix.length;
    editBlock(
      index,
      next,
      kind,
      { mode: "edit", target: "body", blockIndex: index, selectionStart: start, selectionEnd: end },
      { mode: "edit", target: "body", blockIndex: index, selectionStart: cursor, selectionEnd: cursor }
    );
    requestAnimationFrame(() => {
      if (!el) return;
      el.focus();
      el.selectionStart = el.selectionEnd = cursor;
    });
  };

  const insertTimestamp = () => {
    const stamp = new Date().toLocaleString("zh-CN", {
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
    });
    insertSnippet(`[${stamp}] `, "", "", "format");
  };

  const evaluateCurrentLine = () => {
    const el = textareaRef.current;
    const pos = el?.selectionStart ?? content.length;
    const end = el?.selectionEnd ?? pos;
    const lineStart = content.lastIndexOf("\n", pos - 1) + 1;
    const lineEndIdx = content.indexOf("\n", pos);
    const lineEnd = lineEndIdx === -1 ? content.length : lineEndIdx;
    const line = content.slice(lineStart, lineEnd);
    const calc = extractLineCalculation(line);
    if (!calc) {
      // Insert a calculator prompt if current line isn't an expression yet
      insertSnippet("= ", "", "128 * 3", "format");
      return;
    }
    const stripped = line.replace(/\s*=\s*[-0-9.]+\s*$/, "");
    const evaluatedLine = `${stripped} = ${calc.result}`;
    const next = content.slice(0, lineStart) + evaluatedLine + content.slice(lineEnd);
    const cursor = lineStart + evaluatedLine.length;
    editBlock(
      index,
      next,
      "format",
      { mode: "edit", target: "body", blockIndex: index, selectionStart: pos, selectionEnd: end },
      { mode: "edit", target: "body", blockIndex: index, selectionStart: cursor, selectionEnd: cursor }
    );
    requestAnimationFrame(() => {
      if (!el) return;
      el.focus();
      el.selectionStart = el.selectionEnd = cursor;
    });
  };

  const handleTextChange = (nextVal: string, cursorPos: number, i: number) => {
    const prevBlock = splitNote(latest.current.whole)[i]?.text ?? "";
    const caretBefore: CaretSnapshot =
      lastCaretRef.current.blockIndex === i
        ? { ...lastCaretRef.current, mode: "edit", target: "body" }
        : {
            mode: "edit",
            target: "body",
            blockIndex: i,
            selectionStart: Math.min(prevBlock.length, cursorPos),
            selectionEnd: Math.min(prevBlock.length, cursorPos),
          };
    const caretAfter: CaretSnapshot = {
      mode: "edit",
      target: "body",
      blockIndex: i,
      selectionStart: cursorPos,
      selectionEnd: cursorPos,
    };
    editBlock(i, nextVal, undefined, caretBefore, caretAfter);
    // Detect `[[` wikilink autocomplete trigger
    const before = nextVal.slice(0, cursorPos);
    const openIdx = before.lastIndexOf("[[");
    if (openIdx >= 0) {
      const afterOpen = before.slice(openIdx + 2);
      if (!afterOpen.includes("]]") && !afterOpen.includes("\n")) {
        setWikiSuggest({ query: afterOpen, startIdx: openIdx });
        return;
      }
    }
    setWikiSuggest(null);
  };

  const applyWikiSuggestion = (title: string) => {
    if (!wikiSuggest) return;
    const el = textareaRef.current;
    const end = el?.selectionStart ?? content.length;
    const inserted = `[[${title}]]`;
    const next = content.slice(0, wikiSuggest.startIdx) + inserted + content.slice(end);
    const pos = wikiSuggest.startIdx + inserted.length;
    editBlock(
      index,
      next,
      "format",
      { mode: "edit", target: "body", blockIndex: index, selectionStart: end, selectionEnd: end },
      { mode: "edit", target: "body", blockIndex: index, selectionStart: pos, selectionEnd: pos }
    );
    setWikiSuggest(null);
    requestAnimationFrame(() => {
      if (!el) return;
      el.focus();
      el.selectionStart = el.selectionEnd = pos;
    });
  };

  const plainUntil=useRef(0);
  const handlePaste = (e: React.ClipboardEvent<HTMLTextAreaElement>, i: number) => {
    const plain=e.clipboardData.getData("text/plain");
    const html=e.clipboardData.getData("text/html");
    const literal=performance.now()<plainUntil.current;
    plainUntil.current=0;
    const smart=literal?plain:officePaste(html,plain);
    if(smart){
      e.preventDefault();
      const el=e.currentTarget, start=el.selectionStart, end=el.selectionEnd, cursor=start+smart.length;
      editBlock(i,el.value.slice(0,start)+smart+el.value.slice(end),"text-insert",
        {mode:"edit",target:"body",blockIndex:i,selectionStart:start,selectionEnd:end},
        {mode:"edit",target:"body",blockIndex:i,selectionStart:cursor,selectionEnd:cursor});
      requestAnimationFrame(()=>{if(el.isConnected&&document.activeElement===el)el.setSelectionRange(cursor,cursor)});
      return;
    }
    if(literal)return;
    const file = Array.from(e.clipboardData.items)
      .find((item) => item.type.startsWith("image/"))
      ?.getAsFile();
    if (!file) return;
    e.preventDefault();
    if (pending) {
      setPasteError("上一张图片正在保存，请稍后再粘贴。");
      return;
    }
    const el = e.currentTarget;
    const start = el.selectionStart,
      end = el.selectionEnd,
      before = el.value;
    const url = URL.createObjectURL(file);
    setPasteError("");
    setPending({ index: i, url });
    requestAnimationFrame(() => el.nextElementSibling?.scrollIntoView({ block: "nearest" }));
    const task = (async () => {
      try {
        const data = await new Promise<string>((resolve, reject) => {
          const reader = new FileReader();
          reader.onload = () => resolve(String(reader.result));
          reader.onerror = reader.onabort = () => reject(reader.error);
          reader.readAsDataURL(file);
        });
        const path = await api.savePastedImage(data, file.type.split("/")[1] || "png");
        const current = splitNote(latest.current.whole)[i]?.text;
        if (current === undefined) throw Error("编辑位置已改变");
        // Never overwrite text entered while a slow disk was writing the attachment.
        const pos = current.startsWith(before.slice(0, start))
          ? start
          : Math.min(el.selectionStart, current.length);
        const cut = current === before ? end : pos;
        const cursor = Math.max(0, el.selectionStart - cut);
        if (document.activeElement === el) caretAfterImage.current = { index: i + 1, cursor };
        editBlock(
          i,
          insertImage(current, pos, cut, path),
          "image",
          { mode: "edit", target: "body", blockIndex: i, selectionStart: pos, selectionEnd: cut },
          { mode: "edit", target: "body", blockIndex: i + 1, selectionStart: cursor, selectionEnd: cursor }
        );
      } catch {
        setPasteError("图片未能保存，请检查便携目录的写入权限并重新粘贴。");
      } finally {
        URL.revokeObjectURL(url);
        setPending(null);
      }
    })();
    onImageTask?.(task);
  };

  const handleKeyDown = (e: React.KeyboardEvent<HTMLTextAreaElement>, i: number) => {
    plainUntil.current=e.ctrlKey&&e.shiftKey&&e.key.toLowerCase()==="v"?performance.now()+800:0;
    syncCaretFromElement(i, e.currentTarget);
    if (wikiSuggest && e.key === "Escape") {
      e.preventDefault();
      setWikiSuggest(null);
      return;
    }
    if (wikiSuggest && e.key === "Enter" && filteredWikiTitles.length > 0) {
      e.preventDefault();
      applyWikiSuggestion(filteredWikiTitles[0]);
      return;
    }
    if (e.key === "Enter" && !e.shiftKey) {
      const el = e.currentTarget;
      const pos = el.selectionStart;
      const end = el.selectionEnd;
      const lineStart = content.lastIndexOf("\n", pos - 1) + 1;
      const currentLine = content.slice(lineStart, pos);
      const todoPrefix = currentLine.match(/^(\s*[-*]\s\[[ xX]\]\s)/);
      const bulletPrefix = currentLine.match(/^(\s*[-*]\s)/);
      if (todoPrefix) {
        e.preventDefault();
        const insert = `\n${todoPrefix[1].replace(/\[[xX]\]/, "[ ]")}`;
        const next = content.slice(0, pos) + insert + content.slice(end);
        const cursor = pos + insert.length;
        editBlock(
          i,
          next,
          "text-insert",
          { mode: "edit", target: "body", blockIndex: i, selectionStart: pos, selectionEnd: end },
          { mode: "edit", target: "body", blockIndex: i, selectionStart: cursor, selectionEnd: cursor }
        );
        requestAnimationFrame(() => {
          el.selectionStart = el.selectionEnd = cursor;
        });
      } else if (bulletPrefix && currentLine.trim() !== "-") {
        e.preventDefault();
        const insert = `\n${bulletPrefix[1]}`;
        const next = content.slice(0, pos) + insert + content.slice(end);
        const cursor = pos + insert.length;
        editBlock(
          i,
          next,
          "text-insert",
          { mode: "edit", target: "body", blockIndex: i, selectionStart: pos, selectionEnd: end },
          { mode: "edit", target: "body", blockIndex: i, selectionStart: cursor, selectionEnd: cursor }
        );
        requestAnimationFrame(() => {
          el.selectionStart = el.selectionEnd = cursor;
        });
      }
    }
  };

  if (mode === "edit") {
    return (
      <div className="relative flex h-full flex-col">
        {/* Quick Markdown Formatting, Undo/Redo, Calculator & Font Size Toolbar */}
        <div
          className="bq-no-drag flex shrink-0 flex-wrap items-center justify-between gap-1 border-b px-3 py-1.5 text-xs"
          style={{
            borderColor: "var(--bq-border)",
            background: "var(--bq-surface)",
            color: "var(--bq-text-muted)",
          }}
        >
          <div className="flex flex-wrap items-center gap-0.5">
            {onUndo && (
              <button
                type="button"
                disabled={!canUndo}
                onClick={onUndo}
                title="撤销 (Ctrl+Z)"
                aria-label="撤销"
                className="rounded p-1.5 transition hover:bg-black/10 hover:text-[var(--bq-text)] disabled:opacity-35 disabled:hover:bg-transparent cursor-pointer disabled:cursor-default"
              >
                <Undo2 size={14} />
              </button>
            )}
            {onRedo && (
              <button
                type="button"
                disabled={!canRedo}
                onClick={onRedo}
                title="重做 (Ctrl+Y / Ctrl+Shift+Z)"
                aria-label="重做"
                className="rounded p-1.5 transition hover:bg-black/10 hover:text-[var(--bq-text)] disabled:opacity-35 disabled:hover:bg-transparent cursor-pointer disabled:cursor-default"
              >
                <Redo2 size={14} />
              </button>
            )}
            {(onUndo || onRedo) && (
              <span
                className="mx-0.5 h-3.5 w-px opacity-30"
                style={{ background: "var(--bq-border)" }}
              />
            )}
            <button
              type="button"
              onClick={() => insertLinePrefix("- [ ] ", "todo")}
              title="插入待办项"
              className="rounded p-1.5 hover:bg-black/10 hover:text-[var(--bq-text)] cursor-pointer"
            >
              <CheckSquare size={15} />
            </button>
            <button
              type="button"
              onClick={() => insertLinePrefix("### ", "format")}
              title="标题"
              className="rounded p-1.5 hover:bg-black/10 hover:text-[var(--bq-text)] cursor-pointer"
            >
              <Heading2 size={15} />
            </button>
            <button
              type="button"
              onClick={() => insertSnippet("**", "**", "重点", "format")}
              title="加粗"
              className="rounded p-1.5 hover:bg-black/10 hover:text-[var(--bq-text)] cursor-pointer"
            >
              <Bold size={15} />
            </button>
            <button
              type="button"
              onClick={() => insertLinePrefix("> ", "format")}
              title="引用"
              className="rounded p-1.5 hover:bg-black/10 hover:text-[var(--bq-text)] cursor-pointer"
            >
              <Quote size={15} />
            </button>
            <button
              type="button"
              onClick={() => insertSnippet("`", "`", "code", "format")}
              title="行内代码"
              className="rounded p-1.5 hover:bg-black/10 hover:text-[var(--bq-text)] cursor-pointer"
            >
              <Code size={15} />
            </button>
            <button
              type="button"
              onClick={() => insertSnippet("[[", "]]", "", "format")}
              title="插入便签双链 [[标题]]"
              className="rounded p-1.5 hover:bg-black/10 hover:text-[var(--bq-text)] cursor-pointer"
            >
              <Link2 size={15} />
            </button>
            <button
              type="button"
              onClick={evaluateCurrentLine}
              title="行内计算当前行算式（例如 = 128*3+45）"
              className="rounded p-1.5 hover:bg-black/10 hover:text-[var(--bq-text)] cursor-pointer"
            >
              <Calculator size={15} />
            </button>
            <button
              type="button"
              onClick={() => insertSnippet("\n---\n", "", "", "format")}
              title="分割线"
              className="rounded p-1.5 hover:bg-black/10 hover:text-[var(--bq-text)] cursor-pointer"
            >
              <Minus size={15} />
            </button>
            <button
              type="button"
              onClick={insertTimestamp}
              title="插入当前时间戳"
              className="rounded p-1.5 hover:bg-black/10 hover:text-[var(--bq-text)] cursor-pointer"
            >
              <Clock size={15} />
            </button>
          </div>

          {onChangeFontSize && (
            <div className="flex items-center gap-1 font-mono text-xs">
              <button
                type="button"
                onClick={() => onChangeFontSize(Math.max(12, clampedSize - 1))}
                title="缩小字号 (Ctrl+-)"
                className="rounded px-1.5 py-0.5 hover:bg-black/10 cursor-pointer"
              >
                A-
              </button>
              <span className="min-w-[20px] text-center opacity-80">{clampedSize}</span>
              <button
                type="button"
                onClick={() => onChangeFontSize(Math.min(28, clampedSize + 1))}
                title="放大字号 (Ctrl++)"
                className="rounded px-1.5 py-0.5 hover:bg-black/10 cursor-pointer"
              >
                A+
              </button>
            </div>
          )}
        </div>

        {pasteError && (
          <p role="alert" className="px-4 py-1 text-xs text-amber-600">
            {pasteError}
          </p>
        )}
        <div
          className="min-h-0 flex-1 overflow-y-auto px-4 py-3.5"
          onClick={(e) => {
            if (e.target === e.currentTarget) fields.current[blocks.length - 1]?.focus();
          }}
        >
          {blocks.map((part, i) => (
            <React.Fragment key={i}>
              <textarea
                ref={(el) => {
                  fields.current[i] = el;
                  if (i === index) textareaRef.current = el;
                }}
                rows={1}
                aria-label={"便签正文 " + (i + 1)}
                value={part.text}
                onFocus={(e) => {
                  textareaRef.current = e.currentTarget;
                  setActive(i);
                  syncCaretFromElement(i, e.currentTarget);
                  if (i !== index) setWikiSuggest(null);
                }}
                onSelect={(e) => syncCaretFromElement(i, e.currentTarget)}
                onMouseUp={(e) => syncCaretFromElement(i, e.currentTarget)}
                onKeyUp={(e) => syncCaretFromElement(i, e.currentTarget)}
                onCompositionStart={(e) => {
                  composingRef.current = true;
                  const el = e.currentTarget;
                  compositionStartRef.current = {
                    whole: latest.current.whole,
                    blockIndex: i,
                    caret: {
                      mode: "edit",
                      target: "body",
                      blockIndex: i,
                      selectionStart: el.selectionStart ?? 0,
                      selectionEnd: el.selectionEnd ?? 0,
                    },
                  };
                }}
                onCompositionEnd={(e) => {
                  composingRef.current = false;
                  const el = e.currentTarget;
                  const started = compositionStartRef.current;
                  compositionStartRef.current = null;
                  if (!started) return;
                  const list = splitNote(latest.current.whole);
                  if (list[i]) list[i].text = el.value;
                  const nextWhole = joinNote(list);
                  const caretAfter: CaretSnapshot = {
                    mode: "edit",
                    target: "body",
                    blockIndex: i,
                    selectionStart: el.selectionStart ?? el.value.length,
                    selectionEnd: el.selectionEnd ?? el.value.length,
                  };
                  if (nextWhole !== started.whole) {
                    // Temporarily roll latest.whole back so onRecordChange records started.whole -> nextWhole cleanly.
                    latest.current.whole = started.whole;
                    commitBodyChange(
                      nextWhole,
                      classifyTextEdit(started.whole, nextWhole),
                      started.caret,
                      caretAfter
                    );
                  }
                }}
                onChange={(e) => handleTextChange(e.target.value, e.target.selectionStart, i)}
                onPaste={(e) => handlePaste(e, i)}
                onKeyDown={(e) => handleKeyDown(e, i)}
                placeholder={
                  blocks.length === 1 ? "可粘贴图片、Excel 表格，Ctrl+Shift+V 粘贴纯文本" : ""
                }
                className="bq-text-block block w-full resize-none bg-transparent leading-[1.82] tracking-[0.015em] outline-none placeholder:opacity-45"
                style={{
                  color: "var(--bq-text)",
                  fontFamily: "var(--bq-font-body)",
                  fontSize: clampedSize,
                  minHeight: blocks.length === 1 && !pending ? "100%" : "1.82em",
                }}
                spellCheck={false}
              />
              {pending?.index === i && (
                <img src={pending.url} alt="正在保存图片" className="max-h-48 max-w-full rounded" />
              )}
              {part.image && (
                <div className="group relative">
                  <ResolvedImage key={part.image.src} src={part.image.src} alt={part.image.alt} />
                  <button
                    type="button"
                    title="移除这张图片"
                    aria-label="移除这张图片"
                    disabled={!!pending}
                    className="absolute right-1 top-1 rounded bg-black/65 px-2 py-1 text-xs text-white opacity-0 hover:bg-black/80 group-hover:opacity-100 focus:opacity-100 cursor-pointer"
                    onClick={() => {
                      const next = splitNote(latest.current.whole);
                      const anchorPos = next[i]?.text.length ?? 0;
                      const caretBefore: CaretSnapshot = {
                        mode: "edit",
                        target: "body",
                        blockIndex: i,
                        selectionStart: anchorPos,
                        selectionEnd: anchorPos,
                      };
                      next[i].image = undefined;
                      const nextWhole = joinNote(next);
                      const caretAfter: CaretSnapshot = {
                        mode: "edit",
                        target: "body",
                        blockIndex: i,
                        selectionStart: anchorPos,
                        selectionEnd: anchorPos,
                      };
                      caretAfterImage.current = { index: i, cursor: anchorPos };
                      setActive(i);
                      commitBodyChange(nextWhole, "image", caretBefore, caretAfter);
                    }}
                  >
                    移除
                  </button>
                </div>
              )}
            </React.Fragment>
          ))}
        </div>

        {/* Inline [[Wikilink]] Autocomplete Popover */}
        {wikiSuggest && filteredWikiTitles.length > 0 && (
          <div
            className="bq-no-drag absolute right-3 bottom-3 left-3 z-30 rounded-lg border p-2 text-sm shadow-xl"
            style={{
              background: "var(--bq-bg)",
              borderColor: "var(--bq-accent)",
            }}
          >
            <div className="mb-1 flex items-center gap-1 px-1.5 text-xs opacity-65">
              <Link2 size={12} />
              插入双链便签（回车选中 / Esc 关闭）
            </div>
            <div className="max-h-36 space-y-0.5 overflow-y-auto">
              {filteredWikiTitles.map((t) => (
                <button
                  key={t}
                  type="button"
                  onMouseDown={(e) => {
                    e.preventDefault();
                    applyWikiSuggestion(t);
                  }}
                  className="block w-full truncate rounded px-2.5 py-1.5 text-left transition hover:bg-black/10 cursor-pointer"
                >
                  {t}
                </button>
              ))}
            </div>
          </div>
        )}
      </div>
    );
  }

  // Interactive Markdown Preview (clickable checkboxes + wikilinks + inline calc pills + images)
  const parsed = parseMarkdownLines(content);
  const renderedBlocks: React.ReactNode[] = [];
  let inCode = false;
  let codeBuffer: string[] = [];

  const sourceLines=content.split(/\r?\n/);
  const tableLine=(v:string)=>/^\| .* \|$/.test(v??"");
  let skipUntil=0;
  parsed.forEach((line, idx) => {
    if(idx<skipUntil)return;
    if(!inCode&&tableLine(sourceLines[idx])&&/^\|(?: --- \|)+$/.test(sourceLines[idx+1]??"")){
      let end=idx+2;
      while(tableLine(sourceLines[end]))end++;
      const rows=[sourceLines[idx],...sourceLines.slice(idx+2,end)].map(readCells);
      renderedBlocks.push(<div key={"grid"+idx} className="bq-grid-scroll">
       <table><tbody>{rows.map((r,y)=><tr key={y}>{r.map((v,x)=><td key={x}>{v}</td>)}</tr>)}</tbody></table></div>);
      skipUntil=end;
      return;
    }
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
      renderedBlocks.push(<div key={`empty-${idx}`} className="h-3" />);
      return;
    }

    if (line.kind === "text" && line.text.trim() === "---") {
      renderedBlocks.push(
        <hr
          key={`hr-${idx}`}
          className="my-3.5 border-0 border-t"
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
          className="group my-1.5 flex cursor-pointer items-start gap-2.5 rounded-md px-1.5 py-1 transition hover:bg-black/5"
          onClick={(e) => e.stopPropagation()}
        >
          <button
            type="button"
            onClick={() => {
              const next = toggleTodoLineClient(content, line.lineNumber, !checked);
              const previewCaret: CaretSnapshot = {
                mode: "preview",
                target: "body",
                blockIndex: 0,
                selectionStart: 0,
                selectionEnd: 0,
              };
              commitBodyChange(next, "todo", previewCaret, previewCaret);
            }}
            className="mt-1 flex h-[18px] w-[18px] shrink-0 items-center justify-center border transition cursor-pointer"
            style={{
              borderColor: checked ? "var(--bq-accent)" : "var(--bq-text-muted)",
              backgroundColor: checked ? "var(--bq-accent)" : "transparent",
              color: "#fff",
              borderRadius: isWarmAccent ? "999px" : "5px",
            }}
            aria-label={checked ? "取消完成" : "标记完成"}
          >
            {checked && (
              <svg viewBox="0 0 12 12" className="h-3 w-3" fill="none">
                <path
                  d="M2.2 6.3 L4.8 8.9 L9.8 3.2"
                  stroke="currentColor"
                  strokeWidth="2"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                />
              </svg>
            )}
          </button>
          <span className={checked ? "line-through opacity-50" : ""}>
            {renderInline(line.text, onOpenWikiLink)}
            <CalcPill lineText={line.text} />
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
        renderedBlocks.push(<h1 key={`h-${idx}`}>{renderInline(line.text, onOpenWikiLink)}</h1>);
      } else if (line.level === 2) {
        renderedBlocks.push(<h2 key={`h-${idx}`}>{renderInline(line.text, onOpenWikiLink)}</h2>);
      } else {
        renderedBlocks.push(<h3 key={`h-${idx}`}>{renderInline(line.text, onOpenWikiLink)}</h3>);
      }
      return;
    }

    if (line.kind === "quote") {
      renderedBlocks.push(
        <blockquote key={`q-${idx}`}>{renderInline(line.text, onOpenWikiLink)}</blockquote>
      );
      return;
    }

    if (line.kind === "bullet") {
      renderedBlocks.push(
        <div key={`b-${idx}`} className="my-1 flex items-start gap-2.5 pl-1">
          <span
            className="mt-2.5 h-2 w-2 shrink-0 rounded-full opacity-65"
            style={{ background: "var(--bq-accent)" }}
          />
          <span>
            {renderInline(line.text, onOpenWikiLink)}
            <CalcPill lineText={line.text} />
          </span>
        </div>
      );
      return;
    }

    renderedBlocks.push(
      <p key={`p-${idx}`} className="my-1.5">
        {renderInline(line.text, onOpenWikiLink)}
        <CalcPill lineText={line.text} />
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
      className="bq-markdown bq-selectable h-full w-full overflow-y-auto px-4 py-3.5"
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
