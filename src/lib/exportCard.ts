import { Note } from "../types";
import { getLunarInfo } from "./lunar";

interface CardTheme {
  bg: string;
  headerBg: string;
  border: string;
  text: string;
  muted: string;
  accent: string;
  sealBg: string;
  sealFg: string;
  fontTitle: string;
  fontBody: string;
}

function resolveCardTheme(note: Note): CardTheme {
  if(note.skin==="changan"||note.skin==="jiangnan"||note.skin==="bamboo"){
    const [bg,headerBg,text,muted,accent]=note.skin==="changan"?["#19263a","#25344b","#faf1dd","#c4cfdf","#efc47d"]:
     note.skin==="bamboo"?["#f7f5e9","#e8ead8","#25332a","#546347","#506839"]:["#e9f2f2","#d4e4e5","#1b353c","#446364","#296576"];
    return {bg,headerBg,text,muted,accent,border:accent+"50",sealBg:accent,sealFg:bg,fontTitle:"Microsoft YaHei, sans-serif",fontBody:"Microsoft YaHei, sans-serif"};
  }
  if (note.skin === "tibet-snow") {
    if (
      note.ink_variant === "starry" ||
      note.ink_variant === "night" ||
      note.ink_variant === "songyan"
    ) {
      return {
        bg: "#161f2d",
        headerBg: "#1e2a3d",
        border: "rgba(132, 190, 232, 0.22)",
        text: "#e9f2fb",
        muted: "#98b2cc",
        accent: "#5db6e5",
        sealBg: "#3b96c9",
        sealFg: "#f4fbff",
        fontTitle: '"Segoe UI", "Microsoft YaHei", sans-serif',
        fontBody: '"Segoe UI", "Microsoft YaHei", sans-serif',
      };
    }
    if (note.ink_variant === "sunrise") {
      return {
        bg: "#f8f7f5",
        headerBg: "#f1e9df",
        border: "rgba(182, 108, 52, 0.24)",
        text: "#19222d",
        muted: "#5c6674",
        accent: "#c46628",
        sealBg: "#c46628",
        sealFg: "#fffaf4",
        fontTitle: '"Segoe UI", "Microsoft YaHei", sans-serif',
        fontBody: '"Segoe UI", "Microsoft YaHei", sans-serif',
      };
    }
    return {
      bg: "#f1f7fc",
      headerBg: "#dfeef8",
      border: "rgba(20, 114, 158, 0.24)",
      text: "#122334",
      muted: "#4b677f",
      accent: "#14729e",
      sealBg: "#14729e",
      sealFg: "#f4fbff",
      fontTitle: '"Segoe UI", "Microsoft YaHei", sans-serif',
      fontBody: '"Segoe UI", "Microsoft YaHei", sans-serif',
    };
  }
  if (note.skin === "midnight-dark") {
    return {
      bg: "#1e2024",
      headerBg: "#26292f",
      border: "rgba(255, 255, 255, 0.14)",
      text: "#e2e6ee",
      muted: "#8c95a6",
      accent: "#60a5fa",
      sealBg: "#3b82f6",
      sealFg: "#ffffff",
      fontTitle: '"Segoe UI", "Microsoft YaHei", sans-serif',
      fontBody: '"Segoe UI", "Microsoft YaHei", sans-serif',
    };
  }
  if (note.skin === "minimal-light") {
    return {
      bg: "#fbfcfe",
      headerBg: "#f2f5f9",
      border: "rgba(15, 23, 42, 0.14)",
      text: "#18202c",
      muted: "#64748b",
      accent: "#2563eb",
      sealBg: "#2563eb",
      sealFg: "#ffffff",
      fontTitle: '"Segoe UI", "Microsoft YaHei", sans-serif',
      fontBody: '"Segoe UI", "Microsoft YaHei", sans-serif',
    };
  }
  // Celadon Smoke (青瓦炊烟)
  const celadonMap: Record<string, { bg: string; headerBg: string; accent: string }> = {
    celadon: { bg: "#eef5f2", headerBg: "#dcebe5", accent: "#1d7569" },
    yellow: { bg: "#eef5f2", headerBg: "#dcebe5", accent: "#1d7569" },
    mint: { bg: "#eaf4ee", headerBg: "#d4e8dc", accent: "#227d50" },
    sky: { bg: "#ecf3f8", headerBg: "#d7e6f1", accent: "#296b9e" },
    ivory: { bg: "#f4f7f6", headerBg: "#e4ecea", accent: "#2c6f68" },
    sakura: { bg: "#f6f3ea", headerBg: "#eae3d2", accent: "#8f6327" },
  };
  const pal = celadonMap[note.paper_color] ?? celadonMap.celadon;
  return {
    bg: pal.bg,
    headerBg: pal.headerBg,
    border: "rgba(31, 118, 106, 0.28)",
    text: "#152824",
    muted: "#45655f",
    accent: pal.accent,
    sealBg: pal.accent,
    sealFg: "#f5fbf8",
    fontTitle: '"Segoe UI", "Microsoft YaHei", sans-serif',
    fontBody: '"Segoe UI", "Microsoft YaHei", sans-serif',
  };
}

function wrapText(
  ctx: CanvasRenderingContext2D,
  text: string,
  maxWidth: number
): string[] {
  const lines: string[] = [];
  let current = "";
  for (const ch of text) {
    const test = current + ch;
    if (ctx.measureText(test).width > maxWidth && current.length > 0) {
      lines.push(current);
      current = ch;
    } else {
      current = test;
    }
  }
  if (current || lines.length === 0) lines.push(current);
  return lines;
}

/**
 * Renders a high-DPI (2x) styled PNG note card preserving the active skin,
 * Eastern atmosphere watermarks, custom vermilion seal, lunar date, and wrapped text.
 */
export function renderNoteCardPngDataUrl(note: Note, sealChar = "钉"): string {
  const theme = resolveCardTheme(note);
  const scale = 2;
  const width = 680;
  const padX = 48;
  const contentWidth = width - padX * 2;
  const bodySize = Math.max(16, Math.min(24, (note.font_size || 16) + 1));
  const lineHeight = Math.round(bodySize * 1.8);

  const measureCanvas = document.createElement("canvas");
  const mctx = measureCanvas.getContext("2d");
  if (!mctx) throw new Error("当前环境不支持 Canvas 绘制");
  mctx.font = `${bodySize}px ${theme.fontBody}`;

  const rawLines = (note.locked && !note.is_unlocked
    ? "此便签已加密上锁"
    : note.content || "（空白便签）"
  ).split("\n");

  const layoutLines: { text: string; kind: "normal" | "quote" | "todo-done" | "todo-open" | "heading" }[] = [];
  for (const raw of rawLines) {
    const trimmed = raw.trim();
    if (trimmed.startsWith("```")) continue;
    const clean = raw
      .replace(/\*\*([^*]+)\*\*/g, "$1")
      .replace(/`([^`]+)`/g, "$1")
      .replace(/\[\[([^\]]+)\]\]/g, "「$1」");

    if (trimmed.startsWith("#")) {
      const hText = clean.replace(/^#+\s*/, "");
      wrapText(mctx, hText, contentWidth).forEach((l) =>
        layoutLines.push({ text: l, kind: "heading" })
      );
    } else if (trimmed.startsWith("> ")) {
      wrapText(mctx, clean.replace(/^>\s*/, ""), contentWidth - 20).forEach((l) =>
        layoutLines.push({ text: l, kind: "quote" })
      );
    } else if (/^[-*]\s\[[xX]\]\s/.test(trimmed)) {
      wrapText(mctx, clean.replace(/^\s*[-*]\s\[[xX]\]\s/, ""), contentWidth - 28).forEach(
        (l, idx) =>
          layoutLines.push({
            text: idx === 0 ? `✓  ${l}` : `    ${l}`,
            kind: "todo-done",
          })
      );
    } else if (/^[-*]\s\[\s\]\s/.test(trimmed)) {
      wrapText(mctx, clean.replace(/^\s*[-*]\s\[\s\]\s/, ""), contentWidth - 28).forEach(
        (l, idx) =>
          layoutLines.push({
            text: idx === 0 ? `○  ${l}` : `    ${l}`,
            kind: "todo-open",
          })
      );
    } else if (!trimmed) {
      layoutLines.push({ text: "", kind: "normal" });
    } else {
      wrapText(mctx, clean, contentWidth).forEach((l) =>
        layoutLines.push({ text: l, kind: "normal" })
      );
    }
  }

  const headerH = 92;
  const footerH = 74;
  const bodyH = Math.max(160, layoutLines.length * lineHeight + 28);
  const height = headerH + bodyH + footerH;

  // Chromium canvases hard-fail (toDataURL returns bare "data:,") above ~32767 physical pixels.
  // Reject oversized exports with a clear error instead of saving a corrupt empty PNG file.
  const maxLogicalHeight = Math.floor(30000 / scale);
  if (height > maxLogicalHeight) {
    throw new Error("便签内容过长，超出单张长图导出高度上限，请分段复制导出");
  }

  const canvas = document.createElement("canvas");
  canvas.width = width * scale;
  canvas.height = height * scale;
  const ctx = canvas.getContext("2d");
  if (!ctx) throw new Error("当前环境不支持 Canvas 绘制");
  ctx.scale(scale, scale);

  // Outer card background
  ctx.fillStyle = theme.bg;
  ctx.fillRect(0, 0, width, height);

  // Subtle decorative atmospheric silhouette at bottom-right
  ctx.save();
  ctx.globalAlpha = note.skin === "tibet-snow" ? 0.14 : 0.11;
  ctx.fillStyle = theme.accent;
  ctx.beginPath();
  ctx.moveTo(width - 260, height);
  ctx.quadraticCurveTo(width - 170, height - 96, width - 90, height - 62);
  ctx.quadraticCurveTo(width - 42, height - 108, width, height - 74);
  ctx.lineTo(width, height);
  ctx.closePath();
  ctx.fill();
  ctx.restore();

  // Inner subtle frame
  ctx.strokeStyle = theme.border;
  ctx.lineWidth = 1.5;
  ctx.strokeRect(18, 18, width - 36, height - 36);

  // Header band
  ctx.fillStyle = theme.headerBg;
  ctx.fillRect(19, 19, width - 38, headerH - 19);

  // Title
  ctx.fillStyle = theme.text;
  ctx.font = `700 22px ${theme.fontTitle}`;
  ctx.fillText(note.title || "无标题便签", padX, 64);

  // Vermilion Seal Stamp in top-right
  const stampSize = 36;
  const stampX = width - padX - stampSize;
  const stampY = 38;
  ctx.save();
  ctx.translate(stampX + stampSize / 2, stampY + stampSize / 2);
  ctx.rotate(-0.06);
  ctx.fillStyle = theme.sealBg;
  ctx.beginPath();
  ctx.roundRect(-stampSize / 2, -stampSize / 2, stampSize, stampSize, 5);
  ctx.fill();
  ctx.strokeStyle = "rgba(255,250,240,0.45)";
  ctx.lineWidth = 1.2;
  ctx.strokeRect(-stampSize / 2 + 3, -stampSize / 2 + 3, stampSize - 6, stampSize - 6);
  ctx.fillStyle = theme.sealFg;
  ctx.font = '700 18px "KaiTi", "SimSun", serif';
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  ctx.fillText((sealChar || "笺").slice(0, 1), 0, 1);
  ctx.restore();

  // Divider line
  ctx.strokeStyle = theme.border;
  ctx.beginPath();
  ctx.moveTo(padX, headerH);
  ctx.lineTo(width - padX, headerH);
  ctx.stroke();

  // Body lines
  let y = headerH + 34;
  for (const item of layoutLines) {
    if (item.kind === "heading") {
      ctx.font = `700 ${bodySize + 2}px ${theme.fontTitle}`;
      ctx.fillStyle = theme.text;
      ctx.fillText(item.text, padX, y);
    } else if (item.kind === "quote") {
      ctx.fillStyle = theme.accent;
      ctx.fillRect(padX, y - bodySize + 2, 3, bodySize + 4);
      ctx.font = `${bodySize}px ${theme.fontBody}`;
      ctx.fillStyle = theme.muted;
      ctx.fillText(item.text, padX + 14, y);
    } else if (item.kind === "todo-done") {
      ctx.font = `${bodySize}px ${theme.fontBody}`;
      ctx.fillStyle = theme.muted;
      ctx.fillText(item.text, padX, y);
    } else if (item.kind === "todo-open") {
      ctx.font = `${bodySize}px ${theme.fontBody}`;
      ctx.fillStyle = theme.text;
      ctx.fillText(item.text, padX, y);
    } else {
      ctx.font = `${bodySize}px ${theme.fontBody}`;
      ctx.fillStyle = theme.text;
      ctx.fillText(item.text, padX, y);
    }
    y += lineHeight;
  }

  // Footer with Lunar Date + Solar Term + Tags
  const lunar = getLunarInfo();
  ctx.strokeStyle = theme.border;
  ctx.beginPath();
  ctx.moveTo(padX, height - footerH + 10);
  ctx.lineTo(width - padX, height - footerH + 10);
  ctx.stroke();

  ctx.font = `12px ${theme.fontBody}`;
  ctx.fillStyle = theme.muted;
  const dateStr = `${lunar.lunarYear}${lunar.lunarDate} · ${lunar.solarTerm}`;
  ctx.fillText(dateStr, padX, height - 32);

  ctx.textAlign = "right";
  const rightMeta =
    note.tags.length > 0
      ? note.tags.map((t) => `#${t}`).join("  ") + "  ·  BQ 便携便签"
      : "BQ 便携便签";
  ctx.fillText(rightMeta, width - padX, height - 32);

  const dataUrl = canvas.toDataURL("image/png");
  if (!dataUrl.startsWith("data:image/png;base64,") || dataUrl.length < 100) {
    throw new Error("长图渲染结果为空，导出已中止");
  }
  return dataUrl;
}
