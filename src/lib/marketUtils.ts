import { MarketChartScaleMode, MarketSortMode, PriceAlert, StockQuote, WatchStock } from "../types";

const VALID_SORT_MODES: ReadonlySet<MarketSortMode> = new Set([
  "default",
  "change_pct_desc",
  "change_pct_asc",
  "turnover_desc",
  "turnover_asc",
]);

const VALID_CHART_SCALE_MODES: ReadonlySet<MarketChartScaleMode> = new Set([
  "auto",
  "symmetric",
  "limit",
]);

export function normalizeChartScaleMode(mode?: string | null): MarketChartScaleMode {
  if (mode && VALID_CHART_SCALE_MODES.has(mode as MarketChartScaleMode)) {
    return mode as MarketChartScaleMode;
  }
  return "auto";
}

export function partitionWatchlist(
  watchlist: WatchStock[],
  alerts: PriceAlert[]
): {
  visible: WatchStock[];
  hidden: WatchStock[];
  hiddenActive: WatchStock[];
  hiddenCleanable: WatchStock[];
} {
  const enabledSymbols = new Set<string>();
  for (const a of alerts) {
    if (a.enabled) enabledSymbols.add(a.symbol);
  }
  const visible: WatchStock[] = [];
  const hidden: WatchStock[] = [];
  const hiddenActive: WatchStock[] = [];
  const hiddenCleanable: WatchStock[] = [];
  for (const item of watchlist) {
    if (item.hidden) {
      hidden.push(item);
      if (enabledSymbols.has(item.symbol)) {
        hiddenActive.push(item);
      } else {
        hiddenCleanable.push(item);
      }
    } else {
      visible.push(item);
    }
  }
  return { visible, hidden, hiddenActive, hiddenCleanable };
}

export function normalizeSortMode(mode?: string | null): MarketSortMode {
  if (mode && VALID_SORT_MODES.has(mode as MarketSortMode)) {
    return mode as MarketSortMode;
  }
  return "default";
}

export function nextChangePctSortMode(current?: string | null): MarketSortMode {
  const cur = normalizeSortMode(current);
  if (cur === "change_pct_desc") return "change_pct_asc";
  if (cur === "change_pct_asc") return "default";
  return "change_pct_desc";
}

export function nextTurnoverSortMode(current?: string | null): MarketSortMode {
  const cur = normalizeSortMode(current);
  if (cur === "turnover_desc") return "turnover_asc";
  if (cur === "turnover_asc") return "default";
  return "turnover_desc";
}

export function computeAmplitudePct(q?: StockQuote | null): number | null {
  if (
    !q ||
    !Number.isFinite(q.prev_close) ||
    q.prev_close <= 0 ||
    !Number.isFinite(q.high) ||
    !Number.isFinite(q.low) ||
    q.high < q.low
  ) {
    return null;
  }
  const amp = ((q.high - q.low) / q.prev_close) * 100;
  return Number.isFinite(amp) ? amp : null;
}

export function formatTurnover(wan?: number | null): string {
  if (wan == null || !Number.isFinite(wan) || wan <= 0) return "--";
  if (wan >= 10_000_000) return `${(wan / 10_000).toFixed(0)}亿`;
  if (wan >= 10_000) return `${(wan / 10_000).toFixed(2)}亿`;
  return `${wan.toFixed(0)}万`;
}

export function formatVolumeLots(lots?: number | null): string {
  if (lots == null || !Number.isFinite(lots) || lots <= 0) return "--";
  if (lots >= 10_000) return `${(lots / 10_000).toFixed(2)}万手`;
  return `${Math.round(lots)}手`;
}

export function getActivitySubLabel(q?: StockQuote | null): string {
  if (q?.turnover_rate != null && Number.isFinite(q.turnover_rate) && q.turnover_rate > 0) {
    return `换手 ${q.turnover_rate.toFixed(2)}%`;
  }
  const amp = computeAmplitudePct(q);
  if (amp !== null) {
    return `振幅 ${amp.toFixed(2)}%`;
  }
  return "";
}

export function getMarketBadge(symbol: string): string {
  const lower = symbol.toLowerCase();
  if (lower.startsWith("sh")) return "沪";
  if (lower.startsWith("sz")) return "深";
  if (lower.startsWith("bj")) return "北";
  return "";
}

function defaultTieBreak(a: WatchStock, b: WatchStock): number {
  return Number(b.pinned) - Number(a.pinned) || a.sort_order - b.sort_order;
}

export function sortWatchlist(
  watchlist: WatchStock[],
  quoteMap: Map<string, StockQuote>,
  sortMode?: string | null
): WatchStock[] {
  const mode = normalizeSortMode(sortMode);
  const copy = [...watchlist];
  if (mode === "default") {
    return copy.sort(defaultTieBreak);
  }

  return copy.sort((a, b) => {
    const qa = quoteMap.get(a.symbol);
    const qb = quoteMap.get(b.symbol);

    if (mode === "change_pct_desc" || mode === "change_pct_asc") {
      const hasA = qa != null && Number.isFinite(qa.change_pct);
      const hasB = qb != null && Number.isFinite(qb.change_pct);
      if (hasA !== hasB) return hasA ? -1 : 1;
      if (hasA && hasB) {
        const diff =
          mode === "change_pct_desc"
            ? qb!.change_pct - qa!.change_pct
            : qa!.change_pct - qb!.change_pct;
        if (Math.abs(diff) > 1e-9) return diff;
      }
      return defaultTieBreak(a, b);
    }

    const hasA = qa != null && Number.isFinite(qa.turnover) && qa.turnover > 0;
    const hasB = qb != null && Number.isFinite(qb.turnover) && qb.turnover > 0;
    if (hasA !== hasB) return hasA ? -1 : 1;
    if (hasA && hasB) {
      const diff =
        mode === "turnover_desc" ? qb!.turnover - qa!.turnover : qa!.turnover - qb!.turnover;
      if (Math.abs(diff) > 1e-9) return diff;
    }
    return defaultTieBreak(a, b);
  });
}

export function summarizeMarketBreadth(
  watchlist: WatchStock[],
  quoteMap: Map<string, StockQuote>
): { up: number; down: number; flat: number; quoted: number } {
  let up = 0;
  let down = 0;
  let flat = 0;
  let quoted = 0;
  for (const item of watchlist) {
    const q = quoteMap.get(item.symbol);
    if (!q || !Number.isFinite(q.change_pct)) continue;
    quoted++;
    if (q.change_pct > 1e-6) up++;
    else if (q.change_pct < -1e-6) down++;
    else flat++;
  }
  return { up, down, flat, quoted };
}
