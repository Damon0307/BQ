import { describe, expect, it } from "vitest";
import { joinNote, splitNote } from "./noteImages";
import {
  applyRedo,
  applyUndo,
  CaretSnapshot,
  classifyTextEdit,
  createUndoHistory,
  pushHistory,
} from "./undoHistory";

function bodyCaret(
  blockIndex: number,
  selectionStart: number,
  selectionEnd = selectionStart,
  mode: "edit" | "preview" = "edit"
): CaretSnapshot {
  return { mode, target: "body", blockIndex, selectionStart, selectionEnd };
}

describe("undoHistory", () => {
  it("reverses consecutive delete-text, remove-image, and toggle-todo in exact order with caret and image position", () => {
    const initialContent = [
      "第一段测试文字",
      "![](../assets/pic1.png)",
      "- [ ] 待办事项一",
      "结尾补充",
    ].join("\n");

    let history = createUndoHistory();
    let curContent = initialContent;
    const title = "工作清单";

    // Step 1: Delete "测试" at [3, 5] in block 0
    const afterDeleteText = curContent.replace("第一段测试文字", "第一段文字");
    history = pushHistory(history, {
      before: { title, content: curContent, caret: bodyCaret(0, 3, 5) },
      after: { title, content: afterDeleteText, caret: bodyCaret(0, 3, 3) },
      kind: classifyTextEdit("第一段测试文字", "第一段文字"),
      opMode: "edit",
      timestamp: 1000,
    });
    curContent = afterDeleteText;

    // Step 2: Remove inline image at block 0
    const blocksBeforeRemove = splitNote(curContent);
    expect(blocksBeforeRemove).toHaveLength(2);
    expect(blocksBeforeRemove[0].image?.src).toBe("../assets/pic1.png");
    const anchorPos = blocksBeforeRemove[0].text.length;
    blocksBeforeRemove[0].image = undefined;
    const afterRemoveImage = joinNote(blocksBeforeRemove);
    history = pushHistory(history, {
      before: { title, content: curContent, caret: bodyCaret(0, anchorPos) },
      after: { title, content: afterRemoveImage, caret: bodyCaret(0, anchorPos) },
      kind: "image",
      opMode: "edit",
      timestamp: 1200,
    });
    curContent = afterRemoveImage;
    expect(splitNote(curContent)).toHaveLength(1);

    // Step 3: Toggle todo in preview mode
    const afterToggleTodo = curContent.replace("- [ ] 待办事项一", "- [x] 待办事项一");
    history = pushHistory(history, {
      before: { title, content: curContent, caret: bodyCaret(0, 0, 0, "preview") },
      after: { title, content: afterToggleTodo, caret: bodyCaret(0, 0, 0, "preview") },
      kind: "todo",
      opMode: "preview",
      timestamp: 1500,
    });
    curContent = afterToggleTodo;

    expect(history.past).toHaveLength(3);

    // Undo #1: reverts todo toggle
    const u1 = applyUndo(history);
    expect(u1).not.toBeNull();
    history = u1!.nextState;
    expect(u1!.kind).toBe("todo");
    expect(u1!.restored.content).toContain("- [ ] 待办事项一");
    expect(u1!.restored.content).not.toContain("pic1.png");
    expect(u1!.restored.caret.mode).toBe("preview");

    // Undo #2: restores removed image in exact original block position
    const u2 = applyUndo(history);
    expect(u2).not.toBeNull();
    history = u2!.nextState;
    expect(u2!.kind).toBe("image");
    const blocksAfterUndo2 = splitNote(u2!.restored.content);
    expect(blocksAfterUndo2).toHaveLength(2);
    expect(blocksAfterUndo2[0].text).toBe("第一段文字");
    expect(blocksAfterUndo2[0].image?.src).toBe("../assets/pic1.png");
    expect(blocksAfterUndo2[1].text).toBe("- [ ] 待办事项一\n结尾补充");
    expect(u2!.restored.caret).toEqual(bodyCaret(0, anchorPos));

    // Undo #3: restores deleted text and exact selection range [3, 5]
    const u3 = applyUndo(history);
    expect(u3).not.toBeNull();
    history = u3!.nextState;
    expect(u3!.kind).toBe("text-delete");
    expect(u3!.restored.content).toBe(initialContent);
    expect(u3!.restored.caret).toEqual(bodyCaret(0, 3, 5));
    expect(applyUndo(history)).toBeNull();

    // Redo x3 replays forward cleanly
    const r1 = applyRedo(history)!;
    history = r1.nextState;
    expect(r1.restored.content).toBe(afterDeleteText);
    expect(r1.restored.caret).toEqual(bodyCaret(0, 3, 3));

    const r2 = applyRedo(history)!;
    history = r2.nextState;
    expect(r2.restored.content).toBe(afterRemoveImage);

    const r3 = applyRedo(history)!;
    history = r3.nextState;
    expect(r3.restored.content).toBe(afterToggleTodo);
    expect(applyRedo(history)).toBeNull();
  });

  it("coalesces rapid typing in the same block but separates distinct ops and clears redo on new edit", () => {
    let history = createUndoHistory(20);
    history = pushHistory(history, {
      before: { title: "T", content: "a", caret: bodyCaret(0, 1) },
      after: { title: "T", content: "ab", caret: bodyCaret(0, 2) },
      kind: "text-insert",
      opMode: "edit",
      timestamp: 1000,
    });
    history = pushHistory(history, {
      before: { title: "T", content: "ab", caret: bodyCaret(0, 2) },
      after: { title: "T", content: "abc", caret: bodyCaret(0, 3) },
      kind: "text-insert",
      opMode: "edit",
      timestamp: 1200,
    });
    expect(history.past).toHaveLength(1);
    expect(history.past[0].before.content).toBe("a");
    expect(history.past[0].after.content).toBe("abc");

    // Different op (todo) never coalesces even within 100ms
    history = pushHistory(history, {
      before: { title: "T", content: "abc", caret: bodyCaret(0, 3) },
      after: { title: "T", content: "- [ ] abc", caret: bodyCaret(0, 9) },
      kind: "todo",
      opMode: "edit",
      timestamp: 1250,
    });
    expect(history.past).toHaveLength(2);

    // Undo once then push new edit -> clears redo stack
    const undone = applyUndo(history)!;
    history = undone.nextState;
    expect(history.future).toHaveLength(1);

    history = pushHistory(history, {
      before: { title: "T", content: "abc", caret: bodyCaret(0, 3) },
      after: { title: "T", content: "abcd", caret: bodyCaret(0, 4) },
      kind: "text-insert",
      opMode: "edit",
      timestamp: 5000,
    });
    expect(history.future).toHaveLength(0);
    expect(history.past).toHaveLength(2);
  });
});
