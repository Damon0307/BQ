import { describe, expect, it } from "vitest";
import { computeLineDiff } from "../diff";
import { parseMarkdownLines, toggleTodoLineClient } from "../markdown";

describe("markdown & todo helpers", () => {
  it("parses headings, quotes, todos, code fences, and images", () => {
    const md = [
      "# 水墨清笺",
      "> 纸短情长",
      "- [ ] 买宣纸",
      "- [x] 写代码",
      "![](../assets/demo.png)",
      "```ts",
      "const a = 1;",
      "```",
    ].join("\n");

    const parsed = parseMarkdownLines(md);
    expect(parsed[0]).toMatchObject({ kind: "heading", level: 1, text: "水墨清笺" });
    expect(parsed[1]).toMatchObject({ kind: "quote", text: "纸短情长" });
    expect(parsed[2]).toMatchObject({ kind: "todo", checked: false, text: "买宣纸" });
    expect(parsed[3]).toMatchObject({ kind: "todo", checked: true, text: "写代码" });
    expect(parsed[4]).toMatchObject({ kind: "image", imageSrc: "../assets/demo.png" });
  });

  it("toggles a specific todo line without altering surrounding lines", () => {
    const raw = "标题\n  - [ ] 缩进任务\n- [x] 已完成";
    const toggled = toggleTodoLineClient(raw, 2, true);
    expect(toggled).toBe("标题\n  - [x] 缩进任务\n- [x] 已完成");
    const untoggled = toggleTodoLineClient(toggled, 3, false);
    expect(untoggled).toBe("标题\n  - [x] 缩进任务\n- [ ] 已完成");
  });
});

describe("revision line diff", () => {
  it("detects removed, added, and unchanged lines", () => {
    const diff = computeLineDiff("第一行\n旧内容\n第三行", "第一行\n新内容\n第三行");
    expect(diff).toEqual([
      { type: "same", text: "第一行" },
      { type: "remove", text: "旧内容" },
      { type: "add", text: "新内容" },
      { type: "same", text: "第三行" },
    ]);
  });
});
