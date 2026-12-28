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
 * Pure vector Tibetan Snow Mountain landscape scenery (雪域圣山):
 * - peaks (南迦雪峰): layered Himalayan ridges + snow-capped sunlit facets + plateau cloud mist
 * - lake  (圣湖倒影): twin snow peaks mirrored over a tranquil turquoise sacred lake
 * - flags (经幡山口): high mountain pass snow ridge with subtle 5-color Tibetan prayer flags
 * - none  (素雪): clean snow-sky backdrop
 * Zero SVG filters — butter-smooth on Windows transparent WebView2.
 */
export const TibetSnowDecorations: React.FC<{
  variant?: string;
  watermark?: string;
}> = ({ variant = "glacier", watermark = "peaks" }) => {
  if (watermark === "none") return null;
  const isStarry = variant === "starry" || variant === "night" || variant === "songyan";
  const isSunrise = variant === "sunrise";

  const farRidge = isStarry ? "#3b5678" : isSunrise ? "#909cb4" : "#8db7d6";
  const midRidge = isStarry ? "#2c4666" : isSunrise ? "#65748e" : "#568cb5";
  const nearRidge = isStarry ? "#1e334f" : isSunrise ? "#4b5a73" : "#346a94";
  const snowCap = isStarry ? "#dbeeff" : isSunrise ? "#f7c288" : "#ffffff";
  const snowHighlight = isStarry ? "#a8d2f4" : isSunrise ? "#ffe3c2" : "#eaf6ff";
  const lakeColor = isStarry ? "#35668c" : isSunrise ? "#688eb0" : "#4497bf";
  const cloudColor = isStarry ? "#9cc3e6" : isSunrise ? "#f5d7b8" : "#ffffff";

  return (
    <div
      className="pointer-events-none absolute inset-0 overflow-hidden select-none"
      aria-hidden="true"
    >
      {/* Subtle high-altitude starlight in Snow Night mode */}
      {isStarry && (
        <svg
          className="absolute top-12 right-4 h-24 w-48"
          style={{ opacity: 0.45 }}
          viewBox="0 0 200 100"
          fill="none"
        >
          <circle cx="32" cy="18" r="1.2" fill="#e6f4ff" />
          <circle cx="76" cy="28" r="0.9" fill="#b9dff8" />
          <circle cx="118" cy="14" r="1.5" fill="#ffffff" />
          <circle cx="154" cy="34" r="1.1" fill="#d8efff" />
          <circle cx="178" cy="16" r="0.9" fill="#b9dff8" />
          <circle cx="94" cy="48" r="0.8" fill="#d8efff" />
          <circle cx="142" cy="60" r="1" fill="#e6f4ff" />
        </svg>
      )}

      {watermark === "lake" ? (
        <svg
          className="absolute right-0 bottom-0 h-44 w-full max-w-[440px]"
          style={{ opacity: isStarry ? 0.34 : 0.24 }}
          viewBox="0 0 420 180"
          fill="none"
          preserveAspectRatio="xMaxYMax slice"
        >
          {/* Soaring plateau birds */}
          <path
            d="M226 42 Q232 37 238 41 Q244 37 250 42 M258 54 Q262 50 267 53 Q272 50 276 54"
            stroke={nearRidge}
            strokeWidth="1.5"
            strokeLinecap="round"
            opacity="0.7"
          />
          {/* Distant plateau ridge */}
          <path
            d="M30 124 L112 78 L168 102 L238 56 L304 94 L358 44 L420 96 L420 124 Z"
            fill={farRidge}
            opacity="0.65"
          />
          {/* Main twin Tibetan snow peaks */}
          <path
            d="M95 124 L196 52 L262 104 L334 36 L420 112 L420 124 Z"
            fill={midRidge}
          />
          {/* Crisp sunlit snow caps */}
          <path
            d="M196 52 L173 74 L188 70 L196 79 L208 69 L219 75 Z"
            fill={snowCap}
          />
          <path
            d="M334 36 L306 67 L322 62 L334 74 L348 61 L364 68 Z"
            fill={snowCap}
          />
          <path
            d="M334 36 L348 61 L364 68 L352 51 Z"
            fill={snowHighlight}
            opacity="0.75"
          />
          {/* Sacred turquoise lake & mirrored mountain reflection */}
          <rect x="0" y="124" width="420" height="56" fill={lakeColor} opacity="0.32" />
          <path
            d="M115 124 L196 164 L262 136 L334 172 L410 124 Z"
            fill={midRidge}
            opacity="0.28"
          />
          <path
            d="M138 136 H244 M276 144 H386 M182 156 H328 M94 166 H210"
            stroke={snowHighlight}
            strokeWidth="1.8"
            strokeLinecap="round"
            opacity="0.6"
          />
        </svg>
      ) : watermark === "flags" ? (
        <svg
          className="absolute right-0 bottom-0 h-44 w-full max-w-[440px]"
          style={{ opacity: isStarry ? 0.36 : 0.25 }}
          viewBox="0 0 420 180"
          fill="none"
          preserveAspectRatio="xMaxYMax slice"
        >
          {/* Distant snow mountain range */}
          <path
            d="M20 180 L118 112 L182 142 L266 66 L334 118 L384 82 L420 114 L420 180 Z"
            fill={farRidge}
            opacity="0.65"
          />
          <path
            d="M136 180 L254 74 L338 148 L392 98 L420 124 L420 180 Z"
            fill={midRidge}
          />
          <path
            d="M254 74 L228 102 L244 97 L255 109 L268 96 L282 103 Z"
            fill={snowCap}
          />
          <path
            d="M392 98 L374 116 L387 112 L396 120 L408 112 Z"
            fill={snowCap}
          />
          {/* Mountain pass pole & diagonal Lungta prayer flag line */}
          <line
            x1="404"
            y1="52"
            x2="404"
            y2="180"
            stroke={nearRidge}
            strokeWidth="2.5"
            strokeLinecap="round"
          />
          <path
            d="M148 168 Q276 112 404 60"
            stroke={nearRidge}
            strokeWidth="1.3"
            opacity="0.85"
          />
          {/* Subtle 5-color Tibetan prayer flags (Blue, White, Red, Green, Yellow) */}
          {[
            { x: 186, y: 151, color: "#2b78b8" },
            { x: 208, y: 141, color: "#f8fafc" },
            { x: 230, y: 132, color: "#cf4a3e" },
            { x: 252, y: 122, color: "#2f8f5b" },
            { x: 274, y: 113, color: "#e2a832" },
            { x: 296, y: 103, color: "#2b78b8" },
            { x: 318, y: 94, color: "#f8fafc" },
            { x: 340, y: 85, color: "#cf4a3e" },
            { x: 362, y: 76, color: "#2f8f5b" },
            { x: 382, y: 68, color: "#e2a832" },
          ].map((f, i) => (
            <polygon
              key={i}
              points={`${f.x},${f.y} ${f.x + 15},${f.y - 6} ${f.x + 17},${f.y + 8} ${f.x + 2},${f.y + 13}`}
              fill={f.color}
              opacity={isStarry ? 0.85 : 0.9}
            />
          ))}
        </svg>
      ) : (
        /* Default: 南迦雪峰 (Majestic Layered Tibetan Snow Peaks) */
        <svg
          className="absolute right-0 bottom-0 h-44 w-full max-w-[460px]"
          style={{ opacity: isStarry ? 0.36 : 0.25 }}
          viewBox="0 0 460 180"
          fill="none"
          preserveAspectRatio="xMaxYMax slice"
        >
          {/* Plateau sunrise halo in 日照金山 mode */}
          {isSunrise && (
            <circle cx="318" cy="48" r="34" fill="#f6b36b" opacity="0.32" />
          )}
          {/* Far misty Himalayan skyline */}
          <path
            d="M0 180 L74 128 L138 148 L212 96 L282 132 L352 74 L416 118 L460 92 L460 180 Z"
            fill={farRidge}
            opacity="0.55"
          />
          {/* Mid snow ridge */}
          <path
            d="M68 180 L176 96 L244 140 L328 46 L406 122 L460 88 L460 180 Z"
            fill={midRidge}
            opacity="0.82"
          />
          {/* Sunlit crisp snow facets on main summit (Namcha Barwa / Kailash) */}
          <path
            d="M328 46 L292 92 L314 84 L329 100 L347 82 L366 94 Z"
            fill={snowCap}
          />
          <path
            d="M328 46 L347 82 L366 94 L350 67 Z"
            fill={snowHighlight}
            opacity="0.8"
          />
          {/* Secondary peak snow cap */}
          <path
            d="M176 96 L151 122 L166 117 L177 127 L190 116 L202 122 Z"
            fill={snowCap}
            opacity="0.92"
          />
          {/* Foreground dark alpine foothills */}
          <path
            d="M180 180 L268 134 L344 162 L422 118 L460 144 L460 180 Z"
            fill={nearRidge}
            opacity="0.72"
          />
          {/* Drifting plateau cloud ribbon */}
          <path
            d="M110 146 Q188 136 266 146 Q336 154 412 140"
            stroke={cloudColor}
            strokeWidth="5"
            strokeLinecap="round"
            opacity="0.55"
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
