import React, { useEffect, useState } from "react";
import { Pause, Play, RotateCcw, X } from "lucide-react";
import { SkinId } from "../types";

interface PomodoroBarProps {
  skin: SkinId;
  onClose: () => void;
}

const PRESETS = [
  { label: "25m 专注", seconds: 25 * 60 },
  { label: "15m 速记", seconds: 15 * 60 },
  { label: "5m 小憩", seconds: 5 * 60 },
];

/**
 * Embedded Pomodoro / Countdown bar inside a sticky note.
 * In Ink Wash skin it adopts a serene "一炷香" (incense stick) progress bar aesthetic.
 */
export const PomodoroBar: React.FC<PomodoroBarProps> = ({ skin, onClose }) => {
  const [totalSec, setTotalSec] = useState(25 * 60);
  const [leftSec, setLeftSec] = useState(25 * 60);
  const [running, setRunning] = useState(false);

  useEffect(() => {
    if (!running) return;
    const timer = window.setInterval(() => {
      setLeftSec((prev) => {
        if (prev <= 1) {
          setRunning(false);
          // Soft browser audio chime if supported
          try {
            const ctx = new AudioContext();
            const osc = ctx.createOscillator();
            const gain = ctx.createGain();
            osc.type = "sine";
            osc.frequency.value = 528;
            gain.gain.setValueAtTime(0.08, ctx.currentTime);
            gain.gain.exponentialRampToValueAtTime(0.0001, ctx.currentTime + 0.9);
            osc.connect(gain);
            gain.connect(ctx.destination);
            osc.start();
            osc.stop(ctx.currentTime + 0.9);
            // Release the AudioContext after playback so repeated Pomodoro runs don't exhaust
            // Chromium's per-origin concurrent AudioContext quota (which silences later chimes).
            window.setTimeout(() => {
              void ctx.close().catch(() => {});
            }, 1200);
          } catch {
            // ignore audio error
          }
          return 0;
        }
        return prev - 1;
      });
    }, 1000);
    return () => window.clearInterval(timer);
  }, [running]);

  const mins = String(Math.floor(leftSec / 60)).padStart(2, "0");
  const secs = String(leftSec % 60).padStart(2, "0");
  const progress = totalSec > 0 ? ((totalSec - leftSec) / totalSec) * 100 : 0;
  const isSnow = skin === "tibet-snow";

  return (
    <div
      className="bq-no-drag relative mx-2.5 mt-1.5 rounded-lg border px-2.5 py-1.5 text-xs"
      style={{
        borderColor: "var(--bq-border)",
        background: "var(--bq-surface)",
      }}
    >
      <div className="flex items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <span
            className="font-mono text-sm font-bold tracking-wider"
            style={{ color: leftSec === 0 ? "var(--bq-accent)" : "var(--bq-text)" }}
          >
            {mins}:{secs}
          </span>
          <span className="text-[11px] opacity-70">
            {leftSec === 0
              ? isSnow
                ? "雪峰清钟 · 专注完成"
                : "计时完成！"
              : isSnow
                ? "静心专注"
                : "专注计时"}
          </span>
        </div>

        <div className="flex items-center gap-1">
          {PRESETS.map((p) => (
            <button
              key={p.seconds}
              type="button"
              onClick={() => {
                setRunning(false);
                setTotalSec(p.seconds);
                setLeftSec(p.seconds);
              }}
              className="rounded px-1.5 py-0.5 text-[10px] transition hover:bg-black/10 cursor-pointer"
              style={{
                background:
                  totalSec === p.seconds ? "var(--bq-accent-soft)" : "transparent",
                color: totalSec === p.seconds ? "var(--bq-accent)" : "inherit",
              }}
            >
              {p.label.split(" ")[0]}
            </button>
          ))}
          <button
            type="button"
            onClick={() => setRunning((r) => !r)}
            className="rounded p-1 hover:bg-black/10 cursor-pointer"
            title={running ? "暂停" : "开始"}
          >
            {running ? <Pause size={13} /> : <Play size={13} />}
          </button>
          <button
            type="button"
            onClick={() => {
              setRunning(false);
              setLeftSec(totalSec);
            }}
            className="rounded p-1 hover:bg-black/10 cursor-pointer"
            title="重置"
          >
            <RotateCcw size={13} />
          </button>
          <button
            type="button"
            onClick={onClose}
            className="rounded p-1 opacity-60 hover:opacity-100 cursor-pointer"
            title="收起番茄钟"
          >
            <X size={13} />
          </button>
        </div>
      </div>

      <div className="mt-1.5 h-1 w-full overflow-hidden rounded-full bg-black/10">
        <div
          className="h-full rounded-full transition-all duration-500"
          style={{
            width: `${progress}%`,
            background: "var(--bq-accent)",
          }}
        />
      </div>
    </div>
  );
};
