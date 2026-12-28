import React, { useEffect, useState } from "react";
import { listen } from "@tauri-apps/api/event";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { X } from "lucide-react";
import { api, isTauriRuntime } from "./lib/api";
import { AppConfig, ClipboardItem, Note, Reminder } from "./types";
import { CaptureOverlay } from "./components/CaptureOverlay";
import { ClipboardPanel } from "./components/ClipboardPanel";
import { DesktopPreviewStage } from "./components/DesktopPreviewStage";
import { HubWindow } from "./components/HubWindow";
import { NoteWindow } from "./components/NoteWindow";
import { PinImageWindow } from "./components/PinImageWindow";
import { QuickCaptureBar } from "./components/QuickCaptureBar";

const StandaloneNoteView: React.FC<{ noteId: string }> = ({ noteId }) => {
  const [note, setNote] = useState<Note | null>(null);
  const [config, setConfig] = useState<AppConfig | null>(null);
  const [allTitles, setAllTitles] = useState<string[]>([]);
  const [reminder, setReminder] = useState<Reminder | null>(null);
  const [alerting, setAlerting] = useState(false);

  const load = async () => {
    const [n, cfg, rems, allNotes] = await Promise.all([
      api.getNote(noteId),
      api.getConfig(),
      api.listReminders(),
      api.listNotes(false),
    ]);
    setNote(n);
    setConfig(cfg);
    setAllTitles(allNotes.map((item) => item.title));
    setReminder(rems.find((r) => r.note_id === noteId && r.enabled) ?? null);
  };

  useEffect(() => {
    void load();
  }, [noteId]);

  useEffect(() => {
    if (!isTauriRuntime()) return;
    let unsubs: (() => void)[] = [];
    void Promise.all([
      listen<Note>("bq://note-updated", (ev) => {
        if (ev.payload.id === noteId) setNote(ev.payload);
      }),
      listen("bq://notes-changed", () => {
        void api.listNotes(false).then((list) => setAllTitles(list.map((i) => i.title)));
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
      unsubs = list;
    });
    return () => unsubs.forEach((u) => u());
  }, [noteId]);

  if (!note) {
    return (
      <div className="flex h-screen w-screen items-center justify-center text-xs opacity-60">
        正在加载便签...
      </div>
    );
  }

  return (
    <div className="h-screen w-screen p-0.5">
      <NoteWindow
        note={note}
        inkFontStyle={config?.ink_font_style}
        sealChar={config?.seal_char}
        workspaces={config?.workspaces}
        allNoteTitles={allTitles}
        reminder={reminder}
        reminderAlert={alerting}
        isStandaloneWindow
        onUpdated={setNote}
        onDeleted={() => {
          if (isTauriRuntime()) {
            void getCurrentWindow().close();
          }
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
    const [list, cfg] = await Promise.all([api.listClipboard(), api.getConfig()]);
    setItems(list);
    setConfig(cfg);
  };

  useEffect(() => {
    void refresh();
  }, []);

  return (
    <div
      className="bq-skin flex h-screen w-screen flex-col"
      data-skin={config?.default_skin ?? "classic-paper"}
      data-paper={config?.default_paper_color ?? "celadon"}
      data-ink-variant={config?.default_ink_variant ?? "day"}
    >
      <header
        className="bq-drag-region flex h-10 shrink-0 items-center justify-between border-b px-3 text-xs font-semibold"
        style={{
          background: "var(--bq-bg-header)",
          borderColor: "var(--bq-border)",
        }}
        onMouseDown={async (e) => {
          if ((e.target as HTMLElement).closest(".bq-no-drag")) return;
          if (isTauriRuntime()) await getCurrentWindow().startDragging();
        }}
      >
        <span>BQ 剪贴板历史 · 一键转桌面便签</span>
        <button
          type="button"
          onClick={() => isTauriRuntime() && void getCurrentWindow().hide()}
          className="bq-no-drag rounded p-1 hover:bg-black/10 cursor-pointer"
        >
          <X size={14} />
        </button>
      </header>
      <div className="min-h-0 flex-1 p-3">
        <ClipboardPanel
          items={items}
          onRefresh={() => void refresh()}
          onConvertedToNote={() => {
            if (isTauriRuntime()) void getCurrentWindow().hide();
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

  // Load custom fonts and apply global UI typography scale across every window
  useEffect(() => {
    if (window.location.hash.startsWith("#market-alert?")) return;
    const applyScale = (scale?: string) => {
      document.documentElement.dataset.uiScale = scale || "comfortable";
    };
    void api.getConfig().then((cfg) => {
      applyScale(cfg.ui_scale);
      cfg.custom_fonts.forEach((f) => {
        try {
          const face = new FontFace(f.family, `url("${f.path}")`);
          void face.load().then((loaded) => document.fonts.add(loaded));
        } catch {
          // ignore invalid font
        }
      });
    });
    if (!isTauriRuntime()) return;
    let unsub: (() => void) | undefined;
    void listen<AppConfig>("bq://config-changed", (ev) => {
      applyScale(ev.payload.ui_scale);
    }).then((u) => {
      unsub = u;
    });
    return () => unsub?.();
  }, []);

  if (hash.startsWith("#market-alert?")) {
    const message = new URLSearchParams(hash.slice(hash.indexOf("?")+1)).get("text");
    return <section role="alert" className="flex h-screen flex-col gap-2 border border-teal-800 bg-[#f4faf7] p-4 text-[#173f37]">
      <div className="flex items-center justify-between text-xs">
        <strong>BQ · 到价提醒</strong>
        <button className="cursor-pointer" aria-label="关闭提醒" onClick={() => void getCurrentWindow().close()}><X size={16}/></button>
      </div>
      <div className="overflow-y-auto break-words text-sm font-medium tabular-nums">{message}</div>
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
