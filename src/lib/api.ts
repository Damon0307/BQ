import { invoke } from "@tauri-apps/api/core";
import { getCurrentWindow } from "@tauri-apps/api/window";
import {
  AppConfig,
  BackupInfo,
  ClipboardItem,
  Note,
  NoteRevision,
  NoteUpdatePayload,
  Reminder,
  ScreenCaptureResult,
  SkinId,
  TodoItem,
} from "../types";
import { extractTodosClient, toggleTodoLineClient } from "./markdown";

export function isTauriRuntime(): boolean {
  return typeof window !== "undefined" && "__TAURI_INTERNALS__" in window;
}

// ---- Browser Demo / Fallback Storage (for UI preview outside Windows Tauri) ----
const MOCK_STORAGE_KEY = "bq_portable_preview_v1";

interface MockState {
  notes: Note[];
  revisions: NoteRevision[];
  reminders: Reminder[];
  clipboard: ClipboardItem[];
  backups: BackupInfo[];
  passwords: Record<string, string>;
  assets: Record<string, string>;
  config: AppConfig;
}

function createInitialMockState(): MockState {
  const now = new Date().toISOString();
  const n1Id = "celadon-welcome-01";
  const n2Id = "tea-todo-02";
  const n3Id = "dark-shortcut-03";
  const n4Id = "minimal-design-04";

  const notes: Note[] = [
    {
      id: n1Id,
      title: "青瓦炊烟 · 欢迎使用 BQ",
      content:
        "> 远山淡影，炊烟袅袅，清透青色护眼又清晰。\n\n- [ ] 切换 **青瓦炊烟** 的「青烟 / 竹青 / 远黛 / 晨雾 / 浅麦」与炊烟、小桥、稻风意象\n- [ ] 双击标题栏「卷帘折叠」，或按住 `Ctrl + 滚轮` 调透明度\n- [ ] 点击右上角 **印章「钉」** 置顶，或开启「鼠标穿透」当桌面贴纸\n- [x] 所有数据存放于同级 `./data/` 目录，U 盘拷走即带走",
      skin: "classic-paper",
      paper_color: "celadon",
      celadon_watermark: "smoke",
      ink_variant: "day",
      ink_watermark: "none",
      workspace: "默认",
      tags: ["欢迎", "青瓦炊烟"],
      pinned: false,
      locked: false,
      is_unlocked: true,
      collapsed: false,
      click_through: false,
      edge_dock: "none",
      opacity: 0.98,
      font_size: 16,
      bounds: { x: 40, y: 54, w: 380, h: 390 },
      archived: false,
      deleted: false,
      file_path: "./data/notes/青瓦炊烟-celadon01.md",
      created_at: now,
      updated_at: now,
    },
    {
      id: n2Id,
      title: "雪域圣山 · 今日待办",
      content:
        "> 圣湖如镜，雪峰晴空，把今天最重要的事理清。\n\n- [ ] 体验 **雪域圣山** 的「圣湖晴雪 / 日照金山 / 雪夜星河」与南迦雪峰、圣湖倒影、经幡山口意象\n- [ ] 行内算式示例：= (128 * 3 + 45) / 2\n- [ ] 双链跳转试试：[[青瓦炊烟 · 欢迎使用 BQ]]\n- [x] 支持双向勾选回写本地 `.md` 文件",
      skin: "tibet-snow",
      paper_color: "celadon",
      celadon_watermark: "none",
      ink_variant: "glacier",
      ink_watermark: "peaks",
      workspace: "工作",
      tags: ["待办", "雪山"],
      pinned: false,
      locked: false,
      is_unlocked: true,
      collapsed: false,
      click_through: false,
      edge_dock: "none",
      opacity: 0.98,
      font_size: 16,
      bounds: { x: 416, y: 66, w: 365, h: 385 },
      archived: false,
      deleted: false,
      file_path: "./data/notes/雪域圣山-snow02.md",
      created_at: now,
      updated_at: now,
    },
    {
      id: n3Id,
      title: "快捷键与隐私锁",
      content:
        "```text\nAlt+Shift+Space 全局快速捕获条（一行速记）\nAlt+Shift+N     新建桌面便签\nAlt+Shift+F     全局秒搜 / 管理中心\nAlt+Shift+A     轻量截图并贴图到桌面\nAlt+Shift+V     剪贴板历史 → 一键转便签\nAlt+Shift+Q     老板键（隐藏/恢复全部）\nAlt+Shift+T     解除所有鼠标穿透\n```\n\n- [ ] 设置中可自定义印章刻字与全局快捷键",
      skin: "midnight-dark",
      paper_color: "ivory",
      celadon_watermark: "none",
      ink_variant: "starry",
      ink_watermark: "none",
      workspace: "默认",
      tags: ["效率", "快捷键"],
      pinned: false,
      locked: false,
      is_unlocked: true,
      collapsed: false,
      click_through: false,
      edge_dock: "none",
      opacity: 0.97,
      font_size: 16,
      bounds: { x: 766, y: 80, w: 365, h: 365 },
      archived: false,
      deleted: false,
      file_path: "./data/notes/快捷键与隐私锁-dark03.md",
      created_at: now,
      updated_at: now,
    },
    {
      id: n4Id,
      title: "极简雾白 · 灵感速记",
      content:
        "### Win11 清爽极简\n干净克制的浅色面板，适合白天放在桌面侧边随时查阅。\n\n- [ ] 拖到屏幕边缘自动贴边隐藏\n- [ ] 点击底栏按钮一键导出高清皮肤长图",
      skin: "minimal-light",
      paper_color: "ivory",
      celadon_watermark: "none",
      ink_variant: "glacier",
      ink_watermark: "none",
      workspace: "灵感",
      tags: ["灵感"],
      pinned: false,
      locked: false,
      is_unlocked: true,
      collapsed: false,
      click_through: false,
      edge_dock: "none",
      opacity: 0.96,
      font_size: 16,
      bounds: { x: 430, y: 435, w: 350, h: 270 },
      archived: false,
      deleted: false,
      file_path: "./data/notes/极简雾白-min04.md",
      created_at: now,
      updated_at: now,
    },
  ];

  return {
    notes,
    revisions: [
      {
        id: 1,
        note_id: n1Id,
        title: "青瓦炊烟 · 初稿",
        content: "> 远山淡影，炊烟袅袅。\n\n- [ ] 体验青瓦炊烟默认皮肤",
        created_at: new Date(Date.now() - 3600_000).toISOString(),
      },
      {
        id: 2,
        note_id: n1Id,
        title: notes[0].title,
        content: notes[0].content,
        created_at: now,
      },
    ],
    reminders: [
      {
        id: "rem-1",
        note_id: n2Id,
        note_title: "雪域圣山 · 今日待办",
        fire_at: new Date(Date.now() + 3600_000).toISOString(),
        repeat_rule: "weekdays",
        enabled: true,
        last_fired_at: null,
      },
    ],
    clipboard: [
      {
        id: "clip-1",
        kind: "text",
        content: "git push origin main && gh workflow run build-windows.yml",
        preview: "git push origin main && gh workflow run build-windows.yml",
        asset_path: null,
        pinned: true,
        created_at: now,
      },
      {
        id: "clip-2",
        kind: "text",
        content: "山重水复疑无路，柳暗花明又一村。",
        preview: "山重水复疑无路，柳暗花明又一村。",
        asset_path: null,
        pinned: false,
        created_at: new Date(Date.now() - 120_000).toISOString(),
      },
    ],
    backups: [],
    passwords: {},
    assets: {},
    config: {
      default_skin: "classic-paper",
      default_paper_color: "celadon",
      default_celadon_watermark: "smoke",
      default_ink_variant: "glacier",
      default_ink_watermark: "peaks",
      ink_font_style: "sans",
      default_font_size: 16,
      ui_scale: "comfortable",
      seal_char: "钉",
      show_lunar_calendar: true,
      workspaces: ["默认", "工作", "生活", "灵感"],
      active_workspace: "全部",
      auto_start: false,
      clipboard_monitor_enabled: true,
      clipboard_max_items: 100,
      auto_backup_enabled: true,
      auto_lock_minutes: 15,
      acrylic_enabled: false,
      shortcuts: {
        new_note: "Alt+Shift+N",
        toggle_all: "Alt+Shift+S",
        quick_search: "Alt+Shift+F",
        quick_capture: "Alt+Shift+Space",
        boss_key: "Alt+Shift+Q",
        capture_pin: "Alt+Shift+A",
        clipboard_panel: "Alt+Shift+V",
        unlock_click_through: "Alt+Shift+T",
      },
      portable_dir: "./data (浏览器预览模式)",
      custom_fonts: [],
    },
  };
}

let memoryMockState: MockState | null = null;

function loadMock(): MockState {
  if (memoryMockState) return memoryMockState;
  try {
    const raw = localStorage.getItem(MOCK_STORAGE_KEY);
    if (raw) {
      memoryMockState = JSON.parse(raw) as MockState;
      return memoryMockState;
    }
  } catch {
    // ignore storage errors in sandboxed iframes
  }
  const initial = createInitialMockState();
  saveMock(initial);
  return initial;
}

function saveMock(state: MockState) {
  memoryMockState = state;
  try {
    localStorage.setItem(MOCK_STORAGE_KEY, JSON.stringify(state));
  } catch {
    // ignore quota or sandbox errors
  }
}

// ---- Unified API Surface ----
export const api = {
  async listNotes(includeDeleted = false): Promise<Note[]> {
    if (isTauriRuntime()) {
      return invoke<Note[]>("list_notes", { includeDeleted });
    }
    const st = loadMock();
    return st.notes
      .filter((n) => includeDeleted || !n.deleted)
      .map((n) => ({ ...n }))
      .sort((a, b) => Number(b.pinned) - Number(a.pinned) || b.updated_at.localeCompare(a.updated_at));
  },

  async getNote(id: string): Promise<Note | null> {
    if (isTauriRuntime()) {
      return invoke<Note | null>("get_note", { id });
    }
    const st = loadMock();
    const found = st.notes.find((n) => n.id === id);
    return found ? { ...found } : null;
  },

  async createNote(opts?: {
    skin?: SkinId;
    title?: string;
    content?: string;
    openWindow?: boolean;
  }): Promise<Note> {
    if (isTauriRuntime()) {
      return invoke<Note>("create_note", {
        skin: opts?.skin ?? null,
        title: opts?.title ?? null,
        content: opts?.content ?? null,
        openWindow: opts?.openWindow ?? true,
      });
    }
    const st = loadMock();
    const now = new Date().toISOString();
    const offset = (st.notes.length % 7) * 26;
    const note: Note = {
      id: `note-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
      title: opts?.title ?? "新建便签",
      content: opts?.content ?? "",
      skin: opts?.skin ?? st.config.default_skin,
      paper_color: st.config.default_paper_color,
      celadon_watermark: st.config.default_celadon_watermark ?? "smoke",
      ink_variant: st.config.default_ink_variant,
      ink_watermark: st.config.default_ink_watermark,
      workspace:
        st.config.active_workspace && st.config.active_workspace !== "全部"
          ? st.config.active_workspace
          : "默认",
      tags: [],
      pinned: false,
      locked: false,
      is_unlocked: true,
      collapsed: false,
      click_through: false,
      edge_dock: "none",
      opacity: 0.98,
      font_size: 16,
      bounds: { x: 100 + offset, y: 90 + offset, w: 340, h: 370 },
      archived: false,
      deleted: false,
      file_path: `./data/notes/note-${Date.now()}.md`,
      created_at: now,
      updated_at: now,
    };
    st.notes.unshift(note);
    saveMock(st);
    return note;
  },

  async updateNote(payload: NoteUpdatePayload): Promise<Note> {
    if (isTauriRuntime()) {
      return invoke<Note>("update_note", { payload });
    }
    const st = loadMock();
    const idx = st.notes.findIndex((n) => n.id === payload.id);
    if (idx === -1) throw new Error("Note not found");
    const prev = st.notes[idx];
    const updated: Note = {
      ...prev,
      ...payload,
      updated_at: new Date().toISOString(),
    };
    st.notes[idx] = updated;
    if (payload.content !== undefined && payload.content !== prev.content && !updated.locked) {
      st.revisions.unshift({
        id: Date.now(),
        note_id: updated.id,
        title: updated.title,
        content: updated.content,
        created_at: updated.updated_at,
      });
      st.revisions = st.revisions.slice(0, 100);
    }
    saveMock(st);
    return updated;
  },

  async softDeleteNote(id: string): Promise<void> {
    if (isTauriRuntime()) {
      return invoke("soft_delete_note", { id });
    }
    const st = loadMock();
    const target = st.notes.find((n) => n.id === id);
    if (target) target.deleted = true;
    saveMock(st);
  },

  async restoreNote(id: string): Promise<Note> {
    if (isTauriRuntime()) {
      return invoke<Note>("restore_note", { id });
    }
    const st = loadMock();
    const target = st.notes.find((n) => n.id === id);
    if (!target) throw new Error("Not found");
    target.deleted = false;
    saveMock(st);
    return { ...target };
  },

  async permanentDeleteNote(id: string): Promise<void> {
    if (isTauriRuntime()) {
      return invoke("permanent_delete_note", { id });
    }
    const st = loadMock();
    st.notes = st.notes.filter((n) => n.id !== id);
    saveMock(st);
  },

  async emptyTrash(): Promise<number> {
    if (isTauriRuntime()) {
      return invoke<number>("empty_trash");
    }
    const st = loadMock();
    const before = st.notes.length;
    st.notes = st.notes.filter((n) => !n.deleted);
    saveMock(st);
    return before - st.notes.length;
  },

  async searchNotes(query: string): Promise<Note[]> {
    if (isTauriRuntime()) {
      return invoke<Note[]>("search_notes", { query });
    }
    const q = query.trim().toLowerCase();
    const notes = await this.listNotes(false);
    if (!q) return notes;
    return notes.filter(
      (n) =>
        n.title.toLowerCase().includes(q) ||
        (!n.locked && n.content.toLowerCase().includes(q)) ||
        n.tags.some((t) => t.toLowerCase().includes(q))
    );
  },

  async openNoteWindow(id: string): Promise<void> {
    if (isTauriRuntime()) {
      return invoke("open_note_window", { id });
    }
  },

  async openHubWindow(): Promise<void> {
    if (isTauriRuntime()) {
      return invoke("open_hub_window");
    }
  },

  async openClipboardPanel(): Promise<void> {
    if (isTauriRuntime()) {
      return invoke("open_clipboard_panel");
    }
  },

  async dockNoteWindow(noteId: string, edge: string, peek: boolean): Promise<void> {
    if (isTauriRuntime()) {
      return invoke("dock_note_window", { noteId, edge, peek });
    }
  },

  async triggerBossKey(): Promise<boolean> {
    if (isTauriRuntime()) {
      return invoke<boolean>("trigger_boss_key");
    }
    return false;
  },

  async unlockClickThroughAll(): Promise<number> {
    if (isTauriRuntime()) {
      return invoke<number>("unlock_click_through_all");
    }
    const st = loadMock();
    let cnt = 0;
    st.notes.forEach((n) => {
      if (n.click_through) {
        n.click_through = false;
        cnt++;
      }
    });
    saveMock(st);
    return cnt;
  },

  async listTodos(): Promise<TodoItem[]> {
    if (isTauriRuntime()) {
      return invoke<TodoItem[]>("list_todos");
    }
    const notes = await this.listNotes(false);
    return notes.flatMap((n) => extractTodosClient(n));
  },

  async toggleTodo(noteId: string, lineNumber: number, checked: boolean): Promise<Note> {
    if (isTauriRuntime()) {
      return invoke<Note>("toggle_todo", { noteId, lineNumber, checked });
    }
    const note = await this.getNote(noteId);
    if (!note) throw new Error("Note not found");
    const content = toggleTodoLineClient(note.content, lineNumber, checked);
    return this.updateNote({ id: noteId, content });
  },

  async listRevisions(noteId: string): Promise<NoteRevision[]> {
    if (isTauriRuntime()) {
      return invoke<NoteRevision[]>("list_revisions", { noteId });
    }
    const st = loadMock();
    return st.revisions.filter((r) => r.note_id === noteId);
  },

  async restoreRevision(noteId: string, revisionId: number): Promise<Note> {
    if (isTauriRuntime()) {
      return invoke<Note>("restore_revision", { noteId, revisionId });
    }
    const st = loadMock();
    const rev = st.revisions.find((r) => r.id === revisionId && r.note_id === noteId);
    if (!rev) throw new Error("Revision not found");
    return this.updateNote({ id: noteId, title: rev.title, content: rev.content });
  },

  async lockNote(noteId: string, password: string): Promise<Note> {
    if (isTauriRuntime()) {
      return invoke<Note>("lock_note", { noteId, password });
    }
    const st = loadMock();
    const target = st.notes.find((n) => n.id === noteId);
    if (!target) throw new Error("Not found");
    st.passwords[noteId] = password;
    target.locked = true;
    target.is_unlocked = false;
    saveMock(st);
    return { ...target };
  },

  async relockNote(noteId: string): Promise<Note> {
    if (isTauriRuntime()) {
      return invoke<Note>("relock_note", { noteId });
    }
    const st = loadMock();
    const target = st.notes.find((n) => n.id === noteId);
    if (!target) throw new Error("Not found");
    target.is_unlocked = false;
    saveMock(st);
    return { ...target };
  },

  async unlockNote(noteId: string, password: string): Promise<Note> {
    if (isTauriRuntime()) {
      return invoke<Note>("unlock_note", { noteId, password });
    }
    const st = loadMock();
    const target = st.notes.find((n) => n.id === noteId);
    if (!target) throw new Error("Not found");
    if (st.passwords[noteId] && st.passwords[noteId] !== password) {
      throw new Error("密码错误，请重新输入");
    }
    target.is_unlocked = true;
    saveMock(st);
    return { ...target };
  },

  async removeNoteLock(noteId: string, password: string): Promise<Note> {
    if (isTauriRuntime()) {
      return invoke<Note>("remove_note_lock", { noteId, password });
    }
    const st = loadMock();
    const target = st.notes.find((n) => n.id === noteId);
    if (!target) throw new Error("Not found");
    if (st.passwords[noteId] && st.passwords[noteId] !== password) {
      throw new Error("密码错误");
    }
    delete st.passwords[noteId];
    target.locked = false;
    target.is_unlocked = true;
    saveMock(st);
    return { ...target };
  },

  async savePastedImage(dataBase64: string, ext = "png"): Promise<string> {
    if (isTauriRuntime()) {
      return invoke<string>("save_pasted_image", { dataBase64, ext });
    }
    const st = loadMock();
    const rel = `../assets/img-${Date.now()}.${ext}`;
    st.assets[rel] = dataBase64;
    saveMock(st);
    return rel;
  },

  async readAssetDataUrl(assetRef: string): Promise<string> {
    if (assetRef.startsWith("data:") || assetRef.startsWith("http")) {
      return assetRef;
    }
    if (isTauriRuntime()) {
      return invoke<string>("read_asset_data_url", { assetRef });
    }
    const st = loadMock();
    return st.assets[assetRef] ?? "";
  },

  async createBackup(): Promise<BackupInfo> {
    if (isTauriRuntime()) {
      return invoke<BackupInfo>("create_backup");
    }
    const st = loadMock();
    const info: BackupInfo = {
      filename: `bq-backup-${new Date().toISOString().slice(0, 19).replace(/[:T]/g, "-")}.zip`,
      path: "./data/backups/",
      size_bytes: JSON.stringify(st.notes).length,
      created_at: new Date().toISOString(),
    };
    st.backups.unshift(info);
    saveMock(st);
    return info;
  },

  async listBackups(): Promise<BackupInfo[]> {
    if (isTauriRuntime()) {
      return invoke<BackupInfo[]>("list_backups");
    }
    return [...loadMock().backups];
  },

  async listReminders(): Promise<Reminder[]> {
    if (isTauriRuntime()) {
      return invoke<Reminder[]>("list_reminders");
    }
    return [...loadMock().reminders];
  },

  async upsertReminder(reminder: Reminder): Promise<Reminder> {
    if (isTauriRuntime()) {
      return invoke<Reminder>("upsert_reminder", { reminder });
    }
    const st = loadMock();
    const saved = { ...reminder, id: reminder.id || `rem-${Date.now()}` };
    const idx = st.reminders.findIndex((r) => r.id === saved.id);
    if (idx >= 0) st.reminders[idx] = saved;
    else st.reminders.unshift(saved);
    saveMock(st);
    return saved;
  },

  async deleteReminder(id: string): Promise<void> {
    if (isTauriRuntime()) {
      return invoke("delete_reminder", { id });
    }
    const st = loadMock();
    st.reminders = st.reminders.filter((r) => r.id !== id);
    saveMock(st);
  },

  async listClipboard(): Promise<ClipboardItem[]> {
    if (isTauriRuntime()) {
      return invoke<ClipboardItem[]>("list_clipboard");
    }
    return [...loadMock().clipboard];
  },

  async deleteClipboardItem(id: string): Promise<void> {
    if (isTauriRuntime()) {
      return invoke("delete_clipboard_item", { id });
    }
    const st = loadMock();
    st.clipboard = st.clipboard.filter((c) => c.id !== id);
    saveMock(st);
  },

  async clearClipboard(): Promise<void> {
    if (isTauriRuntime()) {
      return invoke("clear_clipboard");
    }
    const st = loadMock();
    st.clipboard = st.clipboard.filter((c) => c.pinned);
    saveMock(st);
  },

  async copyTextToClipboard(text: string): Promise<void> {
    if (isTauriRuntime()) {
      return invoke("copy_text_to_clipboard", { text });
    }
    await navigator.clipboard?.writeText(text);
  },

  async clipboardItemToNote(item: ClipboardItem): Promise<Note> {
    if (isTauriRuntime()) {
      return invoke<Note>("clipboard_item_to_note", { item });
    }
    return this.createNote({
      title: item.preview.slice(0, 20) || "剪贴板便签",
      content: item.content,
    });
  },

  async startCapturePin(): Promise<void> {
    if (isTauriRuntime()) {
      return invoke("start_capture_pin");
    }
  },

  async getPendingCapture(): Promise<ScreenCaptureResult | null> {
    if (isTauriRuntime()) {
      return invoke<ScreenCaptureResult | null>("get_pending_capture");
    }
    return null;
  },

  async finishCapturePin(
    x: number,
    y: number,
    w: number,
    h: number,
    screenX: number,
    screenY: number,
    logicalW?: number,
    logicalH?: number
  ): Promise<string> {
    if (isTauriRuntime()) {
      return invoke<string>("finish_capture_pin", {
        x,
        y,
        w,
        h,
        screenX,
        screenY,
        logicalW: logicalW ?? null,
        logicalH: logicalH ?? null,
      });
    }
    return "";
  },

  async cancelCapturePin(): Promise<void> {
    if (isTauriRuntime()) {
      return invoke("cancel_capture_pin");
    }
  },

  async pinImageToNote(assetRel: string): Promise<Note> {
    if (isTauriRuntime()) {
      return invoke<Note>("pin_image_to_note", { assetRel });
    }
    return this.createNote({
      title: "截图贴图便签",
      content: `![](${assetRel})\n\n`,
    });
  },

  async getConfig(): Promise<AppConfig> {
    if (isTauriRuntime()) {
      return invoke<AppConfig>("get_config");
    }
    const cfg = loadMock().config;
    return { ...cfg, shortcuts: { ...cfg.shortcuts } };
  },

  async saveConfig(config: AppConfig): Promise<AppConfig> {
    if (isTauriRuntime()) {
      return invoke<AppConfig>("save_config", { config });
    }
    const st = loadMock();
    st.config = config;
    saveMock(st);
    return config;
  },

  async openPortableDir(): Promise<string> {
    if (isTauriRuntime()) {
      return invoke<string>("open_portable_dir");
    }
    return loadMock().config.portable_dir;
  },

  async openQuickCapture(): Promise<void> {
    if (isTauriRuntime()) {
      return invoke("open_quick_capture");
    }
  },

  async quickCaptureSubmit(
    text: string,
    asNewNote = false,
    openWindow?: boolean
  ): Promise<Note> {
    if (isTauriRuntime()) {
      return invoke<Note>("quick_capture_submit", {
        text,
        asNewNote,
        openWindow: openWindow ?? asNewNote,
      });
    }
    const trimmed = text.trim();
    const tags: string[] = [];
    const parts: string[] = [];
    for (const tok of trimmed.split(/\s+/)) {
      if (tok.startsWith("#") && tok.length > 1) tags.push(tok.slice(1));
      else parts.push(tok);
    }
    const clean = parts.join(" ") || trimmed;
    if (asNewNote) {
      const created = await this.createNote({ title: clean.slice(0, 24), content: clean });
      return tags.length ? this.updateNote({ id: created.id, tags }) : created;
    }
    const today = new Date().toISOString().slice(0, 10);
    const title = `每日速记 · ${today}`;
    const time = new Date().toTimeString().slice(0, 5);
    const line = clean.startsWith("- [") ? clean : `- [${time}] ${clean}`;
    const notes = await this.listNotes(false);
    const existing = notes.find((n) => n.title === title);
    if (existing) {
      const mergedTags = Array.from(new Set([...existing.tags, ...tags]));
      return this.updateNote({
        id: existing.id,
        content: existing.content ? `${existing.content}\n${line}` : line,
        tags: mergedTags,
      });
    }
    const created = await this.createNote({ title, content: line });
    return this.updateNote({
      id: created.id,
      tags: Array.from(new Set(["速记", ...tags])),
    });
  },

  async arrangeNotes(layout: "right" | "left" | "grid"): Promise<number> {
    if (isTauriRuntime()) {
      return invoke<number>("arrange_notes", { layout });
    }
    return 0;
  },

  async switchWorkspace(workspace: string): Promise<number> {
    if (isTauriRuntime()) {
      return invoke<number>("switch_workspace", { workspace });
    }
    const st = loadMock();
    st.config.active_workspace = workspace;
    saveMock(st);
    return st.notes.filter((n) => !n.deleted && (workspace === "全部" || n.workspace === workspace)).length;
  },

  async openNoteByTitle(title: string): Promise<Note> {
    if (isTauriRuntime()) {
      return invoke<Note>("open_note_by_title", { title });
    }
    const notes = await this.listNotes(false);
    const found = notes.find((n) => n.title.trim().toLowerCase() === title.trim().toLowerCase());
    if (found) return found;
    return this.createNote({ title: title.trim(), content: "" });
  },

  async saveExportedCardPng(title: string, dataBase64: string): Promise<string> {
    if (isTauriRuntime()) {
      return invoke<string>("save_exported_card_png", { title, dataBase64 });
    }
    // Browser preview: trigger direct PNG download
    const a = document.createElement("a");
    a.href = dataBase64;
    a.download = `${title || "bq-note"}.png`;
    a.click();
    return `${title || "bq-note"}.png`;
  },

  async applyFontSizeToAllNotes(fontSize: number): Promise<number> {
    if (isTauriRuntime()) {
      return invoke<number>("apply_font_size_to_all_notes", { fontSize });
    }
    const st = loadMock();
    let count = 0;
    st.notes.forEach((n) => {
      if (!n.deleted && n.font_size !== fontSize) {
        n.font_size = fontSize;
        count++;
      }
    });
    saveMock(st);
    return count;
  },

  async closeCurrentWindow(): Promise<void> {
    if (!isTauriRuntime()) return;
    try {
      await invoke("close_current_window");
      return;
    } catch {
      // Fall back to direct window APIs if IPC command fails.
    }
    try {
      const win = getCurrentWindow();
      const label = win.label;
      await win.hide();
      if (!["hub", "quick-capture", "clipboard-panel"].includes(label)) {
        try {
          await win.destroy();
        } catch {
          await win.close();
        }
      }
    } catch {
      // ignore final fallback error
    }
  },
};
