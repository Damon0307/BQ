import { describe, expect, it } from "vitest";
import { computeLineDiff } from "../diff";
import {
  getTodoStats,
  parseMarkdownLines,
  sortCompletedTodosToBottom,
  toggleTodoLineClient,
} from "../markdown";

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

  it("computes todo progress and sinks completed items to bottom of each block", () => {
    const raw = [
      "### 清单",
      "- [x] 已完成A",
      "- [ ] 待办1",
      "- [x] 已完成B",
      "- [ ] 待办2",
    ].join("\n");
    expect(getTodoStats(raw)).toEqual({ done: 2, total: 4 });
    expect(sortCompletedTodosToBottom(raw)).toBe(
      ["### 清单", "- [ ] 待办1", "- [ ] 待办2", "- [x] 已完成A", "- [x] 已完成B"].join("\n")
    );
  });
});

import { evaluateMathExpression, extractLineCalculation } from "../calc";
import { getLunarInfo } from "../lunar";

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

describe("inline math calculator", () => {
  it("evaluates standard and CJK arithmetic expressions safely", () => {
    expect(evaluateMathExpression("(128 * 3 + 45) / 2")).toBe("214.5");
    expect(evaluateMathExpression("（10 + 5） × 4 ÷ 3")).toBe("20");
    expect(evaluateMathExpression("2 ^ 10")).toBe("1024");
    expect(evaluateMathExpression("1 / 0")).toBeNull();
    expect(evaluateMathExpression("alert(1)")).toBeNull();
  });

  it("extracts inline calculations from note lines", () => {
    expect(extractLineCalculation("预算：= 128 * 3 + 45")).toEqual({
      expr: "128 * 3 + 45",
      result: "429",
    });
    expect(extractLineCalculation("普通文本 = 42")).toBeNull();
  });
});

describe("offline lunar calendar", () => {
  it("returns lunar date and solar term for a given date", () => {
    const info = getLunarInfo(new Date("2026-12-22T12:00:00Z"));
    expect(info.lunarDate.length).toBeGreaterThan(0);
    expect(info.solarTerm).toBe("冬至");
    expect(info.poeticHint).toContain("一阳复始");
  });
});
