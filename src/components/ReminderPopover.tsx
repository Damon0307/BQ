import React, { useState } from "react";
import { Bell, Trash2, X } from "lucide-react";
import { api } from "../lib/api";
import { Note, Reminder, RepeatRule } from "../types";

interface ReminderPopoverProps {
  note: Note;
  existing?: Reminder | null;
  onSaved: (reminder: Reminder) => void;
  onDeleted?: (id: string) => void;
  onClose: () => void;
}

function defaultLocalDatetime(): string {
  const dt = new Date(Date.now() + 30 * 60_000);
  const offset = dt.getTimezoneOffset() * 60_000;
  return new Date(dt.getTime() - offset).toISOString().slice(0, 16);
}

function isoToLocalInput(iso: string): string {
  const dt = new Date(iso);
  if (Number.isNaN(dt.getTime())) return defaultLocalDatetime();
  const offset = dt.getTimezoneOffset() * 60_000;
  return new Date(dt.getTime() - offset).toISOString().slice(0, 16);
}

export const ReminderPopover: React.FC<ReminderPopoverProps> = ({
  note,
  existing,
  onSaved,
  onDeleted,
  onClose,
}) => {
  const [dateTime, setDateTime] = useState(
    existing ? isoToLocalInput(existing.fire_at) : defaultLocalDatetime()
  );
  const [repeatRule, setRepeatRule] = useState<RepeatRule>(
    (existing?.repeat_rule as RepeatRule) || "none"
  );
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");

  const handleSave = async (e: React.FormEvent) => {
    e.preventDefault();
    setSaving(true);
    setError("");
    try {
      const fireAt = new Date(dateTime).toISOString();
      const saved = await api.upsertReminder({
        id: existing?.id ?? "",
        note_id: note.id,
        note_title: note.title || "未命名便签",
        fire_at: fireAt,
        repeat_rule: repeatRule,
        enabled: true,
        last_fired_at: existing?.last_fired_at ?? null,
      });
      onSaved(saved);
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : "保存提醒失败");
    } finally {
      setSaving(false);
    }
  };

  const handleDelete = async () => {
    if (!existing) return;
    setError("");
    try {
      await api.deleteReminder(existing.id);
      onDeleted?.(existing.id);
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : "删除提醒失败");
    }
  };

  return (
    <div
      className="bq-no-drag absolute top-[44px] right-2.5 z-40 w-64 rounded-xl border p-3 text-xs shadow-xl"
      style={{
        background: "var(--bq-bg)",
        borderColor: "var(--bq-border)",
        color: "var(--bq-text)",
      }}
    >
      <div className="mb-2 flex items-center justify-between font-semibold">
        <span className="flex items-center gap-1.5">
          <Bell size={13} style={{ color: "var(--bq-accent)" }} />
          定时提醒
        </span>
        <button
          type="button"
          onClick={onClose}
          className="rounded p-0.5 opacity-65 hover:opacity-100 cursor-pointer"
        >
          <X size={13} />
        </button>
      </div>

      {error && (
        <div className="mb-2 rounded px-2 py-1 text-[11px]" style={{ color: "var(--bq-danger)", background: "rgba(196,60,53,0.1)" }}>
          {error}
        </div>
      )}

      <form onSubmit={handleSave} className="space-y-2.5">
        <div>
          <label className="mb-1 block text-[11px] opacity-70">提醒时间</label>
          <input
            type="datetime-local"
            value={dateTime}
            onChange={(e) => setDateTime(e.target.value)}
            required
            className="w-full rounded-md border px-2 py-1 text-xs outline-none"
            style={{
              borderColor: "var(--bq-border)",
              background: "var(--bq-surface)",
              color: "var(--bq-text)",
            }}
          />
        </div>

        <div>
          <label className="mb-1 block text-[11px] opacity-70">重复规则</label>
          <div className="grid grid-cols-2 gap-1">
            {[
              { id: "none" as RepeatRule, label: "仅一次" },
              { id: "daily" as RepeatRule, label: "每天" },
              { id: "weekdays" as RepeatRule, label: "工作日" },
              { id: "weekly" as RepeatRule, label: "每周" },
            ].map((r) => (
              <button
                key={r.id}
                type="button"
                onClick={() => setRepeatRule(r.id)}
                className="rounded-md border px-2 py-1 text-center transition cursor-pointer"
                style={{
                  borderColor:
                    repeatRule === r.id ? "var(--bq-accent)" : "var(--bq-border)",
                  background:
                    repeatRule === r.id ? "var(--bq-accent-soft)" : "var(--bq-surface)",
                }}
              >
                {r.label}
              </button>
            ))}
          </div>
        </div>

        <div className="flex items-center justify-between pt-1">
          {existing ? (
            <button
              type="button"
              onClick={handleDelete}
              className="flex items-center gap-1 rounded px-2 py-1 text-[11px] hover:bg-black/10 cursor-pointer"
              style={{ color: "var(--bq-danger)" }}
            >
              <Trash2 size={12} />
              删除提醒
            </button>
          ) : (
            <span />
          )}
          <button
            type="submit"
            disabled={saving}
            className="rounded-md px-3 py-1 font-medium text-white cursor-pointer"
            style={{ background: "var(--bq-accent)" }}
          >
            {saving ? "保存中..." : "保存提醒"}
          </button>
        </div>
      </form>
    </div>
  );
};
