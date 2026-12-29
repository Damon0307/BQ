import {Landscape,useView} from "./Seasons";
import {useSnap} from "../lib/useSnap";
import React, { useEffect, useMemo, useRef, useState } from "react";
import {
  ArrowDownWideNarrow,
  Bell,
  Check,
  ChevronDown,
  ChevronUp,
  Copy,
  Eye,
  FileDiff,
  Ghost,
  History,
  ImageDown,
  Lock,
  Palette,
  PanelTop,
  Pencil,
  Pin,
  Tag,
  Timer,
  Trash2,
  Unlock,
  X,
} from "lucide-react";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { api, isTauriRuntime } from "../lib/api";
import { SerialTaskQueue } from "../lib/asyncQueue";
import { renderNoteCardPngDataUrl } from "../lib/exportCard";
import { getTodoStats, sortCompletedTodosToBottom } from "../lib/markdown";
import {
  applyRedo,
  applyUndo,
  CaretSnapshot,
  createUndoHistory,
  EditChangeKind,
  pushHistory,
  UndoHistoryState,
  UndoRedoResult,
  UndoSnapshot,
} from "../lib/undoHistory";
import { startWindowDragSafely } from "../lib/window";
import { InkFontStyle, Note, NoteUpdatePayload, RecoveryDraft, Reminder } from "../types";
import { DraftRecoveryDrawer } from "./DraftRecoveryDrawer";
import {
  CeladonSmokeDecorations,
  TibetSnowDecorations,
  VermilionSeal,
} from "./InkDecorations";
import { LockOverlay } from "./LockOverlay";
import { NoteEditor } from "./NoteEditor";
import { PomodoroBar } from "./PomodoroBar";
import { ReminderPopover } from "./ReminderPopover";
import { RevisionDrawer } from "./RevisionDrawer";
import { SkinPicker } from "./SkinPicker";

interface NoteWindowProps {
  appearance?: Record<string,string>;
  note: Note;
  inkFontStyle?: InkFontStyle | string;
  sealChar?: string;
  workspaces?: string[];
  allNoteTitles?: string[];
  reminder?: Reminder | null;
  reminderAlert?: boolean;
  isStandaloneWindow?: boolean;
  onUpdated: (updated: Note) => void;
  onDeleted: (id: string) => void;
  onOpenLinkedNote?: (note: Note) => void;
  onReminderSaved?: (rem: Reminder) => void;
  onReminderDeleted?: (id: string) => void;
  onClosePreview?: () => void;
  onStartDragPreview?: (e: React.MouseEvent) => void;
}

export const NoteWindow: React.FC<NoteWindowProps> = ({
  note,
  appearance,
  inkFontStyle = "sans",
  sealChar = "钉",
  workspaces = ["默认", "工作", "生活", "灵感"],
  allNoteTitles = [],
  reminder,
  reminderAlert = false,
  isStandaloneWindow = false,
  onUpdated,
  onDeleted,
  onOpenLinkedNote,
  onReminderSaved,
  onReminderDeleted,
  onClosePreview,
  onStartDragPreview,
}) => {
  const [title, setTitle] = useState(note.title);
  const [content, setContent] = useState(note.content);
  const stockEntry = useRef(note.tags.includes("盯盘") && note.title.endsWith("盯盘笔记")).current;
  const [mode, setMode] = useState<"edit" | "preview">(
    !stockEntry && note.content.trim() ? "preview" : "edit"
  );
  const [showSkinPicker, setShowSkinPicker] = useState(false);
  const [showPomodoro, setShowPomodoro] = useState(false);
  const [showRevisions, setShowRevisions] = useState(false);
  const [showReminder, setShowReminder] = useState(false);
  const [showTagInput, setShowTagInput] = useState(false);
  const [tagDraft, setTagDraft] = useState("");
  const [copiedMd, setCopiedMd] = useState(false);
  const [exportedHint, setExportedHint] = useState("");
  const [lockModal, setLockModal] = useState<"set-lock" | "remove-lock" | null>(null);
  const [dockPeeking, setDockPeeking] = useState(false);
  const [sliderFontSize, setSliderFontSize] = useState(note.font_size || 16);
  const [sliderOpacity, setSliderOpacity] = useState(Math.round(note.opacity * 100));

  // Batch 1: save status indicator, uncommitted draft recovery, and unified note-level undo/redo
  const [saveState, setSaveState] = useState<"idle" | "saving" | "saved" | "error">("idle");
  const [retryingSave, setRetryingSave] = useState(false);
  const [saveError, setSaveError] = useState("");
  const [pendingRecoveryDraft, setPendingRecoveryDraft] = useState<RecoveryDraft | null>(null);
  const [showRecoveryDrawer, setShowRecoveryDrawer] = useState(false);
  const [recoveryNotice, setRecoveryNotice] = useState("");
  const [historyMeta, setHistoryMeta] = useState({ canUndo: false, canRedo: false });
  const [caretRestore, setCaretRestore] = useState<{ caret: CaretSnapshot; seq: number } | null>(
    null
  );

  const rootRef = useRef<HTMLDivElement | null>(null);
  useEffect(() => {
    if (!stockEntry) return;
    const frame = requestAnimationFrame(() => {
      const field = rootRef.current?.querySelector("textarea");
      if (!field) return;
      const heading = "## 观察记录\n";
      const pos = field.value.startsWith(heading) ? heading.length : field.value.length;
      field.focus();
      field.setSelectionRange(pos, pos);
    });
    return () => cancelAnimationFrame(frame);
  }, [stockEntry]);
  const titleInputRef = useRef<HTMLInputElement | null>(null);
  const lastTitleCaretRef = useRef({ start: note.title.length, end: note.title.length });
  const saveTimerRef = useRef<number | null>(null);
  const savedHideTimerRef = useRef<number | null>(null);
  const draftTimerRef = useRef<number | null>(null);
  const draftSinceRef = useRef<number | null>(null);
  const noticeTimerRef = useRef<number | null>(null);
  const dockTimerRef = useRef<number | null>(null);
  const fontTimerRef = useRef<number | null>(null);
  const opacityTimerRef = useRef<number | null>(null);
  const imageTask = useRef<Promise<void> | null>(null);
  const closing = useRef(false);
  const typingSince = useRef<number | null>(null);
  const dirtyRef = useRef(false);
  const lastNoteIdRef = useRef(note.id);
  const noteIdRef = useRef(note.id);
  const noteLockedRef = useRef(note.locked);
  const modeRef = useRef(mode);
  const lastUnlockedRef = useRef(note.is_unlocked);
  const latestDraftRef = useRef({ title: note.title, content: note.content });
  const historyRef = useRef<UndoHistoryState>(createUndoHistory(100));
  const restoreSeqRef = useRef(0);

  // Serialize all note updates for this window so concurrent IPC requests cannot write
  // an older draft after a newer one (spawn_blocking pool may otherwise reorder execution).
  const [saveQueue] = useState(() => new SerialTaskQueue());
  noteIdRef.current = note.id;
  noteLockedRef.current = note.locked;
  modeRef.current = mode;

  const view=useView(appearance);
  const isCeladon = note.skin === "classic-paper";
  const isTibetSnow = note.skin === "tibet-snow";
  const pinSealText = (sealChar || "钉").trim().slice(0, 1) || "钉";

  const todoStats = useMemo(() => getTodoStats(content), [content]);
  const hasActiveOverlay =
    showSkinPicker ||
    showReminder ||
    showRevisions ||
    showRecoveryDrawer ||
    lockModal !== null ||
    showTagInput;

  const syncHistoryMeta = () => {
    setHistoryMeta({
      canUndo: historyRef.current.past.length > 0,
      canRedo: historyRef.current.future.length > 0,
    });
  };

  const recordHistoryStep = (
    before: UndoSnapshot,
    after: UndoSnapshot,
    kind: EditChangeKind,
    opMode: "edit" | "preview"
  ) => {
    historyRef.current = pushHistory(historyRef.current, {
      before,
      after,
      kind,
      opMode,
      timestamp: Date.now(),
    });
    syncHistoryMeta();
  };

  const showTransientNotice = (msg: string) => {
    setRecoveryNotice(msg);
    if (noticeTimerRef.current) window.clearTimeout(noticeTimerRef.current);
    noticeTimerRef.current = window.setTimeout(() => {
      noticeTimerRef.current = null;
      setRecoveryNotice("");
    }, 2600);
  };

  const cancelPendingDraftCheckpoint = () => {
    if (draftTimerRef.current) {
      window.clearTimeout(draftTimerRef.current);
      draftTimerRef.current = null;
    }
    draftSinceRef.current = null;
  };

  // Persist an isolated recovery checkpoint ONLY for non-encrypted notes (hard security rule:
  // encrypted notes MUST NEVER write plaintext drafts to disk even while unlocked in memory).
  const [checkpointWarning, setCheckpointWarning] = useState(false);
  const checkpointGeneration = useRef(0);
  const scheduleRecoveryDraft = (targetId: string, nextTitle: string, nextContent: string) => {
    const generation = ++checkpointGeneration.current;
    if (noteLockedRef.current) {
      cancelPendingDraftCheckpoint();
      return;
    }
    if (draftTimerRef.current) window.clearTimeout(draftTimerRef.current);
    const now = performance.now();
    draftSinceRef.current ??= now;
    const delay = Math.min(120, Math.max(0, 500 - (now - draftSinceRef.current)));
    draftTimerRef.current = window.setTimeout(() => {
      draftTimerRef.current = null;
      draftSinceRef.current = null;
      if (noteLockedRef.current || noteIdRef.current !== targetId) return;
      void saveQueue.enqueue(async () => {
        for (let attempt = 0; attempt < 3; attempt++) {
          if (noteLockedRef.current || targetId !== noteIdRef.current || generation !== checkpointGeneration.current) return;
          try {
            await api.saveRecoveryDraft(targetId, nextTitle, nextContent);
            setCheckpointWarning(false);
            return;
          } catch {
            if (attempt === 2) setCheckpointWarning(true);
            else await new Promise(resolve => setTimeout(resolve, 60 * (attempt+1)));
          }
        }
      });
    }, delay);
  };

  const enqueueUpdate = (
    targetNoteId: string,
    patch: Omit<NoteUpdatePayload, "id">,
    notify: (updated: Note) => void
  ): Promise<void> =>
    saveQueue.enqueue(async () => {
      const touchesDraft = patch.title !== undefined || patch.content !== undefined;
      if (targetNoteId === noteIdRef.current && touchesDraft) {
        if (savedHideTimerRef.current) {
          window.clearTimeout(savedHideTimerRef.current);
          savedHideTimerRef.current = null;
        }
        setSaveState((prev) => (prev === "error" ? "error" : "saving"));
      }
      try {
        const updated = await api.updateNote({ id: targetNoteId, ...patch });
        if (
          targetNoteId === noteIdRef.current &&
          touchesDraft &&
          (patch.content === undefined || patch.content === latestDraftRef.current.content) &&
          (patch.title === undefined || patch.title === latestDraftRef.current.title)
        ) {
          dirtyRef.current = false;
          setSaveError("");
          setRetryingSave(false);
          ++checkpointGeneration.current;
          setCheckpointWarning(false);
          setSaveState("saved");
          cancelPendingDraftCheckpoint();
          if (savedHideTimerRef.current) window.clearTimeout(savedHideTimerRef.current);
          savedHideTimerRef.current = window.setTimeout(() => {
            savedHideTimerRef.current = null;
            setSaveState((cur) => (cur === "saved" ? "idle" : cur));
          }, 2200);
        }
        notify(updated);
      } catch (err) {
        if (targetNoteId === noteIdRef.current && touchesDraft) {
          dirtyRef.current = true;
          setRetryingSave(false);
          setSaveState("error");
          setSaveError("保存失败，输入内容已保留在当前窗口，请检查目录写权限或解锁状态后重试。");
        }
        console.error("Failed to update note:", err);
      }
    });

  const commitUpdate = (patch: Omit<NoteUpdatePayload, "id">): Promise<void> => {
    const targetId = noteIdRef.current;
    const draftSnapshot = { ...latestDraftRef.current };
    const touchesDraft = patch.title !== undefined || patch.content !== undefined;
    return enqueueUpdate(targetId, patch, (updated) => {
      // Skip stale callbacks if the user has typed newer text or switched notes meanwhile.
      if (noteIdRef.current !== targetId) return;
      if (
        touchesDraft &&
        (latestDraftRef.current.title !== draftSnapshot.title ||
          latestDraftRef.current.content !== draftSnapshot.content)
      ) {
        return;
      }
      onUpdated(updated);
    });
  };

  const flushPendingSave = (): Promise<void> => {
    if (saveTimerRef.current) {
      window.clearTimeout(saveTimerRef.current);
      saveTimerRef.current = null;
    }
    typingSince.current = null;
    if (!dirtyRef.current) return saveQueue.onIdle();
    dirtyRef.current = false;
    const draft = { ...latestDraftRef.current };
    return commitUpdate({ title: draft.title, content: draft.content });
  };

  const retrySave = async () => {
    setRetryingSave(true);
    dirtyRef.current = true;
    await flushPendingSave();
  };

  useEffect(() => {
    if (!fontTimerRef.current) setSliderFontSize(note.font_size || 16);
  }, [note.id, note.font_size]);

  useEffect(() => {
    if (!opacityTimerRef.current) setSliderOpacity(Math.round(note.opacity * 100));
  }, [note.id, note.opacity]);

  // Check for uncommitted recovery draft on open (never for encrypted notes).
  useEffect(() => {
    if (note.locked) {
      cancelPendingDraftCheckpoint();
      setPendingRecoveryDraft(null);
      setShowRecoveryDrawer(false);
      return;
    }
    let cancelled = false;
    void api
      .getRecoveryDraft(note.id)
      .then((draft) => {
        if (!cancelled) {
          setPendingRecoveryDraft(draft);
        }
      })
      .catch(() => {
        if (!cancelled) setPendingRecoveryDraft(null);
      });
    return () => {
      cancelled = true;
    };
  }, [note.id, note.locked]);

  // Flush pending edits on window blur / unmount / note switch. Declared BEFORE the prop-sync
  // effect so cleanup captures and saves the outgoing note's draft before refs reset.
  useEffect(() => {
    const targetNoteId = note.id;
    const onBlur = () => {
      void flushPendingSave();
    };
    const onBeforeUnload = () => {
      void flushPendingSave();
    };
    window.addEventListener("blur", onBlur);
    window.addEventListener("beforeunload", onBeforeUnload);
    return () => {
      window.removeEventListener("blur", onBlur);
      window.removeEventListener("beforeunload", onBeforeUnload);
      if (saveTimerRef.current) {
        window.clearTimeout(saveTimerRef.current);
        saveTimerRef.current = null;
      }
      if (savedHideTimerRef.current) {
        window.clearTimeout(savedHideTimerRef.current);
        savedHideTimerRef.current = null;
      }
      cancelPendingDraftCheckpoint();
      if (noticeTimerRef.current) {
        window.clearTimeout(noticeTimerRef.current);
        noticeTimerRef.current = null;
      }
      if (dirtyRef.current) {
        dirtyRef.current = false;
        const draft = { ...latestDraftRef.current };
        void enqueueUpdate(
          targetNoteId,
          { title: draft.title, content: draft.content },
          () => {}
        );
      }
      if (dockTimerRef.current) {
        window.clearTimeout(dockTimerRef.current);
        dockTimerRef.current = null;
      }
      if (fontTimerRef.current) {
        window.clearTimeout(fontTimerRef.current);
        fontTimerRef.current = null;
      }
      if (opacityTimerRef.current) {
        window.clearTimeout(opacityTimerRef.current);
        opacityTimerRef.current = null;
      }
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [note.id]);

  // Sync external updates without clobbering active typing or cursor position
  useEffect(() => {
    const idChanged = lastNoteIdRef.current !== note.id;
    const lockChanged = lastUnlockedRef.current !== note.is_unlocked;
    lastNoteIdRef.current = note.id;
    lastUnlockedRef.current = note.is_unlocked;

    if (idChanged) {
      typingSince.current = null;
      cancelPendingDraftCheckpoint();
      setSaveError("");
      setRetryingSave(false);
      setSaveState("idle");
      setShowRecoveryDrawer(false);
      setPendingRecoveryDraft(null);
      dirtyRef.current = false;
      latestDraftRef.current = { title: note.title, content: note.content };
      lastTitleCaretRef.current = { start: note.title.length, end: note.title.length };
      historyRef.current = createUndoHistory(100);
      syncHistoryMeta();
      setTitle(note.title);
      setContent(note.content);
      return;
    }
    if (lockChanged) {
      // Auto-relock emits an empty content payload; never wipe unsaved local typing with it.
      // Keeping local draft lets the user save it once they unlock the note again.
      if (!dirtyRef.current && saveQueue.pendingCount === 0) {
        latestDraftRef.current = { title: note.title, content: note.content };
        setTitle(note.title);
        setContent(note.content);
      }
      return;
    }
    if (!dirtyRef.current && saveQueue.pendingCount === 0) {
      latestDraftRef.current = { title: note.title, content: note.content };
      setTitle(note.title);
      setContent(note.content);
    }
  }, [note.id, note.title, note.content, note.is_unlocked]);

  const scheduleContentSave = (nextTitle: string, nextContent: string) => {
    dirtyRef.current = true;
    latestDraftRef.current = { title: nextTitle, content: nextContent };
    if (savedHideTimerRef.current) {
      window.clearTimeout(savedHideTimerRef.current);
      savedHideTimerRef.current = null;
    }
    setSaveState((prev) => (prev === "error" ? "error" : "saving"));
    scheduleRecoveryDraft(noteIdRef.current, nextTitle, nextContent);
    if (saveTimerRef.current) window.clearTimeout(saveTimerRef.current);
    const now = performance.now();
    typingSince.current ??= now;
    const delay = Math.min(420, Math.max(0, 2000 - (now - typingSince.current)));
    saveTimerRef.current = window.setTimeout(() => {
      typingSince.current = null;
      saveTimerRef.current = null;
      const draft = latestDraftRef.current;
      dirtyRef.current = false;
      void commitUpdate({ title: draft.title, content: draft.content });
    }, delay);
  };

  const applyHistoryResult = (res: UndoRedoResult) => {
    historyRef.current = res.nextState;
    syncHistoryMeta();
    const { title: nextTitle, content: nextContent, caret } = res.restored;
    setTitle(nextTitle);
    setContent(nextContent);
    scheduleContentSave(nextTitle, nextContent);

    if (caret.target === "title") {
      requestAnimationFrame(() => {
        const el = titleInputRef.current;
        if (!el) return;
        el.focus();
        const len = el.value.length;
        const start = Math.min(Math.max(0, caret.selectionStart), len);
        const end = Math.min(Math.max(start, caret.selectionEnd), len);
        el.setSelectionRange(start, end);
        lastTitleCaretRef.current = { start, end };
      });
    } else if (caret.mode === "edit") {
      if (modeRef.current !== "edit") {
        setMode("edit");
      }
      restoreSeqRef.current += 1;
      setCaretRestore({ caret, seq: restoreSeqRef.current });
    }
  };

  const handleUndo = () => {
    const res = applyUndo(historyRef.current);
    if (res) applyHistoryResult(res);
  };

  const handleRedo = () => {
    const res = applyRedo(historyRef.current);
    if (res) applyHistoryResult(res);
  };

  const handleEditorRecordChange = (
    prevContent: string,
    nextContent: string,
    kind: EditChangeKind,
    caretBefore: CaretSnapshot,
    caretAfter: CaretSnapshot
  ) => {
    const curTitle = latestDraftRef.current.title;
    recordHistoryStep(
      { title: curTitle, content: prevContent, caret: caretBefore },
      { title: curTitle, content: nextContent, caret: caretAfter },
      kind,
      caretAfter.mode
    );
    setContent(nextContent);
    scheduleContentSave(curTitle, nextContent);
  };

  const handleTitleChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const prevTitle = latestDraftRef.current.title;
    const nextTitle = e.target.value;
    const curContent = latestDraftRef.current.content;
    const nextStart = e.target.selectionStart ?? nextTitle.length;
    const nextEnd = e.target.selectionEnd ?? nextStart;
    recordHistoryStep(
      {
        title: prevTitle,
        content: curContent,
        caret: {
          mode: modeRef.current,
          target: "title",
          blockIndex: 0,
          selectionStart: lastTitleCaretRef.current.start,
          selectionEnd: lastTitleCaretRef.current.end,
        },
      },
      {
        title: nextTitle,
        content: curContent,
        caret: {
          mode: modeRef.current,
          target: "title",
          blockIndex: 0,
          selectionStart: nextStart,
          selectionEnd: nextEnd,
        },
      },
      "title",
      modeRef.current
    );
    lastTitleCaretRef.current = { start: nextStart, end: nextEnd };
    setTitle(nextTitle);
    scheduleContentSave(nextTitle, curContent);
  };

  // Close open popovers on Escape, support Ctrl+Z / Ctrl+Y / Ctrl+Shift+Z unified undo/redo,
  // and Ctrl++ / Ctrl+- font size zoom.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.isComposing || e.keyCode === 229) return;

      if (e.key === "Escape" && (showSkinPicker || showReminder || showRecoveryDrawer)) {
        setShowSkinPicker(false);
        setShowReminder(false);
        setShowRecoveryDrawer(false);
        return;
      }

      const targetEl = e.target instanceof HTMLElement ? e.target : null;
      const activeEl = document.activeElement instanceof HTMLElement ? document.activeElement : null;
      const insideThisNote =
        isStandaloneWindow ||
        Boolean(rootRef.current?.contains(targetEl)) ||
        Boolean(rootRef.current?.contains(activeEl));
      if (!insideThisNote) return;

      const modalLocked =
        note.collapsed ||
        (note.locked && !note.is_unlocked) ||
        showSkinPicker ||
        showReminder ||
        showRevisions ||
        showRecoveryDrawer ||
        lockModal !== null;

      if ((e.ctrlKey || e.metaKey) && !e.altKey && !modalLocked) {
        const keyLower = e.key.toLowerCase();
        const isUndoKey = keyLower === "z" && !e.shiftKey;
        const isRedoKey = (keyLower === "z" && e.shiftKey) || (keyLower === "y" && !e.shiftKey);
        if (isUndoKey || isRedoKey) {
          const isLocalInput =
            Boolean(targetEl?.closest('[data-bq-local-input="true"]')) ||
            (targetEl?.tagName === "INPUT" && targetEl.getAttribute("data-bq-note-title") !== "true");
          if (!isLocalInput) {
            e.preventDefault();
            if (isUndoKey) handleUndo();
            else handleRedo();
            return;
          }
        }
      }

      if ((e.ctrlKey || e.metaKey) && (e.key === "=" || e.key === "+")) {
        e.preventDefault();
        const next = Math.min(28, (note.font_size || 16) + 1);
        void commitUpdate({ font_size: next });
      } else if ((e.ctrlKey || e.metaKey) && e.key === "-") {
        e.preventDefault();
        const next = Math.max(12, (note.font_size || 16) - 1);
        void commitUpdate({ font_size: next });
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [
    showSkinPicker,
    showReminder,
    showRevisions,
    showRecoveryDrawer,
    lockModal,
    note.id,
    note.font_size,
    note.collapsed,
    note.locked,
    note.is_unlocked,
    isStandaloneWindow,
  ]);

  const handleRestoreRecoveryDraft = async (draft: RecoveryDraft) => {
    if (dirtyRef.current || saveQueue.pendingCount) throw new Error("当前便签还有修改，请先保存或另存草稿");
    const restored = await saveQueue.enqueue(() => api.updateNote({id:note.id,title:draft.title,content:draft.content},draft));
    if (noteIdRef.current !== note.id) return;
    const prevTitle = latestDraftRef.current.title;
    const prevContent = latestDraftRef.current.content;
    const caret: CaretSnapshot = {
      mode: modeRef.current,
      target: "body",
      blockIndex: 0,
      selectionStart: 0,
      selectionEnd: 0,
    };
    recordHistoryStep(
      { title: prevTitle, content: prevContent, caret },
      { title: draft.title, content: draft.content, caret },
      "restore",
      modeRef.current
    );
    setTitle(draft.title);
    setContent(draft.content);
    latestDraftRef.current = { title: draft.title, content: draft.content };
    dirtyRef.current = false;
    onUpdated(restored);
    setSaveError("");
    setSaveState("saved");
    setPendingRecoveryDraft(null);
    setShowRecoveryDrawer(false);
    showTransientNotice("已恢复未提交草稿");
  };

  const handleSaveRecoveryDraftAsCopy = async (_draft: RecoveryDraft) => {
    const copy = await api.saveRecoveryDraftAsCopy(note.id, true, _draft);
    setPendingRecoveryDraft(null);
    setShowRecoveryDrawer(false);
    showTransientNotice("已另存为副本，原便签未改动");
    if (!isTauriRuntime()) {
      onOpenLinkedNote?.(copy);
    }
  };

  const handleDiscardRecoveryDraft = async (_draft: RecoveryDraft) => {
    await api.clearRecoveryDraft(note.id, _draft);
    setPendingRecoveryDraft(null);
    setShowRecoveryDrawer(false);
  };

  const handleWheelOpacity = (e: React.WheelEvent) => {
    if (!e.ctrlKey) return;
    e.preventDefault();
    const delta = e.deltaY < 0 ? 0.05 : -0.05;
    const nextOpacity = Math.min(1, Math.max(0.3, Number((note.opacity + delta).toFixed(2))));
    void commitUpdate({ opacity: nextOpacity });
  };

  const {guide,drag} = useSnap(isStandaloneWindow && isTauriRuntime() && appearance?.snap!=="off" && note.edge_dock==="none");
  const handleHeaderMouseDown = async (e: React.MouseEvent) => {
    if (isStandaloneWindow && isTauriRuntime()) {
      if(e.button===0 && e.detail===1 && !(e.target as HTMLElement).closest("button,input,.bq-no-drag"))drag.current?.(e.altKey);
      await startWindowDragSafely(e);
    } else if (
      onStartDragPreview &&
      e.button === 0 &&
      !(e.target as HTMLElement | null)?.closest(".bq-no-drag, button, input")
    ) {
      onStartDragPreview(e);
    }
  };

  const handleToggleCollapse = () => {
    flushPendingSave();
    setShowSkinPicker(false);
    setShowReminder(false);
    void commitUpdate({ collapsed: !note.collapsed });
  };

  const handleCycleEdgeDock = async () => {
    const order = ["none", "top", "left", "right"];
    const next = order[(order.indexOf(note.edge_dock) + 1) % order.length];
    if (dockTimerRef.current) {
      window.clearTimeout(dockTimerRef.current);
      dockTimerRef.current = null;
    }
    setDockPeeking(false);
    await commitUpdate({ edge_dock: next });
    if (next !== "none") {
      try {
        await api.dockNoteWindow(note.id, next, false);
      } catch {
        // ignore dock failure
      }
    }
  };

  const handleMouseLeaveDock = () => {
    // Never auto-hide while the user has a popover/drawer open
    if (hasActiveOverlay || note.edge_dock === "none") return;
    if (dockTimerRef.current) window.clearTimeout(dockTimerRef.current);
    dockTimerRef.current = window.setTimeout(() => {
      dockTimerRef.current = null;
      setDockPeeking(true);
      void api.dockNoteWindow(note.id, note.edge_dock, true).catch(() => {});
    }, 250);
  };

  const handleMouseEnterDock = () => {
    if (dockTimerRef.current) {
      window.clearTimeout(dockTimerRef.current);
      dockTimerRef.current = null;
    }
    if (dockPeeking && note.edge_dock !== "none") {
      setDockPeeking(false);
      void api.dockNoteWindow(note.id, note.edge_dock, false).catch(() => {});
    }
  };

  const handleAddTag = async () => {
    const clean = tagDraft.trim().replace(/^#+/, "");
    if (!clean) {
      setShowTagInput(false);
      return;
    }
    if (!note.tags.includes(clean)) {
      await commitUpdate({ tags: [...note.tags, clean] });
    }
    setTagDraft("");
    setShowTagInput(false);
  };

  const handleRemoveTag = async (tag: string) => {
    await commitUpdate({ tags: note.tags.filter((t) => t !== tag) });
  };

  const handleSinkCompletedTodos = async () => {
    const sorted = sortCompletedTodosToBottom(content);
    if (sorted !== content) {
      const caret: CaretSnapshot = {
        mode: modeRef.current,
        target: "body",
        blockIndex: 0,
        selectionStart: 0,
        selectionEnd: 0,
      };
      recordHistoryStep(
        { title, content, caret },
        { title, content: sorted, caret },
        "todo",
        modeRef.current
      );
      setContent(sorted);
      scheduleContentSave(title, sorted);
      await flushPendingSave();
    }
  };

  const handleCopyMarkdown = async () => {
    try {
      const md = `# ${title}\n\n${content}`;
      await api.copyTextToClipboard(md);
      setCopiedMd(true);
      window.setTimeout(() => setCopiedMd(false), 1400);
    } catch (err) {
      console.error("Failed to copy markdown:", err);
    }
  };

  const handleExportPngCard = async () => {
    try {
      const dataUrl = renderNoteCardPngDataUrl(
        { ...note, title, content },
        pinSealText
      );
      await api.saveExportedCardPng(title || "bq-note", dataUrl);
      setExportedHint(isTauriRuntime() ? "已存至 ./data/exports/" : "长图已下载");
      window.setTimeout(() => setExportedHint(""), 2200);
    } catch (err) {
      console.error("Failed to export card:", err);
    }
  };

  const handleOpenWikiLink = async (targetTitle: string) => {
    try {
      const target = await api.openNoteByTitle(targetTitle);
      onOpenLinkedNote?.(target);
    } catch (err) {
      console.error("Failed to open wikilink:", err);
    }
  };

  const saveBeforeLeaving = async () => {
    if (imageTask.current) await imageTask.current;
    await flushPendingSave();
    await saveQueue.onIdle();
    return !dirtyRef.current && saveQueue.pendingCount === 0;
  };

  const handleClose = async () => {
    if (closing.current) return;
    closing.current = true;
    try {
      if (!(await saveBeforeLeaving())) return;
      if (isStandaloneWindow && isTauriRuntime()) await api.closeCurrentWindow();
      else onClosePreview?.();
    } finally {
      closing.current = false;
    }
  };

  useEffect(() => {
    if (!isStandaloneWindow || !isTauriRuntime()) return;
    let active = true;
    const off = getCurrentWindow().onCloseRequested((event) => {
      if (!active) return;
      event.preventDefault();
      void handleClose();
    });
    return () => {
      active = false;
      void off.then((fn) => fn());
    };
  }, [note.id, isStandaloneWindow]);

  const handleDelete = async () => {
    if (!(await saveBeforeLeaving())) return;
    try {
      await api.softDeleteNote(note.id);
      dirtyRef.current = false;
      onDeleted(note.id);
    } catch (err) {
      console.error("Failed to delete note:", err);
      // Restore the pending draft schedule if deletion failed so edits are not lost.
      if (dirtyRef.current)
        scheduleContentSave(latestDraftRef.current.title, latestDraftRef.current.content);
    }
  };

  return (
    <div
      ref={rootRef}
      className={`bq-skin bq-note flex h-full w-full flex-col ${reminderAlert ? "bq-reminder-alert" : ""}`}
      data-phase={view.phase} data-season={view.season}
      data-density={appearance?.density}
      data-skin={note.skin}
      data-paper={note.paper_color}
      data-ink-variant={note.ink_variant}
      data-ink-font={inkFontStyle}
      style={{
        opacity: note.opacity,
        pointerEvents: note.click_through && !isStandaloneWindow ? "none" : "auto",
      }}
      onWheel={handleWheelOpacity}
      onMouseLeave={handleMouseLeaveDock}
      onMouseEnter={handleMouseEnterDock}
    >
      {/* Pure vector lightweight skin atmosphere layers (zero GPU filters) */}
      {!note.collapsed&&((isCeladon&&note.celadon_watermark!=="none")||(isTibetSnow&&note.ink_watermark!=="none")||["jiangnan","bamboo","changan"].includes(note.skin))&&<Landscape skin={note.skin} {...view}/>}
      {!note.collapsed && isCeladon && (
        <CeladonSmokeDecorations
          tone={note.paper_color}
          watermark={note.celadon_watermark || "smoke"}
        />
      )}
      {!note.collapsed && isTibetSnow && (
        <TibetSnowDecorations
          variant={note.ink_variant}
          watermark={note.ink_watermark}
        />
      )}

      {guide&&<div aria-hidden="true" className="absolute inset-0 pointer-events-none z-50" style={{borderBlock:guide.includes("y")?"2px solid var(--bq-accent)":"",borderInline:guide.includes("x")?"2px solid var(--bq-accent)":""}}/>}
      {/* Custom Frameless Title Bar */}
      <header
        className="bq-drag-region relative z-20 flex h-[44px] shrink-0 cursor-move items-center justify-between gap-2 px-3"
        style={{
          background: "var(--bq-bg-header)",
          borderBottom: "1px solid var(--bq-border)",
        }}
        onMouseDown={handleHeaderMouseDown}
        onDoubleClick={(e) => {
          if (!(e.target as Element).closest(".bq-no-drag, button, input")) handleToggleCollapse();
        }}
      >
        <div className="flex min-w-0 flex-1 items-center gap-2">
          {note.pinned && pinSealText !== "钉" ? (
            <VermilionSeal
              char={pinSealText}
              title="已置顶（点击取消）"
              active={note.pinned}
              onClick={() => void commitUpdate({ pinned: !note.pinned })}
            />
          ) : (
            <button
              type="button"
              onClick={() => void commitUpdate({ pinned: !note.pinned })}
              title={note.pinned ? "取消置顶" : "置顶窗口"}
              className="bq-no-drag rounded p-1.5 transition hover:bg-black/10 cursor-pointer"
              style={{
                color: note.pinned ? "var(--bq-accent)" : "var(--bq-text-muted)",
              }}
            >
              <Pin size={15} className={note.pinned ? "fill-current" : ""} />
            </button>
          )}

          <input
            ref={titleInputRef}
            data-bq-note-title="true"
            type="text"
            value={title}
            onFocus={(e) => {
              lastTitleCaretRef.current = {
                start: e.currentTarget.selectionStart ?? e.currentTarget.value.length,
                end: e.currentTarget.selectionEnd ?? e.currentTarget.value.length,
              };
            }}
            onSelect={(e) => {
              lastTitleCaretRef.current = {
                start: e.currentTarget.selectionStart ?? 0,
                end: e.currentTarget.selectionEnd ?? 0,
              };
            }}
            onMouseUp={(e) => {
              lastTitleCaretRef.current = {
                start: e.currentTarget.selectionStart ?? 0,
                end: e.currentTarget.selectionEnd ?? 0,
              };
            }}
            onKeyUp={(e) => {
              lastTitleCaretRef.current = {
                start: e.currentTarget.selectionStart ?? 0,
                end: e.currentTarget.selectionEnd ?? 0,
              };
            }}
            onKeyDown={(e) => {
              lastTitleCaretRef.current = {
                start: e.currentTarget.selectionStart ?? 0,
                end: e.currentTarget.selectionEnd ?? 0,
              };
            }}
            onChange={handleTitleChange}
            className="bq-no-drag min-w-0 flex-1 truncate bg-transparent text-[15px] font-semibold outline-none"
            style={{
              color: "var(--bq-text)",
              fontFamily: "var(--bq-font-title)",
            }}
            placeholder="无标题便签"
          />

          {/* Collapsed Todo Progress Summary Pill */}
          {note.collapsed && todoStats.total > 0 && (
            <span
              className="shrink-0 rounded-full px-2 py-0.5 font-mono text-xs font-semibold"
              style={{
                background: "var(--bq-accent-soft)",
                color: "var(--bq-accent)",
              }}
              title="待办完成进度"
            >
              {todoStats.done}/{todoStats.total}
            </span>
          )}
        </div>

        {/* Compact Action Controls */}
        <div
          className="bq-no-drag flex shrink-0 items-center gap-0.5"
          onMouseDown={(e) => e.stopPropagation()}
        >
          <button
            type="button"
            onClick={() => setMode((m) => (m === "edit" ? "preview" : "edit"))}
            title={mode === "edit" ? "切换预览 / 勾选待办与双链" : "切换编辑源码（含格式与计算条）"}
            className="rounded p-1.5 opacity-80 transition hover:bg-black/10 hover:opacity-100 cursor-pointer"
          >
            {mode === "edit" ? <Eye size={15} /> : <Pencil size={15} />}
          </button>

          <button
            type="button"
            onClick={() => {
              setShowSkinPicker((v) => !v);
              setShowReminder(false);
            }}
            title="皮肤、分组、字号与透明度"
            className="rounded p-1.5 opacity-80 transition hover:bg-black/10 hover:opacity-100 cursor-pointer"
            style={showSkinPicker ? { color: "var(--bq-accent)", opacity: 1 } : undefined}
          >
            <Palette size={15} />
          </button>

          <button
            type="button"
            onClick={() => setShowPomodoro((v) => !v)}
            title="内嵌番茄钟 / 倒计时"
            className="rounded p-1.5 opacity-80 transition hover:bg-black/10 hover:opacity-100 cursor-pointer"
            style={showPomodoro ? { color: "var(--bq-accent)", opacity: 1 } : undefined}
          >
            <Timer size={15} />
          </button>

          <button
            type="button"
            onClick={() => {
              setShowReminder((v) => !v);
              setShowSkinPicker(false);
            }}
            title="定时提醒"
            className="rounded p-1.5 opacity-80 transition hover:bg-black/10 hover:opacity-100 cursor-pointer"
            style={reminder?.enabled ? { color: "var(--bq-accent)", opacity: 1 } : undefined}
          >
            <Bell size={15} />
          </button>

          <button
            type="button"
            onClick={handleToggleCollapse}
            title={note.collapsed ? "展开便签" : "卷帘折叠"}
            className="rounded p-1.5 opacity-80 transition hover:bg-black/10 hover:opacity-100 cursor-pointer"
          >
            {note.collapsed ? <ChevronDown size={15} /> : <ChevronUp size={15} />}
          </button>

          <button
            type="button"
            onClick={handleClose}
            title="关闭桌面窗口（保留在管理中心）"
            className="rounded p-1.5 opacity-75 transition hover:bg-black/10 hover:opacity-100 cursor-pointer"
          >
            <X size={15} />
          </button>
        </div>
      </header>

      {checkpointWarning && !note.locked && !note.collapsed && <div role="alert" className="relative z-20 bg-amber-100 text-amber-950 px-3 py-1 text-xs">恢复草稿写入失败，请先确认便签已保存再退出。</div>}
      {/* Persistent save failure banner: stays visible until a retry actually succeeds */}
      {saveError && !note.collapsed && (
        <div
          role="alert"
          data-bq-save-error="true"
          className="bq-no-drag relative z-20 flex items-center justify-between gap-2 bg-amber-100 px-3 py-1.5 text-xs text-amber-950"
        >
          <span className="min-w-0 flex-1">{saveError}</span>
          <button
            type="button"
            disabled={retryingSave}
            className="shrink-0 rounded bg-amber-900/10 px-2 py-0.5 font-medium underline hover:bg-amber-900/20 disabled:opacity-50 cursor-pointer"
            onClick={() => void retrySave()}
          >
            {retryingSave ? "重试中..." : "立即重试"}
          </button>
        </div>
      )}

      {/* Uncommitted recovery draft banner: only shown when an actual draft exists on non-encrypted notes */}
      {pendingRecoveryDraft && !note.locked && !note.collapsed && (
        <div
          role="status"
          data-bq-recovery-banner="note"
          className="bq-no-drag relative z-20 flex flex-wrap items-center justify-between gap-1.5 border-b px-3 py-1.5 text-[11px]"
          style={{
            borderColor: "var(--bq-border)",
            background: "var(--bq-accent-soft)",
            color: "var(--bq-text)",
          }}
        >
          <span className="flex min-w-0 items-center gap-1 font-medium">
            <FileDiff size={13} className="shrink-0" style={{ color: "var(--bq-accent)" }} />
            <span className="truncate">发现未提交草稿（原文件未覆盖）</span>
          </span>
          <div className="flex shrink-0 items-center gap-1.5">
            <button
              type="button"
              onClick={() => setShowRecoveryDrawer(true)}
              className="rounded px-2 py-0.5 font-medium text-white transition hover:opacity-90 cursor-pointer"
              style={{ background: "var(--bq-accent)" }}
            >
              对比 / 另存副本
            </button>
            <button
              type="button"
              onClick={() => void handleDiscardRecoveryDraft(pendingRecoveryDraft).catch(()=>showTransientNotice('草稿已变化或清理失败，请重新打开便签'))}
              className="rounded px-1.5 py-0.5 opacity-75 hover:bg-black/10 hover:opacity-100 cursor-pointer"
            >
              放弃
            </button>
          </div>
        </div>
      )}

      {recoveryNotice && !note.collapsed && (
        <div
          role="status"
          className="relative z-20 border-b px-3 py-1 text-[11px]"
          style={{
            borderColor: "var(--bq-border)",
            background: "var(--bq-accent-soft)",
            color: "var(--bq-accent)",
          }}
        >
          {recoveryNotice}
        </div>
      )}

      {/* Click-outside dismiss layer for popovers */}
      {(showSkinPicker || showReminder) && !note.collapsed && (
        <div
          className="bq-no-drag absolute inset-0 top-[44px] z-30 bg-black/5"
          onMouseDown={() => {
            setShowSkinPicker(false);
            setShowReminder(false);
          }}
        />
      )}

      {/* Skin + Workspace + Font Size + Opacity Popover */}
      {showSkinPicker && !note.collapsed && (
        <div
          className="bq-no-drag absolute top-[48px] right-2.5 z-40 max-h-[calc(100%-92px)] w-72 overflow-y-auto rounded-xl border p-3.5 shadow-xl"
          style={{
            background: "var(--bq-bg)",
            borderColor: "var(--bq-border)",
          }}
          onMouseDown={(e) => e.stopPropagation()}
        >
          <div className="mb-2.5 flex items-center justify-between text-sm font-semibold">
            <span>外观、字号与分组</span>
            <button
              type="button"
              onClick={() => setShowSkinPicker(false)}
              className="rounded p-1 opacity-70 hover:bg-black/10 hover:opacity-100 cursor-pointer"
              title="收起面板 (Esc)"
            >
              <X size={15} />
            </button>
          </div>

          <SkinPicker
            skin={note.skin}
            paperColor={note.paper_color}
            celadonWatermark={note.celadon_watermark || "smoke"}
            inkVariant={note.ink_variant}
            inkWatermark={note.ink_watermark}
            onChange={(patch) => void commitUpdate(patch)}
          />

          <div
            className="mt-3 space-y-2.5 border-t pt-3 text-[13px]"
            style={{ borderColor: "var(--bq-border)" }}
          >
            <div>
              <div className="mb-1.5 font-medium opacity-80">所属桌面分组</div>
              <div className="flex flex-wrap gap-1.5">
                {workspaces.map((ws) => (
                  <button
                    key={ws}
                    type="button"
                    onClick={() => void commitUpdate({ workspace: ws })}
                    className="rounded-md border px-2.5 py-1 text-xs transition cursor-pointer"
                    style={{
                      borderColor:
                        (note.workspace || "默认") === ws
                          ? "var(--bq-accent)"
                          : "var(--bq-border)",
                      background:
                        (note.workspace || "默认") === ws
                          ? "var(--bq-accent-soft)"
                          : "var(--bq-surface)",
                      color:
                        (note.workspace || "默认") === ws
                          ? "var(--bq-accent)"
                          : "var(--bq-text)",
                    }}
                  >
                    {ws}
                  </button>
                ))}
              </div>
            </div>

            <div>
              <div className="mb-1 flex items-center justify-between opacity-80">
                <span>正文清晰字号 (Ctrl+±)</span>
                <span className="font-mono font-semibold">{sliderFontSize}px</span>
              </div>
              <input
                type="range"
                min={13}
                max={28}
                value={sliderFontSize}
                onChange={(e) => {
                  const val = Number(e.target.value);
                  setSliderFontSize(val);
                  if (fontTimerRef.current) window.clearTimeout(fontTimerRef.current);
                  fontTimerRef.current = window.setTimeout(() => {
                    fontTimerRef.current = null;
                    void commitUpdate({ font_size: val });
                  }, 140);
                }}
                className="w-full accent-[var(--bq-accent)]"
              />
            </div>

            <div>
              <div className="mb-1 flex items-center justify-between opacity-80">
                <span>窗口透明度 (Ctrl+滚轮)</span>
                <span className="font-mono font-semibold">{sliderOpacity}%</span>
              </div>
              <input
                type="range"
                min={30}
                max={100}
                value={sliderOpacity}
                onChange={(e) => {
                  const val = Number(e.target.value);
                  setSliderOpacity(val);
                  if (opacityTimerRef.current) window.clearTimeout(opacityTimerRef.current);
                  opacityTimerRef.current = window.setTimeout(() => {
                    opacityTimerRef.current = null;
                    void commitUpdate({ opacity: val / 100 });
                  }, 140);
                }}
                className="w-full accent-[var(--bq-accent)]"
              />
            </div>
          </div>
        </div>
      )}

      {/* Reminder Popover */}
      {showReminder && !note.collapsed && (
        <ReminderPopover
          note={note}
          existing={reminder}
          onSaved={(rem) => onReminderSaved?.(rem)}
          onDeleted={(id) => onReminderDeleted?.(id)}
          onClose={() => setShowReminder(false)}
        />
      )}

      {/* Main Body */}
      {!note.collapsed && (
        <>
          {showPomodoro && (
            <PomodoroBar skin={note.skin} onClose={() => setShowPomodoro(false)} />
          )}

          {/* Compact Tags Strip */}
          {(note.tags.length > 0 || showTagInput) && (
            <div
              className="bq-no-drag relative z-10 flex flex-wrap items-center gap-1.5 px-4 pt-2 text-xs"
              style={{ color: "var(--bq-text-muted)" }}
            >
              {note.tags.map((tag) => (
                <span
                  key={tag}
                  className="inline-flex items-center gap-1 rounded-full px-2.5 py-0.5 text-xs"
                  style={{
                    background: "var(--bq-accent-soft)",
                    color: "var(--bq-accent)",
                  }}
                >
                  #{tag}
                  <button
                    type="button"
                    onClick={() => void handleRemoveTag(tag)}
                    className="opacity-65 hover:opacity-100 cursor-pointer"
                    title="移除标签"
                  >
                    ×
                  </button>
                </span>
              ))}
              {showTagInput && (
                <input
                  data-bq-local-input="true"
                  type="text"
                  value={tagDraft}
                  onChange={(e) => setTagDraft(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === "Enter") {
                      e.preventDefault();
                      void handleAddTag();
                    } else if (e.key === "Escape") {
                      setShowTagInput(false);
                      setTagDraft("");
                    }
                  }}
                  onBlur={() => void handleAddTag()}
                  autoFocus
                  placeholder="输入标签回车"
                  className="w-28 rounded-full border px-2.5 py-0.5 text-xs outline-none"
                  style={{
                    borderColor: "var(--bq-accent)",
                    background: "var(--bq-surface)",
                    color: "var(--bq-text)",
                  }}
                />
              )}
            </div>
          )}

          <div className="relative z-10 min-h-0 flex-1 overflow-hidden">
            <NoteEditor
              key={note.id}
              onImageTask={(task) => {
                imageTask.current = task;
                void task.finally(() => {
                  if (imageTask.current === task) imageTask.current = null;
                });
              }}
              content={content}
              skin={note.skin}
              fontSize={note.font_size || 16}
              mode={mode}
              allNoteTitles={allNoteTitles}
              caretRestore={caretRestore}
              canUndo={historyMeta.canUndo}
              canRedo={historyMeta.canRedo}
              onUndo={handleUndo}
              onRedo={handleRedo}
              onChange={(next) => {
                setContent(next);
                scheduleContentSave(latestDraftRef.current.title, next);
              }}
              onRecordChange={handleEditorRecordChange}
              onChangeFontSize={(sz) => void commitUpdate({ font_size: sz })}
              onOpenWikiLink={(t) => void handleOpenWikiLink(t)}
              onToggleMode={() => setMode((m) => (m === "edit" ? "preview" : "edit"))}
            />

            {/* Bottom-right save status badge (only visible during state changes; persistent on failure until retry succeeds) */}
            {saveError ? (
              <button
                type="button"
                data-bq-save-status="error"
                disabled={retryingSave}
                onClick={() => void retrySave()}
                title={saveError}
                className="bq-no-drag absolute right-2.5 bottom-2 z-20 rounded-full border px-2 py-0.5 text-[11px] font-medium shadow-sm transition hover:opacity-95 disabled:opacity-50 cursor-pointer"
                style={{
                  borderColor: "rgba(217, 119, 6, 0.45)",
                  background: "var(--bq-bg)",
                  color: "var(--bq-danger)",
                }}
              >
                {retryingSave ? "重试中..." : "保存失败 · 重试"}
              </button>
            ) : saveState === "saving" ? (
              <span
                data-bq-save-status="saving"
                className="pointer-events-none absolute right-2.5 bottom-2 z-20 rounded-full border px-2 py-0.5 text-[11px] opacity-80 shadow-xs"
                style={{
                  borderColor: "var(--bq-border)",
                  background: "var(--bq-bg)",
                  color: "var(--bq-text-muted)",
                }}
              >
                保存中
              </span>
            ) : saveState === "saved" ? (
              <span
                data-bq-save-status="saved"
                className="pointer-events-none absolute right-2.5 bottom-2 z-20 rounded-full border px-2 py-0.5 text-[11px] font-medium shadow-xs"
                style={{
                  borderColor: "var(--bq-border)",
                  background: "var(--bq-bg)",
                  color: "var(--bq-accent)",
                }}
              >
                已保存
              </span>
            ) : null}
          </div>

          {/* Slim Bottom Status & Power-User Bar */}
          <footer
            className="bq-no-drag relative z-10 flex items-center justify-between gap-1 overflow-hidden border-t px-2 py-1.5 text-[11px]"
            style={{
              borderColor: "var(--bq-border)",
              color: "var(--bq-text-muted)",
              background: "var(--bq-surface)",
            }}
          >
            <div className="flex shrink-0 items-center gap-1">
              <button
                type="button"
                onClick={() => void commitUpdate({ click_through: !note.click_through })}
                title="鼠标穿透模式（桌面贴纸，按 Alt+Shift+T 或托盘解除）"
                className="flex shrink-0 items-center gap-1 whitespace-nowrap rounded px-1.5 py-0.5 transition hover:bg-black/10 cursor-pointer"
                style={
                  note.click_through
                    ? { color: "var(--bq-accent)", background: "var(--bq-accent-soft)" }
                    : undefined
                }
              >
                <Ghost size={13} className="shrink-0" />
                <span>{note.click_through ? "穿透中" : "穿透"}</span>
              </button>

              <button
                type="button"
                onClick={() => void handleCycleEdgeDock()}
                title="点击切换窗口贴边自动隐藏（无 / 顶 / 左 / 右）"
                className="flex shrink-0 items-center gap-1 whitespace-nowrap rounded px-1.5 py-0.5 transition hover:bg-black/10 cursor-pointer"
                style={
                  note.edge_dock !== "none"
                    ? { color: "var(--bq-accent)", background: "var(--bq-accent-soft)" }
                    : undefined
                }
              >
                <PanelTop size={13} className="shrink-0" />
                <span>
                  {note.edge_dock === "none"
                    ? "贴边"
                    : note.edge_dock === "top"
                      ? "顶贴"
                      : note.edge_dock === "left"
                        ? "左贴"
                        : "右贴"}
                </span>
              </button>

              {/* Quick A- / A+ font size stepper available in both Preview & Edit modes */}
              <div
                className="flex shrink-0 items-center whitespace-nowrap rounded border px-0.5 font-mono text-[11px]"
                style={{ borderColor: "var(--bq-border)" }}
                title="快捷调整字号（也可按 Ctrl++ / Ctrl+-）"
              >
                <button
                  type="button"
                  onClick={() =>
                    void commitUpdate({
                      font_size: Math.max(12, (note.font_size || 16) - 1),
                    })
                  }
                  className="shrink-0 px-1 py-0.5 hover:bg-black/10 cursor-pointer"
                >
                  A-
                </button>
                <span className="px-1 opacity-75">{note.font_size || 16}</span>
                <button
                  type="button"
                  onClick={() =>
                    void commitUpdate({
                      font_size: Math.min(28, (note.font_size || 16) + 1),
                    })
                  }
                  className="shrink-0 px-1 py-0.5 hover:bg-black/10 cursor-pointer"
                >
                  A+
                </button>
              </div>

              {todoStats.total > 0 && (
                <button
                  type="button"
                  onClick={() => void handleSinkCompletedTodos()}
                  title="点击一键将已完成待办沉底"
                  className="flex shrink-0 items-center gap-0.5 whitespace-nowrap rounded px-1.5 py-0.5 font-mono text-[11px] transition hover:bg-black/10 cursor-pointer"
                  style={{
                    color:
                      todoStats.done === todoStats.total
                        ? "var(--bq-accent)"
                        : "var(--bq-text-muted)",
                  }}
                >
                  <ArrowDownWideNarrow size={12} className="shrink-0" />
                  {todoStats.done}/{todoStats.total}
                </button>
              )}
            </div>

            <div className="flex shrink-0 items-center gap-0.5">
              {exportedHint ? (
                <span className="px-1 text-xs" style={{ color: "var(--bq-accent)" }}>
                  {exportedHint}
                </span>
              ) : (
                <button
                  type="button"
                  onClick={() => void handleExportPngCard()}
                  title="一键导出高清皮肤长图 (PNG)"
                  className="rounded p-1 transition hover:bg-black/10 cursor-pointer"
                >
                  <ImageDown size={14} />
                </button>
              )}

              <button
                type="button"
                onClick={() => setShowTagInput(true)}
                title="添加 #标签"
                className="rounded p-1 transition hover:bg-black/10 cursor-pointer"
              >
                <Tag size={14} />
              </button>

              <button
                type="button"
                onClick={() => void handleCopyMarkdown()}
                title="一键复制 Markdown 全文"
                className="rounded p-1 transition hover:bg-black/10 cursor-pointer"
                style={copiedMd ? { color: "var(--bq-accent)" } : undefined}
              >
                {copiedMd ? <Check size={14} /> : <Copy size={14} />}
              </button>

              <button
                type="button"
                onClick={async () => {
                  if (await saveBeforeLeaving()) setShowRevisions(true);
                }}
                title="历史版本回溯"
                className="rounded p-1 transition hover:bg-black/10 cursor-pointer"
              >
                <History size={14} />
              </button>

              <button
                type="button"
                onClick={async () => {
                  if (!(await saveBeforeLeaving())) return;
                  if (!note.locked) {
                    setLockModal("set-lock");
                  } else if (note.is_unlocked) {
                    setLockModal("remove-lock");
                  }
                }}
                title={note.locked ? "管理加密锁" : "给此便签加密码锁"}
                className="rounded p-1 transition hover:bg-black/10 cursor-pointer"
                style={note.locked ? { color: "var(--bq-accent)" } : undefined}
              >
                {note.locked ? <Unlock size={14} /> : <Lock size={14} />}
              </button>

              <button
                type="button"
                onClick={() => void handleDelete()}
                title="移入回收站"
                className="rounded p-1 transition hover:bg-black/10 cursor-pointer"
                style={{ color: "var(--bq-danger)" }}
              >
                <Trash2 size={14} />
              </button>
            </div>
          </footer>
        </>
      )}

      {/* Uncommitted Draft Recovery Diff Drawer */}
      {showRecoveryDrawer && pendingRecoveryDraft && !note.locked && !note.collapsed && (
        <DraftRecoveryDrawer
          note={{ ...note, title, content }}
          draft={pendingRecoveryDraft}
          variant="drawer"
          onRestoreToCurrent={handleRestoreRecoveryDraft}
          onSaveAsCopy={handleSaveRecoveryDraftAsCopy}
          onDiscard={handleDiscardRecoveryDraft}
          onClose={() => setShowRecoveryDrawer(false)}
        />
      )}

      {/* Revision History Drawer */}
      {showRevisions && (
        <RevisionDrawer
          note={note}
          onRestored={(restored) => {
            const caret: CaretSnapshot = {
              mode: modeRef.current,
              target: "body",
              blockIndex: 0,
              selectionStart: 0,
              selectionEnd: 0,
            };
            recordHistoryStep(
              { title: latestDraftRef.current.title, content: latestDraftRef.current.content, caret },
              { title: restored.title, content: restored.content, caret },
              "restore",
              modeRef.current
            );
            if (saveTimerRef.current) {
              window.clearTimeout(saveTimerRef.current);
              saveTimerRef.current = null;
            }
            cancelPendingDraftCheckpoint();
            setPendingRecoveryDraft(null);
            dirtyRef.current = false;
            latestDraftRef.current = { title: restored.title, content: restored.content };
            setTitle(restored.title);
            setContent(restored.content);
            onUpdated(restored);
          }}
          onClose={() => setShowRevisions(false)}
        />
      )}

      {/* Encrypted Note Lock Screen */}
      {note.locked && !note.is_unlocked && !note.collapsed && (
        <LockOverlay
          note={note}
          mode="unlock"
          onSuccess={(unlocked) => onUpdated(unlocked)}
        />
      )}

      {/* Set / Remove Lock Dialog */}
      {lockModal && !note.collapsed && (
        <LockOverlay
          note={note}
          mode={lockModal}
          onSuccess={(updated) => {
            if (updated.locked) {
              cancelPendingDraftCheckpoint();
              setPendingRecoveryDraft(null);
              setShowRecoveryDrawer(false);
            }
            setLockModal(null);
            onUpdated(updated);
          }}
          onCancel={() => setLockModal(null)}
        />
      )}
    </div>
  );
};
