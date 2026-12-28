import { Note, TodoItem } from "../types";

export function extractTodosClient(note: Note): TodoItem[] {
  if (note.locked && !note.is_unlocked) return [];
  const items: TodoItem[] = [];
  const lines = note.content.split("\n");
  lines.forEach((line, idx) => {
    const trimmed = line.trimStart();
    let checked: boolean | null = null;
    let text = "";
    if (trimmed.startsWith("- [ ] ") || trimmed.startsWith("* [ ] ")) {
      checked = false;
      text = trimmed.slice(6).trim();
    } else if (
      trimmed.startsWith("- [x] ") ||
      trimmed.startsWith("- [X] ") ||
      trimmed.startsWith("* [x] ") ||
      trimmed.startsWith("* [X] ")
    ) {
      checked = true;
      text = trimmed.slice(6).trim();
    }
    if (checked !== null && text) {
      items.push({
        note_id: note.id,
        note_title: note.title,
        line_number: idx + 1,
        text,
        checked,
        skin: note.skin,
        updated_at: note.updated_at,
      });
    }
  });
  return items;
}

export function toggleTodoLineClient(
  content: string,
  lineNumber: number,
  checked: boolean
): string {
  const lines = content.split("\n");
  const idx = lineNumber - 1;
  if (idx < 0 || idx >= lines.length) return content;
  const line = lines[idx];
  const leading = line.length - line.trimStart().length;
  const prefix = line.slice(0, leading);
  const trimmed = line.slice(leading);
  const box = checked ? "[x]" : "[ ]";
  const markers = ["- [ ] ", "- [x] ", "- [X] ", "* [ ] ", "* [x] ", "* [X] "];
  for (const m of markers) {
    if (trimmed.startsWith(m)) {
      lines[idx] = `${prefix}${m[0]} ${box} ${trimmed.slice(m.length)}`;
      break;
    }
  }
  return lines.join("\n");
}

export interface ParsedLine {
  lineNumber: number;
  kind: "todo" | "heading" | "quote" | "bullet" | "code-fence" | "image" | "text" | "empty";
  level?: number;
  checked?: boolean;
  text: string;
  imageSrc?: string;
  imageAlt?: string;
}

/**
 * Parses Markdown into structured blocks so interactive checkboxes and images render smoothly
 * without pulling in bloated HTML sanitizers.
 */
export function parseMarkdownLines(content: string): ParsedLine[] {
  const rawLines = content.split("\n");
  const result: ParsedLine[] = [];
  let inCode = false;

  rawLines.forEach((raw, idx) => {
    const lineNumber = idx + 1;
    const trimmed = raw.trim();

    if (trimmed.startsWith("```")) {
      inCode = !inCode;
      result.push({ lineNumber, kind: "code-fence", text: trimmed.slice(3).trim() });
      return;
    }

    if (inCode) {
      result.push({ lineNumber, kind: "text", text: raw });
      return;
    }

    if (!trimmed) {
      result.push({ lineNumber, kind: "empty", text: "" });
      return;
    }

    // Todo checkbox
    const ls = raw.trimStart();
    if (ls.startsWith("- [ ] ") || ls.startsWith("* [ ] ")) {
      result.push({ lineNumber, kind: "todo", checked: false, text: ls.slice(6) });
      return;
    }
    if (
      ls.startsWith("- [x] ") ||
      ls.startsWith("- [X] ") ||
      ls.startsWith("* [x] ") ||
      ls.startsWith("* [X] ")
    ) {
      result.push({ lineNumber, kind: "todo", checked: true, text: ls.slice(6) });
      return;
    }

    // Image ![alt](src)
    const imgMatch = trimmed.match(/^!\[([^\]]*)\]\(([^)]+)\)$/);
    if (imgMatch) {
      result.push({
        lineNumber,
        kind: "image",
        text: trimmed,
        imageAlt: imgMatch[1],
        imageSrc: imgMatch[2],
      });
      return;
    }

    // Headings
    const hMatch = trimmed.match(/^(#{1,3})\s+(.*)$/);
    if (hMatch) {
      result.push({
        lineNumber,
        kind: "heading",
        level: hMatch[1].length,
        text: hMatch[2],
      });
      return;
    }

    // Blockquote
    if (trimmed.startsWith("> ")) {
      result.push({ lineNumber, kind: "quote", text: trimmed.slice(2) });
      return;
    }

    // Bullet list
    if (ls.startsWith("- ") || ls.startsWith("* ")) {
      result.push({ lineNumber, kind: "bullet", text: ls.slice(2) });
      return;
    }

    result.push({ lineNumber, kind: "text", text: raw });
  });

  return result;
}

export function getTodoStats(content: string): { done: number; total: number } {
  let done = 0;
  let total = 0;
  for (const line of content.split("\n")) {
    const ls = line.trimStart();
    if (ls.startsWith("- [ ] ") || ls.startsWith("* [ ] ")) {
      total++;
    } else if (
      ls.startsWith("- [x] ") ||
      ls.startsWith("- [X] ") ||
      ls.startsWith("* [x] ") ||
      ls.startsWith("* [X] ")
    ) {
      done++;
      total++;
    }
  }
  return { done, total };
}

/**
 * Sorts contiguous Markdown todo blocks so pending items stay at the top
 * and completed `[x]` items sink cleanly to the bottom of each block.
 */
export function sortCompletedTodosToBottom(content: string): string {
  const lines = content.split("\n");
  const isPending = (l: string) => {
    const ls = l.trimStart();
    return ls.startsWith("- [ ] ") || ls.startsWith("* [ ] ");
  };
  const isDone = (l: string) => {
    const ls = l.trimStart();
    return (
      ls.startsWith("- [x] ") ||
      ls.startsWith("- [X] ") ||
      ls.startsWith("* [x] ") ||
      ls.startsWith("* [X] ")
    );
  };

  const out: string[] = [];
  let pendingBuf: string[] = [];
  let doneBuf: string[] = [];

  const flush = () => {
    if (pendingBuf.length || doneBuf.length) {
      out.push(...pendingBuf, ...doneBuf);
      pendingBuf = [];
      doneBuf = [];
    }
  };

  for (const line of lines) {
    if (isPending(line)) {
      pendingBuf.push(line);
    } else if (isDone(line)) {
      doneBuf.push(line);
    } else {
      flush();
      out.push(line);
    }
  }
  flush();
  return out.join("\n");
}
