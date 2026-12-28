import React from "react";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { isTauriRuntime } from "./api";

/**
 * Initiates Tauri frameless window dragging safely on primary single-clicks only,
 * avoiding conflicts with double-click collapse and interactive controls.
 */
export async function startWindowDragSafely(e: React.MouseEvent): Promise<void> {
  if (e.button !== 0 || e.detail !== 1) return;
  const target = e.target as HTMLElement | null;
  if (
    target?.closest(
      ".bq-no-drag, button, input, textarea, select, a, label, [role='button']"
    )
  ) {
    return;
  }
  if (!isTauriRuntime()) return;
  try {
    await getCurrentWindow().startDragging();
  } catch {
    // ignore cancelled drag
  }
}
