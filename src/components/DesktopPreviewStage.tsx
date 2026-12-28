import React, { useEffect, useMemo, useRef, useState } from "react";
import { EyeOff, Ghost, LayoutGrid, PanelRight, Plus, RotateCcw, Zap } from "lucide-react";
import { api } from "../lib/api";
import { AppConfig, Note, Reminder, SkinId } from "../types";
import { HubWindow } from "./HubWindow";
import { NoteWindow } from "./NoteWindow";
import { QuickCaptureBar } from "./QuickCaptureBar";

/**
 * Interactive multi-note Windows desktop simulation used ONLY when running in a standard web browser
 * (outside Tauri desktop runtime) so all 4 skins and v0.3.0 workflows can be previewed live.
 */
export const DesktopPreviewStage: React.FC = () => {
  const [notes, setNotes] = useState<Note[]>([]);
  const [reminders, setReminders] = useState<Reminder[]>([]);
  const [config, setConfig] = useState<AppConfig | null>(null);
  const [openNoteIds, setOpenNoteIds] = useState<string[]>([]);
  const [showHub, setShowHub] = useState(false);
  const [showQuickCapture, setShowQuickCapture] = useState(false);
  const [bossHidden, setBossHidden] = useState(false);
  const [zOrder, setZOrder] = useState<string[]>([]);

  const dragRef = useRef<{
    id: string;
    startX: number;
    startY: number;
    origX: number;
    origY: number;
  } | null>(null);

  const loadAll = async () => {
    const [list, rems, cfg] = await Promise.all([
      api.listNotes(false),
      api.listReminders(),
      api.getConfig(),
    ]);
    setNotes(list);
    setReminders(rems);
    setConfig(cfg);
    setOpenNoteIds((prev) =>
      prev.length > 0 ? prev : list.slice(0, 4).map((n) => n.id)
    );
    setZOrder((prev) => (prev.length > 0 ? prev : list.map((n) => n.id)));
  };

  useEffect(() => {
    void loadAll();
  }, []);

  useEffect(() => {
    const onMove = (e: MouseEvent) => {
      const drag = dragRef.current;
      if (!drag) return;
      const dx = e.clientX - drag.startX;
      const dy = e.clientY - drag.startY;
      setNotes((prev) =>
        prev.map((n) =>
          n.id === drag.id
            ? {
                ...n,
                bounds: {
                  ...n.bounds,
                  x: Math.max(8, drag.origX + dx),
                  y: Math.max(44, drag.origY + dy),
                },
              }
            : n
        )
      );
    };
    const onUp = () => {
      if (dragRef.current) {
        const id = dragRef.current.id;
        dragRef.current = null;
        setNotes((curr) => {
          const target = curr.find((n) => n.id === id);
          if (target) {
            void api.updateNote({ id: target.id, bounds: target.bounds });
          }
          return curr;
        });
      }
    };
    window.addEventListener("mousemove", onMove);
    window.addEventListener("mouseup", onUp);
    return () => {
      window.removeEventListener("mousemove", onMove);
      window.removeEventListener("mouseup", onUp);
    };
  }, []);

  const bringToFront = (id: string) => {
    setZOrder((prev) => [...prev.filter((x) => x !== id), id]);
  };

  const handleCreate = async (skin: SkinId) => {
    const created = await api.createNote({ skin });
    setNotes((prev) => [created, ...prev]);
    setOpenNoteIds((prev) => [...prev, created.id]);
    bringToFront(created.id);
  };

  const handleArrangePreview = () => {
    const gap = 16;
    const cardW = 335;
    const cardH = 340;
    const startX = Math.max(16, window.innerWidth - cardW - gap);
    let idx = 0;
    setNotes((prev) =>
      prev.map((n) => {
        if (!openNoteIds.includes(n.id)) return n;
        const perCol = Math.max(1, Math.floor((window.innerHeight - 64) / (cardH + gap)));
        const col = Math.floor(idx / perCol);
        const row = idx % perCol;
        idx++;
        return {
          ...n,
          bounds: {
            x: Math.max(16, startX - col * (cardW + gap)),
            y: 52 + row * (cardH + gap),
            w: cardW,
            h: cardH,
          },
        };
      })
    );
  };

  const allNoteTitles = useMemo(() => notes.map((n) => n.title), [notes]);
  const visibleNotes = notes.filter((n) => openNoteIds.includes(n.id));

  return (
    <div
      className="relative h-screen w-screen overflow-hidden select-none"
      style={{
        background:
          "radial-gradient(circle at 20% 20%, #2a3342 0%, #171c26 55%, #0f131a 100%)",
      }}
    >
      {/* Simulated Windows Taskbar / Top Preview Bar */}
      <div className="relative z-50 flex h-10 items-center justify-between border-b border-white/10 bg-black/45 px-4 text-xs text-white/90 backdrop-blur-md">
        <div className="flex items-center gap-2.5">
          <span className="rounded bg-[#1d7569] px-1.5 py-0.5 font-serif font-bold text-[#f5fbf8]">
            {config?.seal_char || "笺"}
          </span>
          <span className="font-semibold">BQ v0.3.4 便携便签 · 桌面预览工作台</span>
        </div>

        <div className="flex items-center gap-1.5">
          <button
            type="button"
            onClick={() => setShowQuickCapture(true)}
            className="flex items-center gap-1 rounded-md bg-white/15 px-2.5 py-1 text-[11px] hover:bg-white/25 cursor-pointer"
          >
            <Zap size={12} />
            快速捕获
          </button>
          <button
            type="button"
            onClick={() => void handleCreate("classic-paper")}
            className="flex items-center gap-1 rounded-md bg-[#1f766a] px-2.5 py-1 text-[11px] font-medium text-white hover:bg-[#258a7c] cursor-pointer"
          >
            <Plus size={12} />
            青瓦炊烟
          </button>
          <button
            type="button"
            onClick={() => void handleCreate("tibet-snow")}
            className="flex items-center gap-1 rounded-md bg-[#14729e] px-2.5 py-1 text-[11px] font-medium text-white hover:bg-[#1a87b8] cursor-pointer"
          >
            <Plus size={12} />
            雪域圣山
          </button>
          <button
            type="button"
            onClick={handleArrangePreview}
            className="flex items-center gap-1 rounded-md bg-white/10 px-2 py-1 text-[11px] hover:bg-white/20 cursor-pointer"
            title="一键靠右整齐平铺"
          >
            <PanelRight size={12} />
            整理
          </button>
          <button
            type="button"
            onClick={async () => {
              await api.unlockClickThroughAll();
              await loadAll();
            }}
            className="flex items-center gap-1 rounded-md bg-white/10 px-2 py-1 text-[11px] hover:bg-white/20 cursor-pointer"
            title="解除所有便签的鼠标穿透"
          >
            <Ghost size={12} />
            解除穿透
          </button>
          <button
            type="button"
            onClick={() => setBossHidden((v) => !v)}
            className="flex items-center gap-1 rounded-md bg-white/10 px-2 py-1 text-[11px] hover:bg-white/20 cursor-pointer"
          >
            <EyeOff size={12} />
            {bossHidden ? "恢复" : "老板键"}
          </button>
          <button
            type="button"
            onClick={() => setShowHub((v) => !v)}
            className="flex items-center gap-1 rounded-md bg-white/15 px-2.5 py-1 text-[11px] font-medium hover:bg-white/25 cursor-pointer"
          >
            <LayoutGrid size={12} />
            {showHub ? "桌面便签" : "管理中心"}
          </button>
        </div>
      </div>

      {/* Boss-Key Hidden State */}
      {bossHidden ? (
        <div className="flex h-[calc(100vh-40px)] flex-col items-center justify-center gap-3 text-white/75">
          <p className="text-sm">老板键已激活 —— 所有桌面便签与管理中心已瞬间隐藏</p>
          <button
            type="button"
            onClick={() => setBossHidden(false)}
            className="flex items-center gap-1.5 rounded-lg bg-[#b83b2e] px-4 py-2 text-xs font-medium text-white cursor-pointer"
          >
            <RotateCcw size={13} />
            恢复所有便签窗口
          </button>
        </div>
      ) : showHub ? (
        <div className="mx-auto h-[calc(100vh-56px)] max-w-6xl p-4">
          <HubWindow
            onOpenNoteInPreview={(note) => {
              setShowHub(false);
              setOpenNoteIds((prev) =>
                prev.includes(note.id) ? prev : [...prev, note.id]
              );
              bringToFront(note.id);
              void loadAll();
            }}
            onSwitchToDesktopStage={() => {
              setShowHub(false);
              void loadAll();
            }}
            onOpenQuickCapturePreview={() => setShowQuickCapture(true)}
          />
        </div>
      ) : (
        <div className="relative h-[calc(100vh-40px)] w-full">
          {visibleNotes.map((note) => {
            const zIndex = 10 + zOrder.indexOf(note.id);
            const rem = reminders.find((r) => r.note_id === note.id && r.enabled);
            return (
              <div
                key={note.id}
                onMouseDown={() => bringToFront(note.id)}
                style={{
                  position: "absolute",
                  left: note.bounds.x,
                  top: note.bounds.y - 40,
                  width: note.bounds.w,
                  height: note.collapsed ? 42 : note.bounds.h,
                  zIndex,
                  transition: "height 0.18s ease",
                }}
              >
                <NoteWindow
                  note={note}
                  inkFontStyle={config?.ink_font_style}
                  sealChar={config?.seal_char}
                  workspaces={config?.workspaces}
                  allNoteTitles={allNoteTitles}
                  reminder={rem}
                  onUpdated={(updated) => {
                    setNotes((prev) =>
                      prev.map((n) => (n.id === updated.id ? updated : n))
                    );
                  }}
                  onDeleted={(id) => {
                    setNotes((prev) => prev.filter((n) => n.id !== id));
                    setOpenNoteIds((prev) => prev.filter((x) => x !== id));
                  }}
                  onOpenLinkedNote={(target) => {
                    setNotes((prev) =>
                      prev.some((n) => n.id === target.id) ? prev : [target, ...prev]
                    );
                    setOpenNoteIds((prev) =>
                      prev.includes(target.id) ? prev : [...prev, target.id]
                    );
                    bringToFront(target.id);
                  }}
                  onReminderSaved={(saved) =>
                    setReminders((prev) => [
                      ...prev.filter((r) => r.id !== saved.id),
                      saved,
                    ])
                  }
                  onReminderDeleted={(id) =>
                    setReminders((prev) => prev.filter((r) => r.id !== id))
                  }
                  onClosePreview={() =>
                    setOpenNoteIds((prev) => prev.filter((x) => x !== note.id))
                  }
                  onStartDragPreview={(e) => {
                    dragRef.current = {
                      id: note.id,
                      startX: e.clientX,
                      startY: e.clientY,
                      origX: note.bounds.x,
                      origY: note.bounds.y,
                    };
                  }}
                />
              </div>
            );
          })}
        </div>
      )}

      {/* Spotlight Quick Capture Modal in Preview Mode */}
      {showQuickCapture && (
        <div
          className="fixed inset-0 z-[70] flex items-start justify-center bg-black/45 pt-24 backdrop-blur-xs"
          onMouseDown={(e) => {
            if (e.target === e.currentTarget) setShowQuickCapture(false);
          }}
        >
          <div className="h-32 w-[560px] max-w-[92vw]">
            <QuickCaptureBar
              onCaptured={(note) => {
                setShowQuickCapture(false);
                void loadAll().then(() => {
                  setOpenNoteIds((prev) =>
                    prev.includes(note.id) ? prev : [...prev, note.id]
                  );
                  bringToFront(note.id);
                });
              }}
              onClose={() => setShowQuickCapture(false)}
            />
          </div>
        </div>
      )}
    </div>
  );
};
