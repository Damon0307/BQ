import React from "react";
import { InkWatermark } from "../types";

interface InkDecorationsProps {
  watermark: InkWatermark | string;
  variant: "xuan" | "songyan" | string;
}

/**
 * Pure vector SVG Xuan paper grain texture + adaptive Chinese ink wash corner watermarks
 * (distant misty mountains, sparse bamboo, ink plum branch). Zero heavy bitmap assets.
 */
export const InkDecorations: React.FC<InkDecorationsProps> = ({
  watermark,
  variant,
}) => {
  const isNight = variant === "songyan";
  const inkColor = isNight ? "#d8d0c0" : "#2b2722";
  const inkSoft = isNight ? "#9a9385" : "#6b6358";
  const plumAccent = isNight ? "#d45245" : "#b83b2e";

  return (
    <div
      className="pointer-events-none absolute inset-0 overflow-hidden select-none"
      aria-hidden="true"
    >
      {/* Subtle Xuan paper fiber texture via SVG turbulence */}
      <svg className="absolute inset-0 h-full w-full opacity-[0.045]">
        <filter id="bq-xuan-grain">
          <feTurbulence
            type="fractalNoise"
            baseFrequency="0.78"
            numOctaves="3"
            stitchTiles="stitch"
          />
          <feColorMatrix type="saturate" values="0" />
        </filter>
        <rect width="100%" height="100%" filter="url(#bq-xuan-grain)" />
      </svg>

      {/* Delicate double-line traditional scroll inner corner accents */}
      <svg
        className="absolute top-2.5 left-2.5 h-4 w-4 opacity-25"
        viewBox="0 0 16 16"
        fill="none"
      >
        <path
          d="M1 12V1H12"
          stroke={inkColor}
          strokeWidth="1.2"
          strokeLinecap="round"
        />
      </svg>
      <svg
        className="absolute bottom-2.5 left-2.5 h-4 w-4 opacity-20"
        viewBox="0 0 16 16"
        fill="none"
      >
        <path
          d="M1 4V15H12"
          stroke={inkColor}
          strokeWidth="1.2"
          strokeLinecap="round"
        />
      </svg>

      {/* Corner Ink Wash Watermark */}
      {watermark === "mountain" && (
        <svg
          className="absolute right-0 bottom-0 h-44 w-64"
          style={{ opacity: isNight ? 0.14 : 0.11 }}
          viewBox="0 0 320 200"
          fill="none"
          preserveAspectRatio="xMaxYMax slice"
        >
          <defs>
            <linearGradient id="bq-mt-far" x1="0" y1="0" x2="0" y2="1">
              <stop offset="0%" stopColor={inkSoft} stopOpacity="0.65" />
              <stop offset="100%" stopColor={inkSoft} stopOpacity="0.02" />
            </linearGradient>
            <linearGradient id="bq-mt-near" x1="0" y1="0" x2="0" y2="1">
              <stop offset="0%" stopColor={inkColor} stopOpacity="0.92" />
              <stop offset="100%" stopColor={inkColor} stopOpacity="0.06" />
            </linearGradient>
          </defs>
          {/* Distant misty mountain ridge */}
          <path
            d="M35 200 Q92 126 142 140 Q192 92 246 112 Q284 72 320 96 L320 200 Z"
            fill="url(#bq-mt-far)"
          />
          {/* Closer ink wash peak */}
          <path
            d="M115 200 Q176 118 228 138 Q266 96 320 116 L320 200 Z"
            fill="url(#bq-mt-near)"
          />
          {/* Mist band */}
          <path
            d="M70 164 Q160 152 248 166 Q285 171 320 160"
            stroke={isNight ? "#1c1e20" : "#f4efe4"}
            strokeWidth="8"
            strokeLinecap="round"
            opacity="0.7"
          />
          {/* Tiny solitary boat silhouette */}
          <path
            d="M138 179 Q152 184 166 179 L161 183 L143 183 Z"
            fill={inkColor}
            opacity="0.85"
          />
          <circle cx="151" cy="176" r="2" fill={inkColor} opacity="0.75" />
          {/* Two distant birds */}
          <path
            d="M214 68 Q218 64 222 68 Q226 64 230 68"
            stroke={inkColor}
            strokeWidth="1.4"
            strokeLinecap="round"
            opacity="0.7"
          />
          <path
            d="M236 78 Q239 75 242 78 Q245 75 248 78"
            stroke={inkColor}
            strokeWidth="1.2"
            strokeLinecap="round"
            opacity="0.55"
          />
        </svg>
      )}

      {watermark === "bamboo" && (
        <svg
          className="absolute right-0 bottom-0 h-52 w-44"
          style={{ opacity: isNight ? 0.16 : 0.13 }}
          viewBox="0 0 180 240"
          fill="none"
        >
          {/* Main stalks */}
          <path
            d="M148 240 Q144 176 138 118 Q134 72 126 18"
            stroke={inkColor}
            strokeWidth="4.2"
            strokeLinecap="round"
          />
          <path
            d="M166 240 Q162 192 158 148 Q154 106 150 64"
            stroke={inkSoft}
            strokeWidth="3"
            strokeLinecap="round"
          />
          {/* Bamboo joints */}
          {[190, 140, 92, 48].map((y, idx) => (
            <path
              key={y}
              d={`M${142 - idx * 3} ${y} L${152 - idx * 3} ${y - 2}`}
              stroke={inkColor}
              strokeWidth="2.4"
              strokeLinecap="round"
            />
          ))}
          {/* Graceful calligraphy bamboo leaves */}
          <path
            d="M135 110 C112 96 90 100 72 114 C94 110 116 112 135 110 Z"
            fill={inkColor}
          />
          <path
            d="M134 108 C118 82 98 72 78 72 C98 84 116 95 134 108 Z"
            fill={inkColor}
            opacity="0.82"
          />
          <path
            d="M130 70 C106 58 84 62 66 74 C88 70 110 71 130 70 Z"
            fill={inkSoft}
          />
          <path
            d="M156 148 C134 138 112 146 96 162 C116 154 138 152 156 148 Z"
            fill={inkColor}
            opacity="0.72"
          />
          <path
            d="M154 146 C140 124 124 118 106 122 C124 129 140 136 154 146 Z"
            fill={inkSoft}
          />
        </svg>
      )}

      {watermark === "plum" && (
        <svg
          className="absolute right-0 bottom-0 h-48 w-52"
          style={{ opacity: isNight ? 0.19 : 0.16 }}
          viewBox="0 0 220 200"
          fill="none"
        >
          {/* Gnarled ink plum branch */}
          <path
            d="M220 170 Q180 154 148 130 Q120 110 86 118 Q62 122 44 108"
            stroke={inkColor}
            strokeWidth="4.2"
            strokeLinecap="round"
          />
          <path
            d="M150 131 Q136 104 118 82 Q106 68 92 64"
            stroke={inkColor}
            strokeWidth="2.6"
            strokeLinecap="round"
          />
          <path
            d="M182 154 Q174 126 184 96"
            stroke={inkSoft}
            strokeWidth="2.2"
            strokeLinecap="round"
          />
          {/* Subtle vermilion plum blossoms */}
          {[
            [118, 82, 5.5],
            [94, 65, 4.5],
            [86, 118, 5],
            [52, 112, 4],
            [184, 96, 5],
            [164, 134, 3.8],
          ].map(([cx, cy, r], idx) => (
            <g key={idx}>
              <circle cx={cx} cy={cy} r={r} fill={plumAccent} opacity="0.88" />
              <circle
                cx={cx + 2}
                cy={cy - 1}
                r={r * 0.45}
                fill={isNight ? "#f5ebd8" : "#fff8ec"}
                opacity="0.7"
              />
            </g>
          ))}
        </svg>
      )}
    </div>
  );
};

/**
 * Dry-brush ink calligraphy divider line (枯笔飞白分隔线) used in the Ink Wash header.
 */
export const InkBrushDivider: React.FC<{ variant?: string }> = ({ variant }) => {
  const color = variant === "songyan" ? "#cfc8ba" : "#3a342c";
  return (
    <svg
      className="h-[5px] w-full shrink-0"
      viewBox="0 0 400 6"
      preserveAspectRatio="none"
      aria-hidden="true"
    >
      <defs>
        <linearGradient id="bq-brush-fade" x1="0" y1="0" x2="1" y2="0">
          <stop offset="0%" stopColor={color} stopOpacity="0.04" />
          <stop offset="18%" stopColor={color} stopOpacity="0.34" />
          <stop offset="65%" stopColor={color} stopOpacity="0.22" />
          <stop offset="88%" stopColor={color} stopOpacity="0.08" />
          <stop offset="100%" stopColor={color} stopOpacity="0" />
        </linearGradient>
      </defs>
      <path
        d="M0 3 Q85 1.2 180 3.1 T360 2.6 L400 3"
        stroke="url(#bq-brush-fade)"
        strokeWidth="1.8"
        fill="none"
        strokeLinecap="round"
      />
    </svg>
  );
};

/**
 * Traditional Chinese vermilion square seal badge (朱砂小方印) for Pin / Lock / Urgent states.
 */
export const VermilionSeal: React.FC<{
  char: string;
  title?: string;
  onClick?: () => void;
  active?: boolean;
}> = ({ char, title, onClick, active = true }) => (
  <button
    type="button"
    onClick={onClick}
    title={title}
    className="bq-no-drag bq-seal-stamp cursor-pointer"
    style={{ opacity: active ? 1 : 0.32 }}
  >
    {char}
  </button>
);

/**
 * Pure vector SVG countryside celadon roof eaves + gently curling chimney smoke (青瓦炊烟).
 * Rendered at airy low opacity in the corner so note text stays crystal clear.
 */
export const CeladonSmokeDecorations: React.FC<{ tone?: string }> = ({
  tone = "celadon",
}) => {
  const palette: Record<string, { roof: string; smoke: string; hill: string }> = {
    celadon: { roof: "#1f5f56", smoke: "#4c8f85", hill: "#6ca69c" },
    yellow: { roof: "#1f5f56", smoke: "#4c8f85", hill: "#6ca69c" },
    mint: { roof: "#206644", smoke: "#4d9470", hill: "#73ae8e" },
    sky: { roof: "#24567e", smoke: "#5286ad", hill: "#78a4c5" },
    ivory: { roof: "#365f5b", smoke: "#638a85", hill: "#88a8a3" },
    sakura: { roof: "#755224", smoke: "#9e7d4f", hill: "#bba077" },
  };
  const colors = palette[tone] ?? palette.celadon;

  return (
    <div
      className="pointer-events-none absolute inset-0 overflow-hidden select-none"
      aria-hidden="true"
    >
      <svg
        className="absolute right-0 bottom-0 h-44 w-64"
        style={{ opacity: 0.13 }}
        viewBox="0 0 300 200"
        fill="none"
        preserveAspectRatio="xMaxYMax slice"
      >
        <defs>
          <linearGradient id="bq-smoke-grad" x1="0" y1="1" x2="0" y2="0">
            <stop offset="0%" stopColor={colors.smoke} stopOpacity="0.85" />
            <stop offset="55%" stopColor={colors.smoke} stopOpacity="0.42" />
            <stop offset="100%" stopColor={colors.smoke} stopOpacity="0" />
          </linearGradient>
          <linearGradient id="bq-hill-grad" x1="0" y1="0" x2="0" y2="1">
            <stop offset="0%" stopColor={colors.hill} stopOpacity="0.55" />
            <stop offset="100%" stopColor={colors.hill} stopOpacity="0.04" />
          </linearGradient>
        </defs>

        {/* Distant countryside misty hills */}
        <path
          d="M25 200 Q90 144 156 158 Q218 130 300 148 L300 200 Z"
          fill="url(#bq-hill-grad)"
        />

        {/* Soft curling cooking smoke rising from the cottage chimney */}
        <path
          d="M236 130 C234 114 249 106 244 88 C239 72 256 62 249 42 C245 30 254 20 262 12"
          stroke="url(#bq-smoke-grad)"
          strokeWidth="6.5"
          strokeLinecap="round"
        />
        <path
          d="M239 126 C246 112 234 98 248 82 C258 70 245 54 258 34"
          stroke="url(#bq-smoke-grad)"
          strokeWidth="3.2"
          strokeLinecap="round"
          opacity="0.7"
        />

        {/* Chimney */}
        <rect x="232" y="130" width="9" height="16" rx="1.2" fill={colors.roof} />

        {/* Countryside celadon tiled roofs (青瓦飞檐) */}
        <path
          d="M150 176 Q196 146 242 138 Q268 148 294 166 L284 170 Q258 154 240 148 Q200 156 160 180 Z"
          fill={colors.roof}
        />
        <path
          d="M174 176 L278 176 L278 200 L174 200 Z"
          fill={colors.roof}
          opacity="0.45"
        />
        {/* Secondary lower eave */}
        <path
          d="M104 188 Q138 168 174 165 Q194 173 212 184 L204 187 Q188 178 173 173 Q142 177 112 192 Z"
          fill={colors.roof}
          opacity="0.82"
        />
        {/* Warm tiny window pane */}
        <rect
          x="218"
          y="179"
          width="14"
          height="11"
          rx="1.5"
          fill="#ffffff"
          opacity="0.65"
        />
      </svg>
    </div>
  );
};
