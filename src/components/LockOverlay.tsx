import React, { useState } from "react";
import { Lock, ShieldCheck, Unlock, X } from "lucide-react";
import { api } from "../lib/api";
import { Note } from "../types";

interface LockOverlayProps {
  note: Note;
  mode: "unlock" | "set-lock" | "remove-lock";
  onSuccess: (updated: Note) => void;
  onCancel?: () => void;
}

export const LockOverlay: React.FC<LockOverlayProps> = ({
  note,
  mode,
  onSuccess,
  onCancel,
}) => {
  const [password, setPassword] = useState("");
  const [confirm, setConfirm] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError("");
    if (!password.trim()) {
      setError("请输入密码");
      return;
    }
    if (mode === "set-lock" && password !== confirm) {
      setError("两次输入的密码不一致");
      return;
    }
    setBusy(true);
    try {
      const updated =
        mode === "unlock"
          ? await api.unlockNote(note.id, password)
          : mode === "set-lock"
            ? await api.lockNote(note.id, password)
            : await api.removeNoteLock(note.id, password);
      onSuccess(updated);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  const title =
    mode === "unlock"
      ? "此便签已加密上锁"
      : mode === "set-lock"
        ? "为本条便签设置加密锁"
        : "永久移除便签加密锁";

  return (
    <div
      className="bq-no-drag absolute inset-0 z-30 flex flex-col items-center justify-center p-5 backdrop-blur-md"
      style={{
        background:
          note.skin === "ink-wash"
            ? "color-mix(in srgb, var(--bq-bg) 92%, transparent)"
            : "color-mix(in srgb, var(--bq-bg) 88%, transparent)",
      }}
    >
      {onCancel && mode !== "unlock" && (
        <button
          type="button"
          onClick={onCancel}
          className="absolute top-2.5 right-2.5 rounded p-1 opacity-65 hover:bg-black/10 hover:opacity-100 cursor-pointer"
        >
          <X size={15} />
        </button>
      )}

      <div className="mb-3 flex h-11 w-11 items-center justify-center rounded-full border" style={{ borderColor: "var(--bq-border)", background: "var(--bq-accent-soft)", color: "var(--bq-accent)" }}>
        {mode === "unlock" ? (
          <Lock size={20} />
        ) : mode === "set-lock" ? (
          <ShieldCheck size={20} />
        ) : (
          <Unlock size={20} />
        )}
      </div>

      <h3 className="mb-1 text-sm font-semibold">{title}</h3>
      <p className="mb-3 max-w-[240px] text-center text-[11px] opacity-65">
        {mode === "unlock"
          ? "本地采用 Argon2id + AES-256-GCM 加密，仅在当前会话内存中解锁。"
          : mode === "set-lock"
            ? "上锁后本地 .md 文件正文会立刻转为密文存储，请牢记密码。"
            : "输入当前密码验证后，将恢复为明文 Markdown 存储。"}
      </p>

      <form onSubmit={handleSubmit} className="w-full max-w-[230px] space-y-2">
        <input
          type="password"
          value={password}
          onChange={(e) => setPassword(e.target.value)}
          placeholder="输入便签密码"
          autoFocus
          className="w-full rounded-lg border px-3 py-1.5 text-xs outline-none"
          style={{
            borderColor: "var(--bq-border)",
            background: "var(--bq-surface)",
            color: "var(--bq-text)",
          }}
        />
        {mode === "set-lock" && (
          <input
            type="password"
            value={confirm}
            onChange={(e) => setConfirm(e.target.value)}
            placeholder="再次确认密码"
            className="w-full rounded-lg border px-3 py-1.5 text-xs outline-none"
            style={{
              borderColor: "var(--bq-border)",
              background: "var(--bq-surface)",
              color: "var(--bq-text)",
            }}
          />
        )}
        {error && (
          <div className="text-center text-[11px]" style={{ color: "var(--bq-danger)" }}>
            {error}
          </div>
        )}
        <button
          type="submit"
          disabled={busy}
          className="w-full rounded-lg py-1.5 text-xs font-medium text-white transition opacity-95 hover:opacity-100 disabled:opacity-50 cursor-pointer"
          style={{ background: "var(--bq-accent)" }}
        >
          {busy
            ? "处理中..."
            : mode === "unlock"
              ? "解锁查看"
              : mode === "set-lock"
                ? "立即加密上锁"
                : "确认解除加密"}
        </button>
      </form>
    </div>
  );
};
