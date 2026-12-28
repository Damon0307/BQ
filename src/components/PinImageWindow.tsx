import React, { useEffect, useState } from "react";
import { StickyNote, X } from "lucide-react";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { api, isTauriRuntime } from "../lib/api";

interface PinImageWindowProps {
  assetRef: string;
}

/**
 * Frameless always-on-top floating screenshot pin window (轻量截图贴图窗口).
 * Supports drag, scroll-wheel zoom, Ctrl+wheel opacity adjustment, and double-click to turn into a full note.
 */
export const PinImageWindow: React.FC<PinImageWindowProps> = ({ assetRef }) => {
  const [src, setSrc] = useState("");
  const [opacity, setOpacity] = useState(1);
  const [scale, setScale] = useState(1);

  useEffect(() => {
    void api.readAssetDataUrl(assetRef).then(setSrc);
  }, [assetRef]);

  const handleWheel = (e: React.WheelEvent) => {
    e.preventDefault();
    if (e.ctrlKey) {
      const delta = e.deltaY < 0 ? 0.06 : -0.06;
      setOpacity((v) => Math.min(1, Math.max(0.25, Number((v + delta).toFixed(2)))));
    } else {
      const delta = e.deltaY < 0 ? 0.08 : -0.08;
      setScale((v) => Math.min(3, Math.max(0.35, Number((v + delta).toFixed(2)))));
    }
  };

  const handleDrag = async (e: React.MouseEvent) => {
    if ((e.target as HTMLElement).closest(".bq-no-drag")) return;
    if (isTauriRuntime()) {
      try {
        await getCurrentWindow().startDragging();
      } catch {
        // ignore
      }
    }
  };

  const handleClose = async () => {
    if (isTauriRuntime()) {
      await getCurrentWindow().close();
    }
  };

  const handleConvertToNote = async () => {
    await api.pinImageToNote(assetRef);
    await handleClose();
  };

  return (
    <div
      className="group relative flex h-full w-full cursor-move items-center justify-center overflow-hidden rounded-lg border-2 border-[#b83b2e]/70 bg-black/5 shadow-2xl"
      style={{ opacity }}
      onMouseDown={handleDrag}
      onWheel={handleWheel}
      onDoubleClick={() => void handleConvertToNote()}
      title="拖拽移动 · 滚轮缩放 · Ctrl+滚轮调透明 · 双击转为图文便签"
    >
      {src ? (
        <img
          src={src}
          alt="截图贴图"
          draggable={false}
          className="h-full w-full select-none object-contain transition-transform"
          style={{ transform: `scale(${scale})` }}
        />
      ) : (
        <div className="text-xs text-white/80">加载贴图...</div>
      )}

      {/* Hover Floating Controls */}
      <div className="bq-no-drag absolute top-1.5 right-1.5 flex items-center gap-1 rounded-md bg-black/65 px-1.5 py-1 text-[11px] text-white opacity-0 backdrop-blur-sm transition group-hover:opacity-100">
        <span className="px-1 font-mono text-[10px]">{Math.round(scale * 100)}%</span>
        <button
          type="button"
          onClick={() => void handleConvertToNote()}
          title="转为图文便签"
          className="rounded p-1 hover:bg-white/20 cursor-pointer"
        >
          <StickyNote size={12} />
        </button>
        <button
          type="button"
          onClick={() => void handleClose()}
          title="关闭贴图"
          className="rounded p-1 hover:bg-red-500/60 cursor-pointer"
        >
          <X size={12} />
        </button>
      </div>
    </div>
  );
};
