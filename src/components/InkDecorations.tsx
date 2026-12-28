import React from "react";

/**
 * Compact square stamp badge (for custom character seal on header or pinned state).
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
    style={{ opacity: active ? 1 : 0.35 }}
  >
    {char}
  </button>
);

/**
 * Lightweight pure vector SVG corner accent for Warm Tea (琥珀暖茶) skin.
 * Zero SVG filters — butter-smooth on Windows transparent WebView2.
 */
export const WarmTeaDecorations: React.FC<{
  variant?: string;
  watermark?: string;
}> = ({ variant = "day", watermark = "leaf" }) => {
  if (watermark === "none") return null;
  const isNight = variant === "night" || variant === "songyan";
  const stroke = isNight ? "#e09a6c" : "#9c562c";
  const soft = isNight ? "#c27d52" : "#c78556";

  return (
    <div
      className="pointer-events-none absolute inset-0 overflow-hidden select-none"
      aria-hidden="true"
    >
      {watermark === "cup" ? (
        <svg
          className="absolute right-1 bottom-1 h-36 w-44"
          style={{ opacity: isNight ? 0.14 : 0.11 }}
          viewBox="0 0 180 150"
          fill="none"
        >
          {/* Rising warm tea aroma */}
          <path
            d="M84 62 C80 48 92 42 88 28 M104 60 C100 46 112 38 108 22 M122 64 C118 52 128 46 125 34"
            stroke={soft}
            strokeWidth="3"
            strokeLinecap="round"
          />
          {/* Minimal tea cup silhouette */}
          <path
            d="M64 74 H140 V106 C140 124 124 134 102 134 C80 134 64 124 64 106 Z"
            fill={stroke}
          />
          <path
            d="M140 84 H152 C160 84 164 90 164 98 C164 106 160 112 152 112 H140"
            stroke={stroke}
            strokeWidth="5"
            strokeLinecap="round"
          />
          <ellipse cx="102" cy="138" rx="48" ry="5" fill={soft} opacity="0.6" />
        </svg>
      ) : (
        <svg
          className="absolute right-0 bottom-0 h-40 w-44"
          style={{ opacity: isNight ? 0.14 : 0.12 }}
          viewBox="0 0 180 160"
          fill="none"
        >
          {/* Minimal botanical tea twig */}
          <path
            d="M172 156 Q142 120 114 82 Q96 58 76 34"
            stroke={stroke}
            strokeWidth="3"
            strokeLinecap="round"
          />
          <path
            d="M122 92 C98 84 82 94 72 110 C94 112 112 104 122 92 Z"
            fill={stroke}
          />
          <path
            d="M106 70 C114 48 132 38 150 40 C142 58 126 68 106 70 Z"
            fill={soft}
          />
          <path
            d="M86 48 C64 46 50 58 44 74 C64 74 78 64 86 48 Z"
            fill={soft}
            opacity="0.85"
          />
        </svg>
      )}
    </div>
  );
};

/**
 * Pure vector SVG countryside celadon decorations (青瓦炊烟):
 * - smoke  (炊烟农舍): tiled eaves + curling chimney smoke + distant misty hills
 * - bridge (江南小桥): stone arch bridge + misty river ripples + willow twigs
 * - rice   (稻田清风): swaying countryside rice stalks + gentle wind ribbons
 * - none   (素青无印): clean celadon sheet
 */
export const CeladonSmokeDecorations: React.FC<{
  tone?: string;
  watermark?: string;
}> = ({ tone = "celadon", watermark = "smoke" }) => {
  if (watermark === "none") return null;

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
      {watermark === "bridge" ? (
        <svg
          className="absolute right-0 bottom-0 h-44 w-64"
          style={{ opacity: 0.14 }}
          viewBox="0 0 300 200"
          fill="none"
          preserveAspectRatio="xMaxYMax slice"
        >
          <path
            d="M275 8 Q262 56 268 104 M288 16 Q278 64 282 114 M258 4 Q248 44 252 84"
            stroke={colors.smoke}
            strokeWidth="2"
            strokeLinecap="round"
            opacity="0.7"
          />
          <path
            d="M72 178 Q166 112 272 178 L272 200 L226 200 C216 164 134 164 124 200 L72 200 Z"
            fill={colors.roof}
          />
          <path
            d="M84 166 Q168 106 264 166"
            stroke={colors.roof}
            strokeWidth="2.4"
            strokeLinecap="round"
            opacity="0.7"
          />
          <path
            d="M98 188 Q145 184 195 189 M130 195 Q176 192 228 196"
            stroke={colors.smoke}
            strokeWidth="2.2"
            strokeLinecap="round"
            opacity="0.65"
          />
        </svg>
      ) : watermark === "rice" ? (
        <svg
          className="absolute right-0 bottom-0 h-44 w-64"
          style={{ opacity: 0.14 }}
          viewBox="0 0 300 200"
          fill="none"
          preserveAspectRatio="xMaxYMax slice"
        >
          <path
            d="M40 200 Q135 158 300 176 L300 200 Z"
            fill={colors.hill}
            opacity="0.45"
          />
          <path
            d="M90 88 Q148 76 196 90 Q232 98 272 82"
            stroke={colors.smoke}
            strokeWidth="2.4"
            strokeLinecap="round"
            opacity="0.6"
          />
          <path
            d="M124 108 Q182 98 242 110"
            stroke={colors.smoke}
            strokeWidth="1.8"
            strokeLinecap="round"
            opacity="0.48"
          />
          {[
            [206, 200, 198, 126, 174, 114],
            [228, 200, 224, 118, 200, 104],
            [250, 200, 248, 130, 226, 118],
            [272, 200, 268, 112, 244, 96],
          ].map(([x0, y0, cx, cy, x1, y1], i) => (
            <g key={i}>
              <path
                d={`M${x0} ${y0} Q${cx} ${cy} ${x1} ${y1}`}
                stroke={colors.roof}
                strokeWidth="2.4"
                strokeLinecap="round"
              />
              <ellipse
                cx={x1 + 6}
                cy={y1 + 2}
                rx="9"
                ry="3.4"
                transform={`rotate(-22 ${x1 + 6} ${y1 + 2})`}
                fill={colors.roof}
                opacity="0.85"
              />
            </g>
          ))}
        </svg>
      ) : (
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
          <path
            d="M25 200 Q90 144 156 158 Q218 130 300 148 L300 200 Z"
            fill="url(#bq-hill-grad)"
          />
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
          <rect x="232" y="130" width="9" height="16" rx="1.2" fill={colors.roof} />
          <path
            d="M150 176 Q196 146 242 138 Q268 148 294 166 L284 170 Q258 154 240 148 Q200 156 160 180 Z"
            fill={colors.roof}
          />
          <path
            d="M174 176 L278 176 L278 200 L174 200 Z"
            fill={colors.roof}
            opacity="0.45"
          />
          <path
            d="M104 188 Q138 168 174 165 Q194 173 212 184 L204 187 Q188 178 173 173 Q142 177 112 192 Z"
            fill={colors.roof}
            opacity="0.82"
          />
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
      )}
    </div>
  );
};
