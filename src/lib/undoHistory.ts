export interface CaretSnapshot {
  mode: "edit" | "preview";
  target: "body" | "title";
  blockIndex: number;
  selectionStart: number;
  selectionEnd: number;
}

export interface UndoSnapshot {
  title: string;
  content: string;
  caret: CaretSnapshot;
}

export type EditChangeKind =
  | "text-insert"
  | "text-delete"
  | "image"
  | "todo"
  | "format"
  | "title"
  | "restore"
  | "other";

export interface HistoryRecord {
  before: UndoSnapshot;
  after: UndoSnapshot;
  kind: EditChangeKind;
  opMode: "edit" | "preview";
  timestamp: number;
}

export interface UndoHistoryState {
  past: HistoryRecord[];
  future: HistoryRecord[];
  maxEntries: number;
}

const DEFAULT_MAX_ENTRIES = 100;
const COALESCE_INSERT_MS = 750;
const COALESCE_DELETE_MS = 550;
const COALESCE_TITLE_MS = 750;

export function createUndoHistory(maxEntries = DEFAULT_MAX_ENTRIES): UndoHistoryState {
  return {
    past: [],
    future: [],
    maxEntries: Math.max(10, maxEntries),
  };
}

function canCoalesce(prev: HistoryRecord, next: HistoryRecord): boolean {
  if (prev.kind !== next.kind) return false;
  if (prev.opMode !== next.opMode) return false;
  if (prev.after.caret.target !== next.before.caret.target) return false;
  if (prev.after.caret.blockIndex !== next.before.caret.blockIndex) return false;

  const elapsed = next.timestamp - prev.timestamp;
  if (elapsed < 0) return false;

  if (next.kind === "text-insert") {
    return elapsed <= COALESCE_INSERT_MS;
  }
  if (next.kind === "text-delete") {
    return elapsed <= COALESCE_DELETE_MS;
  }
  if (next.kind === "title") {
    return elapsed <= COALESCE_TITLE_MS;
  }
  // Discrete actions (image paste/remove, todo toggle, formatting, restore) never coalesce.
  return false;
}

export function classifyTextEdit(prevText: string, nextText: string): EditChangeKind {
  if (nextText.length < prevText.length) return "text-delete";
  if (nextText.length > prevText.length) return "text-insert";
  return "other";
}

export function pushHistory(
  state: UndoHistoryState,
  record: HistoryRecord
): UndoHistoryState {
  if (
    record.before.title === record.after.title &&
    record.before.content === record.after.content
  ) {
    return state;
  }

  const past = state.past.slice();
  const last = past[past.length - 1];
  if (last && canCoalesce(last, record)) {
    past[past.length - 1] = {
      ...last,
      after: record.after,
      timestamp: record.timestamp,
    };
  } else {
    past.push(record);
    if (past.length > state.maxEntries) {
      past.splice(0, past.length - state.maxEntries);
    }
  }

  return {
    ...state,
    past,
    future: [],
  };
}

export interface UndoRedoResult {
  nextState: UndoHistoryState;
  restored: UndoSnapshot;
  opMode: "edit" | "preview";
  kind: EditChangeKind;
}

export function applyUndo(state: UndoHistoryState): UndoRedoResult | null {
  if (state.past.length === 0) return null;
  const past = state.past.slice();
  const record = past.pop()!;
  const future = [...state.future, record];
  return {
    nextState: {
      ...state,
      past,
      future,
    },
    restored: record.before,
    opMode: record.opMode,
    kind: record.kind,
  };
}

export function applyRedo(state: UndoHistoryState): UndoRedoResult | null {
  if (state.future.length === 0) return null;
  const future = state.future.slice();
  const record = future.pop()!;
  const past = [...state.past, record];
  return {
    nextState: {
      ...state,
      past,
      future,
    },
    restored: record.after,
    opMode: record.opMode,
    kind: record.kind,
  };
}
