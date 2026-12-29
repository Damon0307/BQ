import React, { useEffect, useState } from "react";
import { listen } from "@tauri-apps/api/event";
import { X } from "lucide-react";
import { api, isTauriRuntime } from "./lib/api";
import { startWindowDragSafely } from "./lib/window";
import { AppConfig, ClipboardItem, Note, Reminder } from "./types";
import { CaptureOverlay } from "./components/CaptureOverlay";
import { ClipboardPanel } from "./components/ClipboardPanel";
import { DesktopPreviewStage } from "./components/DesktopPreviewStage";
import { HubWindow } from "./components/HubWindow";
import { NoteWindow } from "./components/NoteWindow";
import { PinImageWindow } from "./components/PinImageWindow";
import { QuickCaptureBar } from "./components/QuickCaptureBar";

function isEditableOrSelectable(target: EventTarget | null): boolean {
  const el = target instanceof HTMLElement ? target : null;
  return Boolean(
    el?.closest('input, textarea, [contenteditable="true"], .bq-selectable')
  );
}

const StandaloneNoteView: React.FC<{ noteId: string }> = ({ noteId }) => {
  const [note, setNote] = useState<Note | null>(null);
  const [config, setConfig] = useState<AppConfig | null>(null);
  const [allTitles, setAllTitles] = useState<string[]>([]);
  const [reminder, setReminder] = useState<Reminder | null>(null);
  const [alerting, setAlerting] = useState(false);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    setLoadError(null);
    void Promise.all([
      api.getNote(noteId),
      api.getConfig(),
      api.listReminders(),
      api.listNotes(false),
    ])
      .then(([n, cfg, rems, allNotes]) => {
        if (cancelled) return;
        setNote(n);
        if (!n) {
          setLoadError("未找到该便签（可能已被删除或移动）。");
        }
        setConfig(cfg);
        setAllTitles(allNotes.map((item) => item.title));
        setReminder(rems.find((r) => r.note_id === noteId && r.enabled) ?? null);
      })
      .catch((err) => {
        if (cancelled) return;
        setLoadError(err instanceof Error ? err.message : "加载便签失败");
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [noteId]);

  useEffect(() => {
    if (!isTauriRuntime()) return;
    let cancelled = false;
    let unsubs: (() => void)[] = [];
    void Promise.all([
      listen<Note>("bq://note-updated", (ev) => {
        if (ev.payload.id === noteId) setNote(ev.payload);
      }),
      listen("bq://notes-changed", () => {
        void api
          .listNotes(false)
          .then((list) => {
            if (!cancelled) setAllTitles(list.map((i) => i.title));
          })
          .catch(() => {});
      }),
      listen<AppConfig>("bq://config-changed", (ev) => {
        setConfig(ev.payload);
      }),
      listen<Reminder>("bq://reminder-fired", (ev) => {
        if (ev.payload.note_id === noteId) {
          setAlerting(true);
          window.setTimeout(() => setAlerting(false), 12000);
        }
      }),
    ]).then((list) => {
      if (cancelled) {
        list.forEach((u) => u());
      } else {
        unsubs = list;
      }
    });
    return () => {
      cancelled = true;
      unsubs.forEach((u) => u());
    };
  }, [noteId]);

  if (loading || !note) {
    return (
      <div className="h-screen w-screen p-0.5">
        <div
          className="bq-skin flex h-full w-full flex-col overflow-hidden"
          data-skin={config?.default_skin ?? "classic-paper"}
          data-paper={config?.default_paper_color ?? "celadon"}
          data-ink-variant={config?.default_ink_variant ?? "glacier"}
        >
          <header
            className="bq-drag-region flex h-11 shrink-0 cursor-move items-center justify-between border-b px-3 text-sm font-semibold"
            style={{
              background: "var(--bq-bg-header)",
              borderColor: "var(--bq-border)",
              color: "var(--bq-text)",
            }}
            onMouseDown={(e) => void startWindowDragSafely(e)}
          >
            <span className="truncate">{loading ? "正在加载便签..." : "便签不可用"}</span>
            <button
              type="button"
              onMouseDown={(e) => e.stopPropagation()}
              onClick={() => void api.closeCurrentWindow()}
              title="关闭窗口"
              className="bq-no-drag cursor-pointer rounded p-1.5 opacity-80 transition hover:bg-black/10 hover:opacity-100"
            >
              <X size={15} />
            </button>
          </header>
          <div className="flex flex-1 flex-col items-center justify-center gap-3 p-4 text-center text-xs">
            <div className="opacity-75">
              {loading ? "正在读取本地便签内容..." : loadError || "未能加载该便签"}
            </div>
            <button
              type="button"
              onClick={() => void api.closeCurrentWindow()}
              className="bq-no-drag cursor-pointer rounded-lg border px-3.5 py-1.5 text-xs font-medium transition hover:bg-black/10"
              style={{
                borderColor: "var(--bq-border)",
                background: "var(--bq-surface)",
                color: "var(--bq-text)",
              }}
            >
              关闭窗口
            </button>
          </div>
        </div>
      </div>
    );
  }

  return (
    <div className="h-screen w-screen p-0.5">
      <NoteWindow
        note={note}
        appearance={config?.appearance}
        inkFontStyle={config?.ink_font_style}
        sealChar={config?.seal_char}
        workspaces={config?.workspaces}
        allNoteTitles={allTitles}
        reminder={reminder}
        reminderAlert={alerting}
        isStandaloneWindow
        onUpdated={setNote}
        onDeleted={() => {
          void api.closeCurrentWindow();
        }}
        onReminderSaved={setReminder}
        onReminderDeleted={() => setReminder(null)}
      />
    </div>
  );
};

const StandaloneClipboardView: React.FC = () => {
  const [items, setItems] = useState<ClipboardItem[]>([]);
  const [config, setConfig] = useState<AppConfig | null>(null);

  const refresh = async () => {
    try {
      const [list, cfg] = await Promise.all([api.listClipboard(), api.getConfig()]);
      setItems(list);
      setConfig(cfg);
    } catch {
      // ignore transient IPC error
    }
  };

  useEffect(() => {
    void refresh();
  }, []);

  return (
    <div
      className="bq-skin flex h-screen w-screen flex-col"
      data-skin={config?.default_skin ?? "classic-paper"}
      data-paper={config?.default_paper_color ?? "celadon"}
      data-ink-variant={config?.default_ink_variant ?? "glacier"}
    >
      <header
        className="bq-drag-region flex h-10 shrink-0 cursor-move items-center justify-between border-b px-3 text-xs font-semibold"
        style={{
          background: "var(--bq-bg-header)",
          borderColor: "var(--bq-border)",
        }}
        onMouseDown={(e) => void startWindowDragSafely(e)}
      >
        <span>BQ 剪贴板历史 · 一键转桌面便签</span>
        <button
          type="button"
          onMouseDown={(e) => e.stopPropagation()}
          onClick={() => void api.closeCurrentWindow()}
          className="bq-no-drag cursor-pointer rounded p-1 hover:bg-black/10"
        >
          <X size={14} />
        </button>
      </header>
      <div className="min-h-0 flex-1 p-3">
        <ClipboardPanel
          items={items}
          onRefresh={() => void refresh()}
          onConvertedToNote={() => {
            void api.closeCurrentWindow();
          }}
        />
      </div>
    </div>
  );
};

export const App: React.FC = () => {
  const [hash, setHash] = useState(() => window.location.hash || "");

  useEffect(() => {
    const onHash = () => setHash(window.location.hash || "");
    window.addEventListener("hashchange", onHash);
    return () => window.removeEventListener("hashchange", onHash);
  }, []);

  // Prevent browser context menu and accidental Ctrl+A / F5 / Ctrl+R / Ctrl+P on UI chrome
  useEffect(() => {
    const onContextMenu = (e: MouseEvent) => {
      if (!isEditableOrSelectable(e.target)) {
        e.preventDefault();
      }
    };
    const onKeyDown = (e: KeyboardEvent) => {
      const key = e.key.toLowerCase();
      if (e.key === "F5") {
        e.preventDefault();
        return;
      }
      if ((e.ctrlKey || e.metaKey) && (key === "r" || key === "p")) {
        e.preventDefault();
        return;
      }
      if ((e.ctrlKey || e.metaKey) && key === "a") {
        if (!isEditableOrSelectable(document.activeElement) && !isEditableOrSelectable(e.target)) {
          e.preventDefault();
        }
      }
    };
    window.addEventListener("contextmenu", onContextMenu);
    window.addEventListener("keydown", onKeyDown);
    return () => {
      window.removeEventListener("contextmenu", onContextMenu);
      window.removeEventListener("keydown", onKeyDown);
    };
  }, []);

  // Load custom fonts and apply global UI typography scale across every window
  useEffect(() => {
    let cancelled = false;
    const applyScale = (scale?: string) => {
      document.documentElement.dataset.uiScale = scale || "comfortable";
    };
    void api
      .getConfig()
      .then((cfg) => {
        if (cancelled) return;
        applyScale(cfg.ui_scale);
        cfg.custom_fonts.forEach((f) => {
          try {
            const face = new FontFace(f.family, `url("${f.path}")`);
            void face.load().then((loaded) => document.fonts.add(loaded));
          } catch {
            // ignore invalid font
          }
        });
      })
      .catch(() => {});
    if (!isTauriRuntime()) {
      return () => {
        cancelled = true;
      };
    }
    let unsub: (() => void) | undefined;
    void listen<AppConfig>("bq://config-changed", (ev) => {
      applyScale(ev.payload.ui_scale);
    }).then((u) => {
      if (cancelled) {
        u();
      } else {
        unsub = u;
      }
    });
    return () => {
      cancelled = true;
      unsub?.();
    };
  }, []);

  if (hash === "#break-reminder") {
    return <section className="h-screen border border-[#a8c5bb] bg-[#f2faf7] px-5 py-4 text-[#173f38]">
      <header className="flex items-center justify-between text-xs">
        <strong>BQ · 喝水活动提醒</strong>
        <button aria-label="关闭提醒" className="cursor-pointer rounded p-1 hover:bg-black/10"
          onClick={() => void api.closeCurrentWindow()}><X size={16}/></button>
      </header>
      <p className="mt-2 text-sm leading-6">喝口水，起身走一走，放松一下肩颈。</p>
    </section>;
  }

  if (hash.startsWith("#note/")) {
    const id = hash.slice("#note/".length);
    return <StandaloneNoteView noteId={id} />;
  }

  if (hash === "#quick-capture") {
    return (
      <div className="h-screen w-screen p-0.5">
        <QuickCaptureBar />
      </div>
    );
  }

  if (hash.startsWith("#pin-image")) {
    const qs = new URLSearchParams(hash.split("?")[1] ?? "");
    const asset = qs.get("asset") ?? "";
    return <PinImageWindow assetRef={asset} />;
  }

  if (hash === "#capture") {
    return <CaptureOverlay />;
  }

  if (hash === "#clipboard") {
    return <StandaloneClipboardView />;
  }

  if (hash === "#hub" || isTauriRuntime()) {
    return (
      <div className="h-screen w-screen">
        <HubWindow />
      </div>
    );
  }

  return <DesktopPreviewStage />;
};

export default App;
