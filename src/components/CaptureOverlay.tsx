import React, { useEffect, useState } from "react";
import { api } from "../lib/api";
import { ScreenCaptureResult } from "../types";

/**
 * Full-screen frameless region selector overlay for lightweight screenshot-to-pin capture.
 */
export const CaptureOverlay: React.FC = () => {
  const [capture, setCapture] = useState<ScreenCaptureResult | null>(null);
  const [start, setStart] = useState<{ x: number; y: number } | null>(null);
  const [current, setCurrent] = useState<{ x: number; y: number } | null>(null);

  useEffect(() => {
    void api.getPendingCapture().then(setCapture);
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        void api.cancelCapturePin();
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, []);

  const rect =
    start && current
      ? {
          x: Math.min(start.x, current.x),
          y: Math.min(start.y, current.y),
          w: Math.abs(current.x - start.x),
          h: Math.abs(current.y - start.y),
        }
      : null;

  const handleMouseUp = async () => {
    if (!rect || rect.w < 12 || rect.h < 12 || !capture) {
      setStart(null);
      setCurrent(null);
      return;
    }
    const scaleX = capture.width / window.innerWidth;
    const scaleY = capture.height / window.innerHeight;
    await api.finishCapturePin(
      Math.round(rect.x * scaleX),
      Math.round(rect.y * scaleY),
      Math.round(rect.w * scaleX),
      Math.round(rect.h * scaleY),
      capture.origin_x + rect.x,
      capture.origin_y + rect.y
    );
  };

  return (
    <div
      className="relative h-screen w-screen cursor-crosshair select-none overflow-hidden bg-black/45"
      onMouseDown={(e) => {
        if (e.button !== 0) return;
        setStart({ x: e.clientX, y: e.clientY });
        setCurrent({ x: e.clientX, y: e.clientY });
      }}
      onMouseMove={(e) => {
        if (start) setCurrent({ x: e.clientX, y: e.clientY });
      }}
      onMouseUp={() => void handleMouseUp()}
      onContextMenu={(e) => {
        e.preventDefault();
        void api.cancelCapturePin();
      }}
    >
      {capture && (
        <img
          src={capture.image_base64}
          alt="screen"
          draggable={false}
          className="pointer-events-none absolute inset-0 h-full w-full object-cover opacity-80"
        />
      )}

      <div className="pointer-events-none absolute top-4 left-1/2 -translate-x-1/2 rounded-full bg-black/75 px-4 py-1.5 text-xs text-white shadow-lg">
        拖拽框选区域后松开鼠标即可贴图到桌面 · 右键或 Esc 取消
      </div>

      {rect && rect.w > 2 && rect.h > 2 && (
        <div
          className="pointer-events-none absolute border-2 border-[#b83b2e] bg-white/10 shadow-[0_0_0_9999px_rgba(0,0,0,0.45)]"
          style={{
            left: rect.x,
            top: rect.y,
            width: rect.w,
            height: rect.h,
          }}
        >
          <div className="absolute -top-6 left-0 rounded bg-[#b83b2e] px-1.5 py-0.5 font-mono text-[11px] text-white">
            {Math.round(rect.w)} × {Math.round(rect.h)}
          </div>
        </div>
      )}
    </div>
  );
};
