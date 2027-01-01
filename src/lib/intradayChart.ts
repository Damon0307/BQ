import { IntradayPoint, MarketChartScaleMode } from "../types";

export interface ChartDomain {
  yMin: number;
  yMax: number;
  refPrice: number;
  refInRange: boolean;
  refPosition: "in" | "above" | "below";
  dataMin: number;
  dataMax: number;
}

export type VolumeBarDirection = "up" | "down" | "flat";

export interface MappedIntradayPoint {
  x: number;
  y: number;
  avgY: number | null;
  time: string;
  price: number;
  avgPrice: number | null;
  volume: number | null;
  volumeDirection: VolumeBarDirection;
}

export interface IntradaySvgGeometry {
  domain: ChartDomain;
  linePath: string;
  areaPath: string;
  avgPath: string;
  refY: number | null;
  mappedPoints: MappedIntradayPoint[];
  lastPoint: MappedIntradayPoint | null;
  maxVolume: number;
  hasVolume: boolean;
}

/**
 * Maps A-share session time ("HH:MM") into a continuous 0..240 slot index:
 * 09:30..11:30 -> 0..120, 13:00..15:00 -> 121..240.
 */
export function aShareMinuteIndex(hhmm: string): number {
  const parts = hhmm.trim().split(":");
  if (parts.length < 2) return 0;
  const h = Number(parts[0]);
  const m = Number(parts[1]);
  if (!Number.isFinite(h) || !Number.isFinite(m)) return 0;
  const mins = h * 60 + m;
  if (mins <= 9 * 60 + 30) return 0;
  if (mins <= 11 * 60 + 30) return mins - (9 * 60 + 30);
  if (mins < 13 * 60) return 120;
  if (mins <= 15 * 60) return Math.round(121 + ((mins - 13 * 60) / 120) * 119);
  return 240;
}

/** Returns standard A-share daily price limit ratio for `limit` scale mode. */
export function getBoardLimitRatio(symbol: string): number {
  const lower = symbol.trim().toLowerCase();
  if (lower.startsWith("sh000") || lower.startsWith("sz399")) return 0.05;
  if (lower.startsWith("bj")) return 0.30;
  if (lower.startsWith("sz300") || lower.startsWith("sz301") || lower.startsWith("sh688")) {
    return 0.20;
  }
  return 0.10;
}

/**
 * Computes Y-axis domain that avoids flattening small intraday movements
 * inside narrow horizontal strips (`auto`), while offering `symmetric` and `limit` modes.
 */
export function computeChartDomain(
  points: IntradayPoint[],
  prevClose: number,
  mode: MarketChartScaleMode,
  symbol: string,
  compact: boolean
): ChartDomain {
  const validPrices = points
    .map((p) => p.price)
    .filter((p) => Number.isFinite(p) && p > 0);
  const validAvg = points
    .map((p) => p.avg_price)
    .filter((p): p is number => p != null && Number.isFinite(p) && p > 0);

  const fallbackRef =
    Number.isFinite(prevClose) && prevClose > 0
      ? prevClose
      : validPrices[0] ?? 1;

  if (validPrices.length === 0) {
    const half = Math.max(fallbackRef * 0.01, 0.02);
    return {
      yMin: fallbackRef - half,
      yMax: fallbackRef + half,
      refPrice: fallbackRef,
      refInRange: true,
      refPosition: "in",
      dataMin: fallbackRef,
      dataMax: fallbackRef,
    };
  }

  let dataMin = Math.min(...validPrices);
  let dataMax = Math.max(...validPrices);
  if (!compact && validAvg.length > 0) {
    dataMin = Math.min(dataMin, ...validAvg);
    dataMax = Math.max(dataMax, ...validAvg);
  }
  const refPrice = fallbackRef;
  const rawSpan = Math.max(0, dataMax - dataMin);

  if (mode === "symmetric") {
    const maxDev = Math.max(
      Math.abs(dataMax - refPrice),
      Math.abs(dataMin - refPrice),
      refPrice * 0.005,
      0.02
    );
    const half = maxDev * 1.12;
    return {
      yMin: refPrice - half,
      yMax: refPrice + half,
      refPrice,
      refInRange: true,
      refPosition: "in",
      dataMin,
      dataMax,
    };
  }

  if (mode === "limit") {
    const half = Math.max(
      refPrice * getBoardLimitRatio(symbol),
      Math.abs(dataMax - refPrice),
      Math.abs(dataMin - refPrice),
      0.02
    );
    return {
      yMin: refPrice - half,
      yMax: refPrice + half,
      refPrice,
      refInRange: true,
      refPosition: "in",
      dataMin,
      dataMax,
    };
  }

  // `auto` mode (anti-flat-line default): zoom tightly around intraday range so small waves stay legible.
  const minSpan = compact
    ? Math.max(refPrice * 0.0016, 0.02)
    : Math.max(refPrice * 0.004, 0.04);

  let lo = dataMin;
  let hi = dataMax;
  const effectiveForRef = Math.max(rawSpan, minSpan);
  if (compact) {
    if (
      refPrice >= dataMin - effectiveForRef * 0.35 &&
      refPrice <= dataMax + effectiveForRef * 0.35
    ) {
      lo = Math.min(lo, refPrice);
      hi = Math.max(hi, refPrice);
    }
  } else {
    const mid = (dataMin + dataMax) / 2;
    if (Math.abs(mid - refPrice) <= Math.max(rawSpan * 1.15, refPrice * 0.008)) {
      lo = Math.min(lo, refPrice);
      hi = Math.max(hi, refPrice);
    }
  }

  const combinedSpan = hi - lo;
  if (combinedSpan < minSpan) {
    const center = (hi + lo) / 2;
    lo = center - minSpan / 2;
    hi = center + minSpan / 2;
  }

  const pad = Math.max((hi - lo) * 0.12, minSpan * 0.15);
  const yMin = lo - pad;
  const yMax = hi + pad;
  const refPosition: "in" | "above" | "below" =
    refPrice > yMax ? "above" : refPrice < yMin ? "below" : "in";

  return {
    yMin,
    yMax,
    refPrice,
    refInRange: refPosition === "in",
    refPosition,
    dataMin,
    dataMax,
  };
}

export function buildIntradaySvgGeometry(options: {
  points: IntradayPoint[];
  prevClose: number;
  mode: MarketChartScaleMode;
  symbol: string;
  compact: boolean;
  width: number;
  height: number;
  padX?: number;
  padY?: number;
  padLeft?: number;
  padRight?: number;
  padTop?: number;
  padBottom?: number;
}): IntradaySvgGeometry {
  const {
    points,
    prevClose,
    mode,
    symbol,
    compact,
    width,
    height,
  } = options;
  const padLeft = options.padLeft ?? options.padX ?? 2;
  const padRight = options.padRight ?? options.padX ?? 2;
  const padTop = options.padTop ?? options.padY ?? 2;
  const padBottom = options.padBottom ?? options.padY ?? 2;

  const usableW = Math.max(1, width - padLeft - padRight);
  const usableH = Math.max(1, height - padTop - padBottom);
  const domain = computeChartDomain(points, prevClose, mode, symbol, compact);
  const span = Math.max(1e-6, domain.yMax - domain.yMin);

  const mapY = (price: number): number => {
    const ratio = (price - domain.yMin) / span;
    const clamped = Math.max(0, Math.min(1, ratio));
    return padTop + (1 - clamped) * usableH;
  };

  const valid = points.filter((p) => Number.isFinite(p.price) && p.price > 0);
  let maxVolume = 0;
  const mappedPoints: MappedIntradayPoint[] = valid.map((pt, idx) => {
    let x: number;
    if (valid.length === 1) {
      x = padLeft + usableW / 2;
    } else if (compact) {
      x = padLeft + (idx / (valid.length - 1)) * usableW;
    } else {
      x = padLeft + (aShareMinuteIndex(pt.time) / 240) * usableW;
    }
    const avgPrice =
      pt.avg_price != null && Number.isFinite(pt.avg_price) && pt.avg_price > 0
        ? pt.avg_price
        : null;
    const volume =
      pt.volume != null && Number.isFinite(pt.volume) && pt.volume >= 0
        ? pt.volume
        : null;
    if (volume !== null && volume > maxVolume) {
      maxVolume = volume;
    }
    const compareRef = idx === 0 ? domain.refPrice : valid[idx - 1].price;
    const diff = pt.price - compareRef;
    const volumeDirection: VolumeBarDirection =
      diff > 1e-6 ? "up" : diff < -1e-6 ? "down" : "flat";
    return {
      x: Number(x.toFixed(2)),
      y: Number(mapY(pt.price).toFixed(2)),
      avgY: avgPrice !== null ? Number(mapY(avgPrice).toFixed(2)) : null,
      time: pt.time,
      price: pt.price,
      avgPrice,
      volume,
      volumeDirection,
    };
  });

  const lastPoint = mappedPoints.length > 0 ? mappedPoints[mappedPoints.length - 1] : null;
  let linePath = "";
  let areaPath = "";
  if (mappedPoints.length === 1) {
    const p = mappedPoints[0];
    linePath = `M ${padLeft.toFixed(2)} ${p.y.toFixed(2)} L ${(padLeft + usableW).toFixed(2)} ${p.y.toFixed(2)}`;
    const bottomY = (padTop + usableH).toFixed(2);
    areaPath = `${linePath} L ${(padLeft + usableW).toFixed(2)} ${bottomY} L ${padLeft.toFixed(2)} ${bottomY} Z`;
  } else if (mappedPoints.length > 1) {
    linePath = mappedPoints
      .map((p, i) => `${i === 0 ? "M" : "L"} ${p.x.toFixed(2)} ${p.y.toFixed(2)}`)
      .join(" ");
    const bottomY = (padTop + usableH).toFixed(2);
    const first = mappedPoints[0];
    const last = mappedPoints[mappedPoints.length - 1];
    areaPath = `${linePath} L ${last.x.toFixed(2)} ${bottomY} L ${first.x.toFixed(2)} ${bottomY} Z`;
  }

  let avgPath = "";
  let drawingAvg = false;
  for (const p of mappedPoints) {
    if (p.avgY === null) {
      drawingAvg = false;
      continue;
    }
    avgPath += `${drawingAvg ? " L" : "M"} ${p.x.toFixed(2)} ${p.avgY.toFixed(2)}`;
    drawingAvg = true;
  }

  const refY = domain.refInRange ? Number(mapY(domain.refPrice).toFixed(2)) : null;

  return {
    domain,
    linePath,
    areaPath,
    avgPath: avgPath.trim(),
    refY,
    mappedPoints,
    lastPoint,
    maxVolume,
    hasVolume: maxVolume > 0,
  };
}

/**
 * Converts a mouse clientX/clientY into exact SVG user-space X,
 * eliminating viewBox letterboxing drift at the left and right edges.
 */
export function clientXToSvgX(
  svg: SVGSVGElement,
  clientX: number,
  clientY: number,
  viewBoxWidth: number
): number {
  const ctm = typeof svg.getScreenCTM === "function" ? svg.getScreenCTM() : null;
  if (ctm && Number.isFinite(ctm.a) && Math.abs(ctm.a) > 1e-6) {
    if (typeof DOMPoint === "function") {
      try {
        const pt = new DOMPoint(clientX, clientY).matrixTransform(ctm.inverse());
        if (Number.isFinite(pt.x)) return pt.x;
      } catch {
        // fall through to linear inverse
      }
    }
    return (clientX - ctm.e) / ctm.a;
  }
  const rect = svg.getBoundingClientRect();
  return ((clientX - rect.left) / Math.max(1, rect.width)) * viewBoxWidth;
}

/** Finds the mapped point index closest to a given SVG X coordinate. */
export function findNearestIntradayIndex(
  points: MappedIntradayPoint[],
  svgX: number
): number | null {
  if (points.length === 0 || !Number.isFinite(svgX)) return null;
  let bestIdx = 0;
  let bestDist = Infinity;
  for (let i = 0; i < points.length; i++) {
    const dist = Math.abs(points[i].x - svgX);
    if (dist < bestDist) {
      bestDist = dist;
      bestIdx = i;
    }
  }
  return bestIdx;
}

/** Compact formatter for the left-axis peak minute volume (in lots / 手). */
export function formatAxisVolume(lots: number): string {
  if (!Number.isFinite(lots) || lots <= 0) return "0";
  if (lots >= 100_000_000) return `${(lots / 100_000_000).toFixed(1)}亿`;
  if (lots >= 100_000) return `${(lots / 10_000).toFixed(0)}万`;
  if (lots >= 10_000) return `${(lots / 10_000).toFixed(1)}万`;
  return `${Math.round(lots)}`;
}
