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
} from "lucide-react";
import { ResolvedImage } from "./NoteImage";
import { splitNote, joinNote, insertImage } from "../lib/noteImages";
import { api } from "../lib/api";
import { extractLineCalculation } from "../lib/calc";
import { parseMarkdownLines, toggleTodoLineClient } from "../lib/markdown";
import { SkinId } from "../types";

interface NoteEditorProps {
  content: string;
  skin: SkinId;
  fontSize?: number;
  mode: "edit" | "preview";
  allNoteTitles?: string[];
  onChange: (nextContent: string) => void;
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
  onChange: publish,
  onImageTask,
  onChangeFontSize,
  onOpenWikiLink,
  onToggleMode,
}) => {
  const textareaRef = useRef<HTMLTextAreaElement | null>(null);
  const [active,setActive] = useState(0);
  const [pending,setPending] = useState<{index:number;url:string}|null>(null);
  const [pasteError,setPasteError] = useState("");
  const caretAfterImage = useRef<{index:number;cursor:number}|null>(null);
  const fields = useRef<(HTMLTextAreaElement|null)[]>([]);
  const blocks = useMemo(()=>splitNote(whole),[whole]);
  const index = Math.min(active,blocks.length-1);
  // Restore the caret during the commit. A frame callback can run before
  // React mounts the new textarea, or after the user has started typing.
  React.useLayoutEffect(()=>{
    const caret=caretAfterImage.current;
    if (!caret) return;
    caretAfterImage.current=null;
    const target=fields.current[caret.index];
    if (!target) return;
    target.focus({preventScroll:true});
    target.setSelectionRange(caret.cursor,caret.cursor);
    target.scrollIntoView({block:"nearest"});
  },[whole]);
  const latest = useRef({whole,publish});
  latest.current = {whole,publish};
  const content = mode === "edit" ? blocks[index].text : whole;
  const editBlock = (i:number,value:string) => {
    const list = splitNote(latest.current.whole);
    if (!list[i]) return;
    list[i].text = value;
    latest.current.whole=joinNote(list);
    latest.current.publish(latest.current.whole);
  };
  const onChange = (value:string) => mode === "edit" ? editBlock(index,value) : publish(value);
  const [wikiSuggest, setWikiSuggest] = useState<{
    query: string;
    startIdx: number;
  } | null>(null);
  const isWarmAccent = skin === "tibet-snow";
  const clampedSize = Math.min(28, Math.max(12, fontSize || 16));

  useEffect(()=>{
    if (mode!=="edit" || CSS.supports("field-sizing","content")) return;
    const resize=()=>fields.current.forEach(el=>{
      if(el){el.style.height="auto";el.style.height=el.scrollHeight+"px";}
    });
    resize();
    window.addEventListener("resize",resize);
    return ()=>window.removeEventListener("resize",resize);
  },[whole,mode,clampedSize]);

  const filteredWikiTitles = useMemo(() => {
    if (!wikiSuggest) return [];
    const q = wikiSuggest.query.trim().toLowerCase();
    return allNoteTitles
      .filter((t) => t && (!q || t.toLowerCase().includes(q)))
      .slice(0, 6);
  }, [wikiSuggest, allNoteTitles]);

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

  const evaluateCurrentLine = () => {
    const el = textareaRef.current;
    const pos = el?.selectionStart ?? content.length;
    const lineStart = content.lastIndexOf("\n", pos - 1) + 1;
    const lineEndIdx = content.indexOf("\n", pos);
    const lineEnd = lineEndIdx === -1 ? content.length : lineEndIdx;
    const line = content.slice(lineStart, lineEnd);
    const calc = extractLineCalculation(line);
    if (!calc) {
      // Insert a calculator prompt if current line isn't an expression yet
      insertSnippet("= ", "", "128 * 3");
      return;
    }
    const stripped = line.replace(/\s*=\s*[-0-9.]+\s*$/, "");
    const evaluatedLine = `${stripped} = ${calc.result}`;
    const next = content.slice(0, lineStart) + evaluatedLine + content.slice(lineEnd);
    onChange(next);
    requestAnimationFrame(() => {
      if (!el) return;
      el.focus();
      el.selectionStart = el.selectionEnd = lineStart + evaluatedLine.length;
    });
  };

  const handleTextChange = (nextVal: string, cursorPos: number, i:number) => {
    editBlock(i,nextVal);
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
    onChange(next);
    setWikiSuggest(null);
    requestAnimationFrame(() => {
      if (!el) return;
      el.focus();
      const pos = wikiSuggest.startIdx + inserted.length;
      el.selectionStart = el.selectionEnd = pos;
    });
  };

  const handlePaste = (e: React.ClipboardEvent<HTMLTextAreaElement>, i:number) => {
    const file=Array.from(e.clipboardData.items).find(item=>item.type.startsWith("image/"))?.getAsFile();
    if (!file) return;
    e.preventDefault();
    if (pending) { setPasteError("上一张图片正在保存，请稍后再粘贴。"); return; }
    const el=e.currentTarget;
    const start=el.selectionStart, end=el.selectionEnd, before=el.value;
    const url=URL.createObjectURL(file);
    setPasteError("");
    setPending({index:i,url});
    requestAnimationFrame(()=>el.nextElementSibling?.scrollIntoView({block:"nearest"}));
    const task=(async()=>{
      try {
        const data = await new Promise<string>((resolve,reject)=>{
          const reader=new FileReader();
          reader.onload=()=>resolve(String(reader.result));
          reader.onerror=reader.onabort=()=>reject(reader.error);
          reader.readAsDataURL(file);
        });
        const path=await api.savePastedImage(data,file.type.split("/")[1] || "png");
        const current=splitNote(latest.current.whole)[i]?.text;
        if (current === undefined) throw Error("编辑位置已改变");
        // Never overwrite text entered while a slow disk was writing the attachment.
        const pos=current.startsWith(before.slice(0,start)) ? start : Math.min(el.selectionStart,current.length);
        const cut=current===before ? end : pos;
        const cursor=Math.max(0,el.selectionStart-cut);
        if (document.activeElement===el) caretAfterImage.current={index:i+1,cursor};
        editBlock(i,insertImage(current,pos,cut,path));
      } catch {
        setPasteError("图片未能保存，请检查便携目录的写入权限并重新粘贴。");
      } finally {
        URL.revokeObjectURL(url);
        setPending(null);
      }
    })();
    onImageTask?.(task);
  };

  const handleKeyDown = (e: React.KeyboardEvent<HTMLTextAreaElement>) => {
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
        {/* Quick Markdown Formatting, Calculator & Font Size Toolbar */}
        <div
          className="bq-no-drag flex shrink-0 flex-wrap items-center justify-between gap-1 border-b px-3 py-1.5 text-xs"
          style={{
            borderColor: "var(--bq-border)",
            background: "var(--bq-surface)",
            color: "var(--bq-text-muted)",
          }}
        >
          <div className="flex flex-wrap items-center gap-0.5">
            <button
              type="button"
              onClick={() => insertLinePrefix("- [ ] ")}
              title="插入待办项"
              className="rounded p-1.5 hover:bg-black/10 hover:text-[var(--bq-text)] cursor-pointer"
            >
              <CheckSquare size={15} />
            </button>
            <button
              type="button"
              onClick={() => insertLinePrefix("### ")}
              title="标题"
              className="rounded p-1.5 hover:bg-black/10 hover:text-[var(--bq-text)] cursor-pointer"
            >
              <Heading2 size={15} />
            </button>
            <button
              type="button"
              onClick={() => insertSnippet("**", "**", "重点")}
              title="加粗"
              className="rounded p-1.5 hover:bg-black/10 hover:text-[var(--bq-text)] cursor-pointer"
            >
              <Bold size={15} />
            </button>
            <button
              type="button"
              onClick={() => insertLinePrefix("> ")}
              title="引用"
              className="rounded p-1.5 hover:bg-black/10 hover:text-[var(--bq-text)] cursor-pointer"
            >
              <Quote size={15} />
            </button>
            <button
              type="button"
              onClick={() => insertSnippet("`", "`", "code")}
              title="行内代码"
              className="rounded p-1.5 hover:bg-black/10 hover:text-[var(--bq-text)] cursor-pointer"
            >
              <Code size={15} />
            </button>
            <button
              type="button"
              onClick={() => insertSnippet("[[", "]]", "")}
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
              onClick={() => insertSnippet("\n---\n")}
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

        {pasteError && <p role="alert" className="px-4 py-1 text-xs text-amber-600">{pasteError}</p>}
        <div className="min-h-0 flex-1 overflow-y-auto px-4 py-3.5" onClick={e=>{
          if(e.target===e.currentTarget) fields.current[blocks.length-1]?.focus();
        }}>
          {blocks.map((part,i)=><React.Fragment key={i}>
            <textarea
              ref={el=>{fields.current[i]=el;if(i===index)textareaRef.current=el;}}
              rows={1} aria-label={"便签正文 "+(i+1)}
              value={part.text}
              onFocus={e=>{textareaRef.current=e.currentTarget;setActive(i);if(i!==index)setWikiSuggest(null);}}
              onChange={e=>handleTextChange(e.target.value,e.target.selectionStart,i)}
              onPaste={e=>handlePaste(e,i)}
              onKeyDown={handleKeyDown}
              placeholder={blocks.length===1 ? "写点什么… 支持 Markdown、待办和 Ctrl+V 贴图" : ""}
              className="bq-text-block block w-full resize-none bg-transparent leading-[1.82] tracking-[0.015em] outline-none placeholder:opacity-45"
              style={{ color:"var(--bq-text)",fontFamily:"var(--bq-font-body)",fontSize:clampedSize,
                minHeight:blocks.length===1 && !pending ? "100%" : "1.82em" }}
              spellCheck={false}
            />
            {pending?.index===i && <img src={pending.url} alt="正在保存图片" className="max-h-48 max-w-full rounded"/>}
            {part.image && <div className="group relative">
              <ResolvedImage key={part.image.src} src={part.image.src} alt={part.image.alt}/>
              <button type="button" title="移除这张图片" aria-label="移除这张图片" disabled={!!pending}
                className="absolute right-1 top-1 rounded bg-black/65 px-2 py-1 text-xs text-white opacity-0 hover:bg-black/80 group-hover:opacity-100 focus:opacity-100"
                onClick={()=>{
                  const next=splitNote(whole);
                  next[i].image=undefined;
                  publish(joinNote(next));
                  setActive(i);
                  requestAnimationFrame(()=>fields.current[i]?.focus());
                }}>移除</button>
            </div>}
          </React.Fragment>)}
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
              onChange(next);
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
