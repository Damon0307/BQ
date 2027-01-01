import React, { useEffect, useMemo, useRef, useState } from "react";
import { RefreshCw } from "lucide-react";
import {
  buildIntradaySvgGeometry,
  clientXToSvgX,
  findNearestIntradayIndex,
  formatAxisVolume,
  MappedIntradayPoint,
  VolumeBarDirection,
} from "../lib/intradayChart";
import { formatVolumeLots } from "../lib/marketUtils";
import {
  MarketChartScaleMode,
  MarketColorScheme,
  PriceAlert,
  StockIntraday,
} from "../types";

const SCALE_OPTIONS: { id: MarketChartScaleMode; label: string; title: string }[] = [
  { id: "auto", label: "自适应", title: "自动放大日内波动区间，避免横条成直线" },
  { id: "symmetric", label: "昨收对称", title: "以昨收价为中心上下对称展开" },
  { id: "limit", label: "涨跌停", title: "按该板块涨跌停幅度（±5%/10%/20%/30%）固定比例" },
];

function getStrokeColors(
  delta: number,
  colorScheme: MarketColorScheme | string = "soft-cn",
  isDarkTheme = false
): { stroke: string; fill: string } {
  if (colorScheme === "mono" || Math.abs(delta) < 1e-6) {
    return {
      stroke: isDarkTheme ? "#a8b3c2" : "#5a6875",
      fill: isDarkTheme ? "rgba(168,179,194,0.18)" : "rgba(90,104,117,0.12)",
    };
  }
  const up = {
    stroke: isDarkTheme ? "#de827c" : "#b8443f",
    fill: isDarkTheme ? "rgba(222,130,124,0.22)" : "rgba(184,68,63,0.14)",
  };
  const down = {
    stroke: isDarkTheme ? "#6cbf9a" : "#287a59",
    fill: isDarkTheme ? "rgba(108,191,154,0.22)" : "rgba(40,122,89,0.14)",
  };
  if (colorScheme === "soft-us") {
    return delta > 0 ? down : up;
  }
  return delta > 0 ? up : down;
}

function formatPricePrec(price: number): string {
  if (!Number.isFinite(price)) return "--";
  return price >= 100 ? price.toFixed(1) : price.toFixed(2);
}

interface MiniIntradaySparklineProps {
  symbol: string;
  series?: StockIntraday | null;
  prevClose?: number;
  colorScheme?: MarketColorScheme | string;
  isDarkTheme?: boolean;
  change?: number;
  mode?: MarketChartScaleMode;
}

export const MiniIntradaySparkline: React.FC<MiniIntradaySparklineProps> = ({
  symbol,
  series,
  prevClose = 0,
  colorScheme = "soft-cn",
  isDarkTheme = false,
  change = 0,
  mode = "auto",
}) => {
  const points = series?.points ?? [];
  const effectivePrev =
    series && series.prev_close > 0 ? series.prev_close : prevClose;

  const geo = useMemo(() => {
    if (points.length === 0) return null;
    return buildIntradaySvgGeometry({
      points,
      prevClose: effectivePrev,
      mode,
      symbol,
      compact: true,
      width: 78,
      height: 30,
      padX: 2,
      padY: 3,
    });
  }, [points, effectivePrev, mode, symbol]);

  if (!geo || !geo.lastPoint) {
    return (
      <div
        data-bq-sparkline={symbol}
        className="flex h-[30px] w-[78px] items-center justify-center font-mono text-[10px] opacity-40"
      >
        --
      </div>
    );
  }

  const lastDelta =
    effectivePrev > 0 ? geo.lastPoint.price - effectivePrev : change;
  const colors = getStrokeColors(lastDelta, colorScheme, isDarkTheme);
  const gradId = `bq-spark-${symbol.replace(/[^a-zA-Z0-9_-]/g, "")}`;
  const refLineColor = isDarkTheme ? "rgba(255,255,255,0.28)" : "rgba(0,0,0,0.22)";

  return (
    <svg
      data-bq-sparkline={symbol}
      width={78}
      height={30}
      viewBox="0 0 78 30"
      className="block overflow-visible"
      aria-label={`${symbol} 分时缩略图`}
    >
      <defs>
        <linearGradient id={gradId} x1="0" y1="0" x2="0" y2="1">
          <stop offset="0%" stopColor={colors.stroke} stopOpacity={isDarkTheme ? 0.28 : 0.2} />
          <stop offset="100%" stopColor={colors.stroke} stopOpacity={0.01} />
        </linearGradient>
      </defs>

      {geo.refY !== null ? (
        <line
          x1={1}
          y1={geo.refY}
          x2={77}
          y2={geo.refY}
          stroke={refLineColor}
          strokeWidth={0.9}
          strokeDasharray="2 2"
        />
      ) : (
        <line
          x1={2}
          y1={geo.domain.refPosition === "above" ? 1.5 : 28.5}
          x2={76}
          y2={geo.domain.refPosition === "above" ? 1.5 : 28.5}
          stroke={colors.stroke}
          strokeOpacity={0.45}
          strokeWidth={1}
          strokeDasharray="1.5 2.5"
        />
      )}

      {geo.areaPath && <path d={geo.areaPath} fill={`url(#${gradId})`} />}
      <path
        d={geo.linePath}
        fill="none"
        stroke={colors.stroke}
        strokeWidth={1.45}
        strokeLinejoin="round"
        strokeLinecap="round"
      />
      <circle
        cx={geo.lastPoint.x}
        cy={geo.lastPoint.y}
        r={1.8}
        fill={colors.stroke}
      />
    </svg>
  );
};

interface ExpandedIntradayChartProps {
  symbol: string;
  series?: StockIntraday | null;
  loading?: boolean;
  fallbackPrevClose?: number;
  activeAlerts?: PriceAlert[];
  colorScheme?: MarketColorScheme | string;
  isDarkTheme?: boolean;
  change?: number;
  scaleMode: MarketChartScaleMode;
  onScaleModeChange: (mode: MarketChartScaleMode) => void;
  onRefresh?: () => void;
}

function getVolumeBarColor(
  dir: VolumeBarDirection,
  colorScheme: MarketColorScheme | string = "soft-cn",
  isDarkTheme = false
): string {
  if (colorScheme === "mono" || dir === "flat") {
    return isDarkTheme ? "#8e9aa8" : "#7c8996";
  }
  const upColor = isDarkTheme ? "#de827c" : "#b8443f";
  const downColor = isDarkTheme ? "#6cbf9a" : "#287a59";
  if (colorScheme === "soft-us") {
    return dir === "up" ? downColor : upColor;
  }
  return dir === "up" ? upColor : downColor;
}

const DEFAULT_CHART_W = 600;
const PAD_LEFT = 54;
const PAD_RIGHT = 52;
const PAD_TOP = 10;
const PRICE_H = 114;
const VOL_GAP = 14;
const VOL_H = 42;
const TIME_AXIS_H = 20;

export const ExpandedIntradayChart: React.FC<ExpandedIntradayChartProps> = ({
  symbol,
  series,
  loading = false,
  fallbackPrevClose = 0,
  activeAlerts = [],
  colorScheme = "soft-cn",
  isDarkTheme = false,
  change = 0,
  scaleMode,
  onScaleModeChange,
  onRefresh,
}) => {
  const [hoverIdx, setHoverIdx] = useState<number | null>(null);
  const [containerWidth, setContainerWidth] = useState<number>(DEFAULT_CHART_W);
  const plotWrapRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    const el = plotWrapRef.current;
    if (!el) return;
    const syncWidth = () => {
      const next = Math.round(el.getBoundingClientRect().width);
      if (next >= 240) {
        setContainerWidth((prev) => (Math.abs(prev - next) >= 1 ? next : prev));
      }
    };
    syncWidth();
    if (typeof ResizeObserver === "undefined") return;
    const ro = new ResizeObserver(syncWidth);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  const svgW = Math.max(300, containerWidth);
  const points = series?.points ?? [];
  const effectivePrev =
    series && series.prev_close > 0 ? series.prev_close : fallbackPrevClose;

  const priceBottom = PAD_TOP + PRICE_H;
  const volTop = priceBottom + VOL_GAP;
  const volBottom = volTop + VOL_H;

  const geo = useMemo(() => {
    if (points.length === 0) return null;
    return buildIntradaySvgGeometry({
      points,
      prevClose: effectivePrev,
      mode: scaleMode,
      symbol,
      compact: false,
      width: svgW,
      height: priceBottom,
      padLeft: PAD_LEFT,
      padRight: PAD_RIGHT,
      padTop: PAD_TOP,
      padBottom: 0,
    });
  }, [points, effectivePrev, scaleMode, symbol, svgW, priceBottom]);

  const hasVolume = Boolean(geo?.hasVolume);
  const totalH = (hasVolume ? volBottom : priceBottom) + TIME_AXIS_H;
  const usableW = Math.max(1, svgW - PAD_LEFT - PAD_RIGHT);
  const usableH = PRICE_H;
  const barW = Math.max(1.2, Math.min(3.2, (usableW / 240) * 0.72));

  const lastDelta =
    geo && geo.lastPoint && effectivePrev > 0
      ? geo.lastPoint.price - effectivePrev
      : change;
  const colors = getStrokeColors(lastDelta, colorScheme, isDarkTheme);
  const avgColor = isDarkTheme ? "#e3b35c" : "#b7791f";
  const gridColor = isDarkTheme ? "rgba(255,255,255,0.10)" : "rgba(0,0,0,0.08)";
  const textMuted = isDarkTheme ? "rgba(255,255,255,0.58)" : "rgba(0,0,0,0.52)";
  const gradId = `bq-intraday-full-${symbol.replace(/[^a-zA-Z0-9_-]/g, "")}`;

  const activePoint: MappedIntradayPoint | null =
    geo && hoverIdx !== null && geo.mappedPoints[hoverIdx]
      ? geo.mappedPoints[hoverIdx]
      : geo?.lastPoint ?? null;

  const activeDelta =
    activePoint && effectivePrev > 0 ? activePoint.price - effectivePrev : lastDelta;
  const activeColors = getStrokeColors(activeDelta, colorScheme, isDarkTheme);

  const handleMouseMove = (e: React.MouseEvent<SVGSVGElement>) => {
    if (!geo || geo.mappedPoints.length === 0) return;
    const relX = clientXToSvgX(e.currentTarget, e.clientX, e.clientY, svgW);
    const idx = findNearestIntradayIndex(geo.mappedPoints, relX);
    setHoverIdx(idx);
  };

  const priceAlertsInRange = useMemo(() => {
    if (!geo) return [];
    const span = Math.max(1e-6, geo.domain.yMax - geo.domain.yMin);
    return activeAlerts
      .filter((a) => a.enabled && (a.condition === "price_gte" || a.condition === "price_lte"))
      .filter((a) => a.threshold >= geo.domain.yMin && a.threshold <= geo.domain.yMax)
      .map((a) => ({
        id: a.id,
        label: `${a.condition === "price_gte" ? "≥" : "≤"}${a.threshold.toFixed(2)}`,
        y: PAD_TOP + (1 - (a.threshold - geo.domain.yMin) / span) * usableH,
      }))
      .slice(0, 3);
  }, [activeAlerts, geo, usableH]);

  const activePct =
    activePoint && effectivePrev > 0
      ? ((activePoint.price - effectivePrev) / effectivePrev) * 100
      : null;

  const middayX = PAD_LEFT + (120.5 / 240) * usableW;
  const plotBottom = hasVolume ? volBottom : priceBottom;

  return (
    <div
      data-bq-intraday-chart={symbol}
      className="mb-2.5 rounded-lg border px-3 py-2"
      style={{
        borderColor: "var(--bq-border)",
        background: "var(--bq-surface)",
      }}
    >
      {/* Header Row: Readout + Zoom Badge + Scale Mode Switcher */}
      <div className="mb-1.5 flex flex-wrap items-center justify-between gap-2 text-[11px]">
        <div className="flex flex-wrap items-center gap-2 font-mono tabular-nums">
          <span className="font-sans font-semibold opacity-90">分时走势</span>
          {series?.trade_date && <span className="opacity-55">{series.trade_date}</span>}
          {activePoint && (
            <>
              <span className="opacity-70">{activePoint.time}</span>
              <span className="font-semibold" style={{ color: activeColors.stroke }}>
                {activePoint.price.toFixed(2)}
              </span>
              {activePct !== null && (
                <span style={{ color: activeColors.stroke }}>
                  ({activePct >= 0 ? "+" : ""}
                  {activePct.toFixed(2)}%)
                </span>
              )}
              {activePoint.avgPrice !== null && (
                <span style={{ color: avgColor }}>
                  均 {activePoint.avgPrice.toFixed(2)}
                </span>
              )}
              {activePoint.volume !== null && activePoint.volume > 0 && (
                <span className="opacity-75">
                  量 {formatVolumeLots(activePoint.volume)}
                </span>
              )}
            </>
          )}
          {geo && scaleMode === "auto" && !geo.domain.refInRange && (
            <span
              className="rounded px-1.5 py-0.5 font-sans text-[10px]"
              style={{
                background: "var(--bq-accent-soft)",
                color: "var(--bq-accent)",
              }}
              title="当前股价较昨收偏离较大，已自动放大日内波动区间以便观察细节；可切换「昨收对称」查看全貌"
            >
              已放大区间 · 昨收 {effectivePrev.toFixed(2)}
            </span>
          )}
        </div>

        <div className="flex items-center gap-1.5">
          <div
            data-bq-chart-scale="true"
            className="flex items-center overflow-hidden rounded-md border"
            style={{
              borderColor: "var(--bq-border)",
              background: "var(--bq-bg)",
            }}
          >
            {SCALE_OPTIONS.map((opt) => {
              const active = scaleMode === opt.id;
              return (
                <button
                  key={opt.id}
                  type="button"
                  title={opt.title}
                  onClick={() => onScaleModeChange(opt.id)}
                  className="px-2 py-0.5 text-[10.5px] transition cursor-pointer whitespace-nowrap"
                  style={{
                    background: active ? "var(--bq-accent-soft)" : "transparent",
                    color: active ? "var(--bq-accent)" : "var(--bq-text)",
                    fontWeight: active ? 600 : 400,
                  }}
                >
                  {opt.label}
                </button>
              );
            })}
          </div>
          {onRefresh && (
            <button
              type="button"
              onClick={onRefresh}
              title="刷新分时图"
              className="rounded p-1 opacity-65 transition hover:bg-black/10 hover:opacity-100 cursor-pointer"
            >
              <RefreshCw size={12} className={loading ? "animate-spin" : ""} />
            </button>
          )}
        </div>
      </div>

      {/* SVG Plot (1:1 width with host container so hover crosshair aligns pixel-for-pixel) */}
      <div ref={plotWrapRef} className="w-full">
        {!geo ? (
          <div className="flex h-[120px] items-center justify-center text-xs opacity-55">
            {loading ? "正在加载分时数据..." : "暂无分时数据（可稍后点击右上角刷新重试）"}
          </div>
        ) : (
          <svg
            viewBox={`0 0 ${svgW} ${totalH}`}
            width="100%"
            height={totalH}
            className="block w-full select-none"
            onMouseMove={handleMouseMove}
            onMouseLeave={() => setHoverIdx(null)}
          >
            <defs>
              <linearGradient id={gradId} x1="0" y1="0" x2="0" y2="1">
                <stop offset="0%" stopColor={colors.stroke} stopOpacity={isDarkTheme ? 0.25 : 0.16} />
                <stop offset="100%" stopColor={colors.stroke} stopOpacity={0.01} />
              </linearGradient>
            </defs>

            {/* Horizontal Grid & Left/Right Axis Labels */}
            {[0, 0.5, 1].map((t) => {
              const y = PAD_TOP + t * usableH;
              const val = geo.domain.yMax - t * (geo.domain.yMax - geo.domain.yMin);
              const pctVal = effectivePrev > 0 ? ((val - effectivePrev) / effectivePrev) * 100 : 0;
              return (
                <g key={t}>
                  <line
                    x1={PAD_LEFT}
                    y1={y}
                    x2={svgW - PAD_RIGHT}
                    y2={y}
                    stroke={gridColor}
                    strokeWidth={1}
                  />
                  <text
                    x={PAD_LEFT - 6}
                    y={y + 3.5}
                    textAnchor="end"
                    fontSize={10}
                    fill={textMuted}
                    fontFamily="ui-monospace, SFMono-Regular, monospace"
                  >
                    {formatPricePrec(val)}
                  </text>
                  {effectivePrev > 0 && (
                    <text
                      x={svgW - PAD_RIGHT + 6}
                      y={y + 3.5}
                      textAnchor="start"
                      fontSize={10}
                      fill={textMuted}
                      fontFamily="ui-monospace, SFMono-Regular, monospace"
                    >
                      {pctVal >= 0 ? "+" : ""}
                      {pctVal.toFixed(2)}%
                    </text>
                  )}
                </g>
              );
            })}

            {/* Midday Divider (11:30 / 13:00) */}
            <line
              x1={middayX}
              y1={PAD_TOP}
              x2={middayX}
              y2={plotBottom}
              stroke={gridColor}
              strokeWidth={1}
              strokeDasharray="3 3"
            />

            {/* Prev Close Dashed Reference Line */}
            {geo.refY !== null && (
              <line
                x1={PAD_LEFT}
                y1={geo.refY}
                x2={svgW - PAD_RIGHT}
                y2={geo.refY}
                stroke={isDarkTheme ? "rgba(255,255,255,0.34)" : "rgba(0,0,0,0.28)"}
                strokeWidth={1}
                strokeDasharray="4 3"
              />
            )}

            {/* Active Price Alerts Inside Y-Domain */}
            {priceAlertsInRange.map((al) => (
              <g key={al.id}>
                <line
                  x1={PAD_LEFT}
                  y1={al.y}
                  x2={svgW - PAD_RIGHT}
                  y2={al.y}
                  stroke="var(--bq-accent)"
                  strokeOpacity={0.6}
                  strokeWidth={1}
                  strokeDasharray="2 3"
                />
                <text
                  x={PAD_LEFT + 4}
                  y={Math.max(PAD_TOP + 8, al.y - 3)}
                  fontSize={9}
                  fill="var(--bq-accent)"
                  fontFamily="ui-monospace, SFMono-Regular, monospace"
                >
                  提醒 {al.label}
                </text>
              </g>
            ))}

            {/* Area Fill & Price Line */}
            {geo.areaPath && <path d={geo.areaPath} fill={`url(#${gradId})`} />}
            {geo.avgPath && (
              <path
                d={geo.avgPath}
                fill="none"
                stroke={avgColor}
                strokeWidth={1.15}
                strokeLinejoin="round"
                strokeLinecap="round"
                opacity={0.9}
              />
            )}
            <path
              d={geo.linePath}
              fill="none"
              stroke={colors.stroke}
              strokeWidth={1.75}
              strokeLinejoin="round"
              strokeLinecap="round"
            />

            {/* Bottom Volume Sub-panel */}
            {hasVolume && (
              <g data-bq-intraday-volume="true">
                <line
                  x1={PAD_LEFT}
                  y1={volTop}
                  x2={svgW - PAD_RIGHT}
                  y2={volTop}
                  stroke={gridColor}
                  strokeWidth={1}
                />
                <line
                  x1={PAD_LEFT}
                  y1={volBottom}
                  x2={svgW - PAD_RIGHT}
                  y2={volBottom}
                  stroke={gridColor}
                  strokeWidth={1}
                />
                <text
                  x={PAD_LEFT - 6}
                  y={volTop + 8}
                  textAnchor="end"
                  fontSize={9}
                  fill={textMuted}
                  fontFamily="ui-monospace, SFMono-Regular, monospace"
                >
                  {formatAxisVolume(geo.maxVolume)}
                </text>
                <text
                  x={PAD_LEFT - 6}
                  y={volBottom - 1}
                  textAnchor="end"
                  fontSize={9}
                  fill={textMuted}
                  fontFamily="ui-monospace, SFMono-Regular, monospace"
                >
                  手
                </text>
                {geo.mappedPoints.map((pt, i) => {
                  if (pt.volume === null || pt.volume <= 0) return null;
                  const h = Math.max(1, (pt.volume / geo.maxVolume) * (VOL_H - 2));
                  return (
                    <rect
                      key={`${pt.time}-${i}`}
                      x={Number((pt.x - barW / 2).toFixed(2))}
                      y={Number((volBottom - h).toFixed(2))}
                      width={Number(barW.toFixed(2))}
                      height={Number(h.toFixed(2))}
                      rx={0.5}
                      fill={getVolumeBarColor(pt.volumeDirection, colorScheme, isDarkTheme)}
                      opacity={hoverIdx === i ? 1 : 0.72}
                    />
                  );
                })}
              </g>
            )}

            {/* Time Axis Labels */}
            {[
              { label: "09:30", x: PAD_LEFT, anchor: "start" as const },
              { label: "10:30", x: PAD_LEFT + (60 / 240) * usableW, anchor: "middle" as const },
              { label: "11:30/13:00", x: middayX, anchor: "middle" as const },
              { label: "14:00", x: PAD_LEFT + (181 / 240) * usableW, anchor: "middle" as const },
              { label: "15:00", x: svgW - PAD_RIGHT, anchor: "end" as const },
            ].map((tick) => (
              <text
                key={tick.label}
                x={tick.x}
                y={totalH - 5}
                textAnchor={tick.anchor}
                fontSize={9.5}
                fill={textMuted}
                fontFamily="ui-monospace, SFMono-Regular, monospace"
              >
                {tick.label}
              </text>
            ))}

            {/* Interactive Hover Crosshair (spans price + volume sub-panel seamlessly) */}
            {hoverIdx !== null && geo.mappedPoints[hoverIdx] && (
              <g pointerEvents="none" data-bq-crosshair="true" data-bq-crosshair-x={geo.mappedPoints[hoverIdx].x}>
                <line
                  x1={geo.mappedPoints[hoverIdx].x}
                  y1={PAD_TOP}
                  x2={geo.mappedPoints[hoverIdx].x}
                  y2={plotBottom}
                  stroke={isDarkTheme ? "rgba(255,255,255,0.38)" : "rgba(0,0,0,0.32)"}
                  strokeWidth={1}
                  strokeDasharray="2 2"
                />
                <circle
                  cx={geo.mappedPoints[hoverIdx].x}
                  cy={geo.mappedPoints[hoverIdx].y}
                  r={3.2}
                  fill={activeColors.stroke}
                  stroke={isDarkTheme ? "#1f2429" : "#ffffff"}
                  strokeWidth={1.2}
                />
              </g>
            )}
          </svg>
        )}
      </div>
    </div>
  );
};
