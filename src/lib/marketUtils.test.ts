import { describe, expect, it } from "vitest";
import { PriceAlert, StockQuote, WatchStock } from "../types";
import {
  computeAmplitudePct,
  formatTurnover,
  formatVolumeLots,
  getActivitySubLabel,
  getMarketBadge,
  nextChangePctSortMode,
  nextTurnoverSortMode,
  normalizeChartScaleMode,
  normalizeSortMode,
  partitionWatchlist,
  sortWatchlist,
  summarizeMarketBreadth,
} from "./marketUtils";

const makeStock = (
  symbol: string,
  name: string,
  pinned: boolean,
  sort_order: number,
  hidden = false
): WatchStock => ({
  symbol,
  name,
  pinned,
  hidden,
  sort_order,
  created_at: "2026-12-29T00:00:00Z",
});

const makeQuote = (
  symbol: string,
  change_pct: number,
  turnover: number,
  overrides: Partial<StockQuote> = {}
): StockQuote => ({
  symbol,
  name: symbol,
  price: 100,
  prev_close: 100,
  open: 100,
  high: 103,
  low: 98,
  change: change_pct,
  change_pct,
  volume: 12345,
  turnover,
  turnover_rate: null,
  volume_ratio: null,
  updated_at: "2026-12-29T06:00:00Z",
  source: "tencent",
  ...overrides,
});

describe("marketUtils", () => {
  const watchlist: WatchStock[] = [
    makeStock("sh000001", "上证指数", true, 1),
    makeStock("sh600519", "贵州茅台", false, 2),
    makeStock("sz300750", "宁德时代", false, 3),
    makeStock("sz000001", "平安银行", false, 4),
  ];

  const quoteMap = new Map<string, StockQuote>([
    ["sh000001", makeQuote("sh000001", 0.51, 45218000)],
    ["sh600519", makeQuote("sh600519", 0.9, 432600, { turnover_rate: 0.23, volume_ratio: 1.18 })],
    ["sz300750", makeQuote("sz300750", -1.55, 571800, { turnover_rate: 0.96, volume_ratio: 1.42 })],
  ]);

  it("normalizes and cycles sort modes cleanly", () => {
    expect(normalizeSortMode("invalid")).toBe("default");
    expect(normalizeSortMode("change_pct_asc")).toBe("change_pct_asc");
    expect(normalizeChartScaleMode("invalid")).toBe("auto");
    expect(normalizeChartScaleMode("symmetric")).toBe("symmetric");
    expect(normalizeChartScaleMode("limit")).toBe("limit");

    expect(nextChangePctSortMode("default")).toBe("change_pct_desc");
    expect(nextChangePctSortMode("turnover_desc")).toBe("change_pct_desc");
    expect(nextChangePctSortMode("change_pct_desc")).toBe("change_pct_asc");
    expect(nextChangePctSortMode("change_pct_asc")).toBe("default");

    expect(nextTurnoverSortMode("default")).toBe("turnover_desc");
    expect(nextTurnoverSortMode("change_pct_asc")).toBe("turnover_desc");
    expect(nextTurnoverSortMode("turnover_desc")).toBe("turnover_asc");
    expect(nextTurnoverSortMode("turnover_asc")).toBe("default");
  });

  it("sorts strictly by change_pct and turnover with unquoted rows pinned at bottom", () => {
    // default restores pinned-first + sort_order
    expect(sortWatchlist(watchlist, quoteMap, "default").map((s) => s.symbol)).toEqual([
      "sh000001",
      "sh600519",
      "sz300750",
      "sz000001",
    ]);

    // change_pct_desc ignores pinned priority and sinks unquoted row
    expect(sortWatchlist(watchlist, quoteMap, "change_pct_desc").map((s) => s.symbol)).toEqual([
      "sh600519",
      "sh000001",
      "sz300750",
      "sz000001",
    ]);

    // change_pct_asc keeps unquoted row at bottom too (not treated as 0%)
    expect(sortWatchlist(watchlist, quoteMap, "change_pct_asc").map((s) => s.symbol)).toEqual([
      "sz300750",
      "sh000001",
      "sh600519",
      "sz000001",
    ]);

    // turnover_desc
    expect(sortWatchlist(watchlist, quoteMap, "turnover_desc").map((s) => s.symbol)).toEqual([
      "sh000001",
      "sz300750",
      "sh600519",
      "sz000001",
    ]);

    // turnover_asc
    expect(sortWatchlist(watchlist, quoteMap, "turnover_asc").map((s) => s.symbol)).toEqual([
      "sh600519",
      "sz300750",
      "sh000001",
      "sz000001",
    ]);
  });

  it("formats turnover, volume lots, market badge, amplitude, and activity fallback", () => {
    expect(formatTurnover(0)).toBe("--");
    expect(formatTurnover(8500)).toBe("8500万");
    expect(formatTurnover(432600)).toBe("43.26亿");
    expect(formatTurnover(45218000)).toBe("4522亿");

    expect(formatVolumeLots(0)).toBe("--");
    expect(formatVolumeLots(950)).toBe("950手");
    expect(formatVolumeLots(28420)).toBe("2.84万手");

    expect(getMarketBadge("sh600519")).toBe("沪");
    expect(getMarketBadge("sz300750")).toBe("深");
    expect(getMarketBadge("bj830799")).toBe("北");
    expect(getMarketBadge("unknown")).toBe("");

    // Stock with turnover_rate prefers 换手
    expect(getActivitySubLabel(quoteMap.get("sh600519"))).toBe("换手 0.23%");
    // Index / Sina without turnover_rate falls back to 振幅
    expect(computeAmplitudePct(quoteMap.get("sh000001"))).toBeCloseTo(5.0, 4);
    expect(getActivitySubLabel(quoteMap.get("sh000001"))).toBe("振幅 5.00%");
    expect(getActivitySubLabel(null)).toBe("");
  });

  it("summarizes market breadth accurately ignoring unquoted items", () => {
    expect(summarizeMarketBreadth(watchlist, quoteMap)).toEqual({
      up: 2,
      down: 1,
      flat: 0,
      quoted: 3,
    });
  });

  it("partitions visible, hiddenActive, and hiddenCleanable watchlist items accurately", () => {
    const items: WatchStock[] = [
      makeStock("sh000001", "上证指数", true, 1, false),
      makeStock("sh600519", "贵州茅台", false, 2, true),
      makeStock("sz300750", "宁德时代", false, 3, true),
      makeStock("sz000858", "五粮液", false, 4, true),
    ];
    const alerts: PriceAlert[] = [
      {
        id: "a1",
        symbol: "sh600519",
        stock_name: "贵州茅台",
        condition: "price_gte",
        threshold: 1600,
        repeat_mode: "once",
        cooldown_minutes: 30,
        note: "",
        write_to_note: false,
        enabled: true,
        last_triggered_at: null,
        last_triggered_price: null,
        created_at: "2026-12-29T00:00:00Z",
      },
      {
        id: "a2",
        symbol: "sz300750",
        stock_name: "宁德时代",
        condition: "price_lte",
        threshold: 250,
        repeat_mode: "once",
        cooldown_minutes: 30,
        note: "",
        write_to_note: false,
        enabled: false,
        last_triggered_at: "2026-12-29T02:00:00Z",
        last_triggered_price: 249,
        created_at: "2026-12-29T00:00:00Z",
      },
    ];
    const part = partitionWatchlist(items, alerts);
    expect(part.visible.map((s) => s.symbol)).toEqual(["sh000001"]);
    expect(part.hidden.map((s) => s.symbol)).toEqual(["sh600519", "sz300750", "sz000858"]);
    expect(part.hiddenActive.map((s) => s.symbol)).toEqual(["sh600519"]);
    expect(part.hiddenCleanable.map((s) => s.symbol)).toEqual(["sz300750", "sz000858"]);
  });
});
