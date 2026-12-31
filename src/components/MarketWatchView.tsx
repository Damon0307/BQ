import { useMemos, memoText } from "./StockMemo";
import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  ArrowDown,
  ArrowUp,
  ArrowUpDown,
  Bell,
  BellOff,
  CheckCheck,
  Eye,
  EyeOff,
  FilePlus2,
  Monitor,
  Pin,
  Plus,
  RefreshCw,
  RotateCcw,
  Search,
  Sun,
  Trash2,
  X,
} from "lucide-react";
import { api, errorMessage } from "../lib/api";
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
} from "../lib/marketUtils";
import {
  MarketChartScaleMode,
  MarketColorScheme,
  MarketConfig,
  MarketSnapshot,
  MarketSortMode,
  Note,
  PriceAlert,
  PriceAlertCondition,
  PriceAlertRepeatMode,
  StockIntraday,
  StockQuote,
  StockSearchResult,
} from "../types";
import { ExpandedIntradayChart, MiniIntradaySparkline } from "./IntradayChart";

interface MarketWatchViewProps {
  snapshot: MarketSnapshot | null;
  isDarkTheme?: boolean;
  preventSleep?: boolean;
  onTogglePreventSleep?: (next: boolean) => Promise<void>;
  onSnapshotChange: (snap: MarketSnapshot) => void;
  onUpdateMarketConfig: (patch: Partial<MarketConfig>) => Promise<void>;
  onCreatedNote?: (note: Note) => void;
  onToast: (msg: string) => void;
}

const SOURCE_LABELS: Record<string, string> = {
  auto: "自动",
  mixed: "多源补全",
  tencent: "腾讯源",
  sina: "新浪源",
  eastmoney: "东财源",
  session: "本地快照",
};

const COLOR_SCHEMES: { id: MarketColorScheme; label: string }[] = [
  { id: "soft-cn", label: "柔和红绿" },
  { id: "mono", label: "素色隐身" },
  { id: "soft-us", label: "绿涨红跌" },
];

const SORT_PRESETS: { id: MarketSortMode; label: string }[] = [
  { id: "default", label: "默认" },
  { id: "change_pct_desc", label: "涨幅↓" },
  { id: "change_pct_asc", label: "跌幅↑" },
  { id: "turnover_desc", label: "成交额↓" },
];

const SORT_MODE_LABELS: Record<MarketSortMode, string> = {
  default: "默认顺序",
  change_pct_desc: "涨幅降序",
  change_pct_asc: "跌幅升序",
  turnover_desc: "成交额降序",
  turnover_asc: "成交额升序",
};

const CONDITION_LABELS: Record<string, string> = {
  price_gte: "现价 ≥",
  price_lte: "现价 ≤",
  change_pct_gte: "涨幅 ≥ +",
  change_pct_lte: "跌幅 ≥ -",
};

const REPEAT_LABELS: Record<string, string> = {
  once: "仅一次",
  daily: "每日一次",
  cooldown: "冷却重复",
};

function formatConditionSummary(cond: string, threshold: number): string {
  if (cond === "change_pct_gte") return `涨幅 ≥ +${Math.abs(threshold).toFixed(2)}%`;
  if (cond === "change_pct_lte") return `跌幅 ≥ -${Math.abs(threshold).toFixed(2)}%`;
  if (cond === "price_lte") return `现价 ≤ ${threshold.toFixed(2)}`;
  return `现价 ≥ ${threshold.toFixed(2)}`;
}

function formatTimeShort(iso?: string | null): string {
  if (!iso) return "--:--:--";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "--:--:--";
  return d.toLocaleTimeString("zh-CN", {
    hour12: false,
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
  });
}

function buildQuoteTooltip(q?: StockQuote): string {
  if (!q) return "暂无实时报价";
  const amp = computeAmplitudePct(q);
  const parts = [
    `成交额 ${formatTurnover(q.turnover)}`,
    `成交量 ${formatVolumeLots(q.volume)}`,
  ];
  if (amp !== null) parts.push(`振幅 ${amp.toFixed(2)}%`);
  if (q.turnover_rate != null && q.turnover_rate > 0) {
    parts.push(`换手率 ${q.turnover_rate.toFixed(2)}%`);
  }
  if (q.volume_ratio != null && q.volume_ratio > 0) {
    parts.push(`量比 ${q.volume_ratio.toFixed(2)}`);
  }
  parts.push(`今开 ${q.open.toFixed(2)} / 昨收 ${q.prev_close.toFixed(2)}`);
  parts.push(`最高 ${q.high.toFixed(2)} / 最低 ${q.low.toFixed(2)}`);
  parts.push(`来源 ${SOURCE_LABELS[q.source] || q.source}`);
  return parts.join(" · ");
}

export const MarketWatchView: React.FC<MarketWatchViewProps> = ({
  snapshot,
  isDarkTheme = false,
  preventSleep = false,
  onTogglePreventSleep,
  onSnapshotChange,
  onUpdateMarketConfig,
  onCreatedNote,
  onToast,
}) => {
  const memos = useMemos(onToast);
  const [selected, select] = useState<string | null>(null);
  const [query, setQuery] = useState("");
  const [suggestions, setSuggestions] = useState<StockSearchResult[]>([]);
  const [showSuggest, setShowSuggest] = useState(false);
  const [adding, setAdding] = useState(false);
  const [refreshing, setRefreshing] = useState(false);
  const [expandedSymbol, setExpandedSymbol] = useState<string | null>(null);
  const [showHiddenPanel, setShowHiddenPanel] = useState(false);
  const [cleaningHidden, setCleaningHidden] = useState(false);
  const [togglingSleep, setTogglingSleep] = useState(false);

  // Intraday chart state
  const [intradayMap, setIntradayMap] = useState<Record<string, StockIntraday>>({});
  const [loadingIntraday, setLoadingIntraday] = useState<Record<string, boolean>>({});

  // Add-alert form state for the currently expanded stock
  const [alertCond, setAlertCond] = useState<PriceAlertCondition>("price_gte");
  const [alertThreshold, setAlertThreshold] = useState("");
  const [alertRepeat, setAlertRepeat] = useState<PriceAlertRepeatMode>("once");
  const [alertCooldown, setAlertCooldown] = useState("30");
  const [alertNote, setAlertNote] = useState("");
  const [alertWriteNote, setAlertWriteNote] = useState(false);
  const [savingAlert, setSavingAlert] = useState(false);

  const searchWrapRef = useRef<HTMLDivElement | null>(null);
  const initialFetchedRef = useRef(false);

  const cfg: MarketConfig = snapshot?.config ?? {
    source_mode: "auto",
    refresh_interval_secs: 10,
    trading_hours_only: true,
    color_scheme: "soft-cn",
    sort_mode: "default",
    chart_scale_mode: "auto",
  };
  const [sortMode, setSortMode] = useState<MarketSortMode>(() => normalizeSortMode(cfg.sort_mode));
  const [chartScaleMode, setChartScaleMode] = useState<MarketChartScaleMode>(() =>
    normalizeChartScaleMode(cfg.chart_scale_mode)
  );

  useEffect(() => {
    setSortMode(normalizeSortMode(cfg.sort_mode));
  }, [cfg.sort_mode]);

  useEffect(() => {
    setChartScaleMode(normalizeChartScaleMode(cfg.chart_scale_mode));
  }, [cfg.chart_scale_mode]);

  const watchlist = snapshot?.watchlist ?? [];
  const alerts = snapshot?.alerts ?? [];
  const alertLogs = snapshot?.alert_logs ?? [];

  const {
    visible: visibleWatchlist,
    hidden: hiddenStocks,
    hiddenActive,
    hiddenCleanable,
  } = useMemo(() => partitionWatchlist(watchlist, alerts), [watchlist, alerts]);

  const quoteMap = useMemo(() => {
    const map = new Map<string, StockQuote>();
    for (const q of snapshot?.quotes ?? []) {
      map.set(q.symbol, q);
    }
    return map;
  }, [snapshot?.quotes]);

  const sortedWatchlist = useMemo(
    () => sortWatchlist(visibleWatchlist, quoteMap, sortMode),
    [visibleWatchlist, quoteMap, sortMode]
  );

  const breadth = useMemo(
    () => summarizeMarketBreadth(visibleWatchlist, quoteMap),
    [visibleWatchlist, quoteMap]
  );

  const alertsBySymbol = useMemo(() => {
    const map = new Map<string, PriceAlert[]>();
    for (const a of alerts) {
      const list = map.get(a.symbol) ?? [];
      list.push(a);
      map.set(a.symbol, list);
    }
    return map;
  }, [alerts]);

  const unreadLogsCount = useMemo(
    () => alertLogs.filter((l) => !l.read).length,
    [alertLogs]
  );

  const visibleSymbolsKey = useMemo(
    () => visibleWatchlist.map((w) => w.symbol).join(","),
    [visibleWatchlist]
  );

  const fetchBatchIntraday = useCallback(async (symbols: string[]) => {
    if (symbols.length === 0) return;
    try {
      const batch = await api.getMarketIntradayBatch(symbols);
      if (batch && Object.keys(batch).length > 0) {
        setIntradayMap((prev) => ({ ...prev, ...batch }));
      }
    } catch {
      // Intraday chart is supplemental; ignore transient errors silently
    }
  }, []);

  const fetchSingleIntraday = useCallback(async (symbol: string, force = false) => {
    setLoadingIntraday((prev) => ({ ...prev, [symbol]: true }));
    try {
      const series = await api.getStockIntraday(symbol, force);
      setIntradayMap((prev) => ({ ...prev, [symbol]: series }));
    } catch {
      // ignore transient error
    } finally {
      setLoadingIntraday((prev) => ({ ...prev, [symbol]: false }));
    }
  }, []);

  // Load intraday sparklines lazily when visible watchlist changes and every 60s
  useEffect(() => {
    if (!visibleSymbolsKey) return;
    const symbols = visibleSymbolsKey.split(",").filter(Boolean);
    void fetchBatchIntraday(symbols);
    const timer = window.setInterval(() => {
      void fetchBatchIntraday(symbols);
    }, 60_000);
    return () => window.clearInterval(timer);
  }, [visibleSymbolsKey, fetchBatchIntraday]);

  // Ensure expanded stock fetches fresh intraday series
  useEffect(() => {
    if (!selected) return;
    void fetchSingleIntraday(selected, false);
  }, [selected, fetchSingleIntraday]);

  // Close dropdowns on outside click or Escape
  useEffect(() => {
    if (!showSuggest) return;
    const onPointerDown = (e: MouseEvent) => {
      if (
        showSuggest &&
        searchWrapRef.current &&
        !searchWrapRef.current.contains(e.target as Node)
      ) {
        setShowSuggest(false);
      }
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        setShowSuggest(false);
      }
    };
    document.addEventListener("mousedown", onPointerDown);
    window.addEventListener("keydown", onKeyDown);
    return () => {
      document.removeEventListener("mousedown", onPointerDown);
      window.removeEventListener("keydown", onKeyDown);
    };
  }, [showSuggest]);

  // Debounced A-share search (discard stale responses so late slow queries never overwrite newer ones)
  useEffect(() => {
    if (!showSuggest) return;
    let active = true;
    const timer = window.setTimeout(() => {
      void api
        .searchAShares(query)
        .then((list) => {
          if (active) setSuggestions(list);
        })
        .catch(() => {
          if (active) setSuggestions([]);
        });
    }, 180);
    return () => {
      active = false;
      window.clearTimeout(timer);
    };
  }, [query, showSuggest]);

  // Cold-start one-time fetch so opening after market close shows latest closing prices immediately
  useEffect(() => {
    if (
      snapshot &&
      visibleWatchlist.length > 0 &&
      snapshot.quotes.length === 0 &&
      !initialFetchedRef.current
    ) {
      initialFetchedRef.current = true;
      void handleRefresh();
    }
  }, [snapshot, visibleWatchlist.length]);

  // Gentle low-saturation colors honoring user choice (default: soft-cn)
  const getDeltaStyle = (delta: number): React.CSSProperties => {
    const scheme = cfg.color_scheme || "soft-cn";
    if (scheme === "mono" || Math.abs(delta) < 1e-6) {
      return { color: "var(--bq-text)" };
    }
    const upColor = isDarkTheme ? "#de827c" : "#b8443f";
    const downColor = isDarkTheme ? "#6cbf9a" : "#287a59";
    if (scheme === "soft-us") {
      return { color: delta > 0 ? downColor : upColor };
    }
    return { color: delta > 0 ? upColor : downColor };
  };

  const getDeltaBadgeStyle = (delta: number): React.CSSProperties => {
    const scheme = cfg.color_scheme || "soft-cn";
    if (scheme === "mono" || Math.abs(delta) < 1e-6) {
      return {
        color: "var(--bq-text)",
        background: isDarkTheme ? "rgba(255,255,255,0.08)" : "rgba(0,0,0,0.05)",
      };
    }
    const isVisualPositive = scheme === "soft-us" ? delta < 0 : delta > 0;
    if (isVisualPositive) {
      return {
        color: isDarkTheme ? "#e6948f" : "#a93a35",
        background: isDarkTheme ? "rgba(222,130,124,0.16)" : "rgba(184,68,63,0.10)",
      };
    }
    return {
      color: isDarkTheme ? "#7dcea9" : "#236c4e",
      background: isDarkTheme ? "rgba(108,191,154,0.16)" : "rgba(40,122,89,0.10)",
    };
  };

  const getDeltaPrefix = (delta: number): string => {
    if (Math.abs(delta) < 1e-6) return "";
    if ((cfg.color_scheme || "soft-cn") === "mono") {
      return delta > 0 ? "▲ " : "▼ ";
    }
    return delta > 0 ? "+" : "";
  };

  const handleChangeSortMode = (next: MarketSortMode) => {
    setSortMode(next);
    void onUpdateMarketConfig({ sort_mode: next });
  };

  const handleChangeChartScaleMode = (next: MarketChartScaleMode) => {
    setChartScaleMode(next);
    void onUpdateMarketConfig({ chart_scale_mode: next });
  };

  const handleToggleSleepClick = async () => {
    if (!onTogglePreventSleep || togglingSleep) return;
    setTogglingSleep(true);
    try {
      await onTogglePreventSleep(!preventSleep);
    } finally {
      setTogglingSleep(false);
    }
  };

  const reloadSnapshot = async () => {
    const next = await api.getMarketSnapshot();
    onSnapshotChange(next);
  };

  const handleRefresh = async () => {
    if (refreshing) return;
    setRefreshing(true);
    try {
      const next = await api.refreshMarketQuotes();
      onSnapshotChange(next);
      const visSyms = next.watchlist.filter((w) => !w.hidden).map((w) => w.symbol);
      void fetchBatchIntraday(visSyms);
      if (next.last_error) {
        onToast(`刷新异常：${next.last_error}`);
      }
    } catch (err) {
      onToast(`刷新失败：${errorMessage(err, "网络异常")}`);
    } finally {
      setRefreshing(false);
    }
  };

  const handleAddStock = async (symbolOrInput: string, name?: string) => {
    const raw = symbolOrInput.trim();
    if (!raw || adding) return;
    setAdding(true);
    try {
      const added = await api.addWatchStock(raw, name);
      setQuery("");
      setShowSuggest(false);
      await reloadSnapshot();
      onToast(`已添加自选：${added.name} (${added.symbol.toUpperCase()})`);
    } catch (err) {
      onToast(errorMessage(err, "添加自选失败"));
    } finally {
      setAdding(false);
    }
  };

  const handleHideStock = async (symbol: string, name: string, activeAlertCount: number) => {
    try {
      await api.setWatchStockHidden(symbol, true);
      if (expandedSymbol === symbol) setExpandedSymbol(null);
      if (selected === symbol) select(null);
      await reloadSnapshot();
      onToast(
        activeAlertCount > 0
          ? `已从列表隐藏「${name}」，后台仍保留 ${activeAlertCount} 条提醒`
          : `已隐藏「${name}」，可在「后台提醒」中恢复或清理`
      );
    } catch {
      onToast("隐藏标的失败");
    }
  };

  const handleUnhideStock = async (symbol: string, name: string) => {
    try {
      await api.setWatchStockHidden(symbol, false);
      await reloadSnapshot();
      onToast(`已将「${name}」恢复至自选列表`);
    } catch {
      onToast("恢复标的失败");
    }
  };

  const handleCleanupHidden = async () => {
    if (cleaningHidden || hiddenCleanable.length === 0) return;
    setCleaningHidden(true);
    try {
      const removed = await api.cleanupInactiveHiddenStocks();
      await reloadSnapshot();
      onToast(
        removed.length > 0
          ? `已清理 ${removed.length} 只不在列表且无需提醒的标的`
          : "当前没有可清理的无效标的"
      );
    } catch {
      onToast("清理标的失败");
    } finally {
      setCleaningHidden(false);
    }
  };

  const handleRemoveStock = async (symbol: string, name: string) => {
    try {
      await api.removeWatchStock(symbol);
      if (expandedSymbol === symbol) setExpandedSymbol(null);
      if (selected === symbol) select(null);
      setIntradayMap((prev) => {
        if (!(symbol in prev)) return prev;
        const copy = { ...prev };
        delete copy[symbol];
        return copy;
      });
      await reloadSnapshot();
      onToast(`已彻底移除 ${name}`);
    } catch {
      onToast("移除标的失败");
    }
  };

  const handleTogglePin = async (symbol: string) => {
    try {
      await api.togglePinWatchStock(symbol);
      await reloadSnapshot();
    } catch {
      onToast("切换置顶失败");
    }
  };

  const handleToggleExpand = (symbol: string, quote?: StockQuote) => {
    if (expandedSymbol === symbol) {
      setExpandedSymbol(null);
      return;
    }
    setExpandedSymbol(symbol);
    setAlertCond("price_gte");
    setAlertThreshold(quote && quote.price > 0 ? quote.price.toFixed(2) : "");
    setAlertRepeat("once");
    setAlertCooldown("30");
    setAlertNote("");
    setAlertWriteNote(false);
  };

  const handleCondChange = (cond: PriceAlertCondition, quote?: StockQuote) => {
    setAlertCond(cond);
    if (cond.startsWith("change_pct")) {
      setAlertThreshold("3.0");
    } else if (quote && quote.price > 0) {
      setAlertThreshold(quote.price.toFixed(2));
    }
  };

  const handleCreateAlert = async (symbol: string, stockName: string) => {
    const val = Number(alertThreshold);
    if (!Number.isFinite(val) || (alertCond.startsWith("price") && val <= 0)) {
      onToast("请输入有效的目标价位或涨跌幅阈值");
      return;
    }
    setSavingAlert(true);
    try {
      await api.upsertPriceAlert({
        symbol,
        stock_name: stockName,
        condition: alertCond,
        threshold: val,
        repeat_mode: alertRepeat,
        cooldown_minutes: Math.max(1, Number(alertCooldown) || 30),
        note: alertNote.trim(),
        write_to_note: alertWriteNote,
        enabled: true,
      });
      setAlertNote("");
      await reloadSnapshot();
      onToast(`已添加提醒：${stockName} ${formatConditionSummary(alertCond, val)}`);
    } catch (err) {
      onToast(errorMessage(err, "添加提醒失败"));
    } finally {
      setSavingAlert(false);
    }
  };

  const handleToggleAlert = async (alert: PriceAlert) => {
    try {
      await api.upsertPriceAlert({
        id: alert.id,
        symbol: alert.symbol,
        stock_name: alert.stock_name,
        condition: alert.condition,
        threshold: alert.threshold,
        repeat_mode: alert.repeat_mode,
        cooldown_minutes: alert.cooldown_minutes,
        note: alert.note,
        write_to_note: alert.write_to_note,
        enabled: !alert.enabled,
      });
      await reloadSnapshot();
    } catch {
      onToast("更新提醒开关失败");
    }
  };

  const handleResetAlert = async (id: string) => {
    try {
      await api.resetPriceAlert(id);
      await reloadSnapshot();
      onToast("已重置并重新启用该提醒");
    } catch {
      onToast("重置提醒失败");
    }
  };

  const handleDeleteAlert = async (id: string) => {
    try {
      await api.deletePriceAlert(id);
      await reloadSnapshot();
      onToast("已删除价格提醒");
    } catch {
      onToast("删除提醒失败");
    }
  };

  const handleMarkAllRead = async () => {
    try {
      await api.markMarketAlertsRead();
      await reloadSnapshot();
      onToast("已将提醒记录标为已读");
    } catch {
      onToast("标记已读失败");
    }
  };

  const handleClearLogs = async () => {
    try {
      await api.clearMarketAlertLogs();
      await reloadSnapshot();
      onToast("已清空触发记录");
    } catch {
      onToast("清空记录失败");
    }
  };

  const handleWriteStockNote = async (symbol: string, name: string, q?: StockQuote) => {
    const timeLabel = new Date().toLocaleString("zh-CN", { hour12: false });
    const amp = computeAmplitudePct(q);
    const ampText = amp !== null ? `（振幅 ${amp.toFixed(2)}%）` : "";
    const rateParts: string[] = [];
    if (q?.turnover_rate != null && q.turnover_rate > 0) {
      rateParts.push(`换手率 ${q.turnover_rate.toFixed(2)}%`);
    }
    if (q?.volume_ratio != null && q.volume_ratio > 0) {
      rateParts.push(`量比 ${q.volume_ratio.toFixed(2)}`);
    }
    const rateText = rateParts.length > 0 ? ` · ${rateParts.join(" · ")}` : "";
    const summary = q
      ? `> 记录时间：${timeLabel}（来源：${SOURCE_LABELS[q.source] || q.source}）\n\n- 最新价：**${q.price.toFixed(2)}**（${q.change >= 0 ? "+" : ""}${q.change.toFixed(2)} / ${q.change_pct >= 0 ? "+" : ""}${q.change_pct.toFixed(2)}%）\n- 今开 / 昨收：${q.open.toFixed(2)} / ${q.prev_close.toFixed(2)}\n- 最高 / 最低：${q.high.toFixed(2)} / ${q.low.toFixed(2)}${ampText}\n- 成交额：${formatTurnover(q.turnover)}${rateText}`
      : `> 记录时间：${timeLabel}`;
    try {
      const note = await api.createStockNote(
        symbol,
        name,
        "## 观察记录\n\n\n" + memoText(memos.data?.[symbol]) + summary
      );
      onCreatedNote?.(note);
      onToast(`已为「${name}」创建盯盘便签`);
    } catch {
      onToast("创建盯盘便签失败");
    }
  };

  const activeSourceLabel = snapshot?.active_source
    ? SOURCE_LABELS[snapshot.active_source] || snapshot.active_source
    : "待刷新";

  const pctAriaSort: "none" | "ascending" | "descending" =
    sortMode === "change_pct_desc"
      ? "descending"
      : sortMode === "change_pct_asc"
        ? "ascending"
        : "none";

  const turnoverAriaSort: "none" | "ascending" | "descending" =
    sortMode === "turnover_desc"
      ? "descending"
      : sortMode === "turnover_asc"
        ? "ascending"
        : "none";

  return (
    <div className="flex h-full min-h-[420px] min-w-0 flex-col gap-2.5 text-sm">
      {/* Row 1: Search & Quick Add + Breadth Summary + Source Status & Refresh */}
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div
          ref={searchWrapRef}
          className="relative flex min-w-[180px] max-w-md flex-1 items-center gap-1.5"
        >
          <div
            className="flex min-w-0 flex-1 items-center gap-2 rounded-lg border px-2.5 py-1.5"
            style={{
              borderColor: "var(--bq-border)",
              background: "var(--bq-surface)",
            }}
          >
            <Search size={14} className="shrink-0 opacity-55" />
            <input
              type="text"
              value={query}
              onFocus={() => setShowSuggest(true)}
              onChange={(e) => {
                setQuery(e.target.value);
                setShowSuggest(true);
              }}
              onKeyDown={(e) => {
                if (e.key === "Enter") {
                  e.preventDefault();
                  if (suggestions.length > 0 && !/^\d{6}$/.test(query.trim())) {
                    void handleAddStock(suggestions[0].symbol, suggestions[0].name);
                  } else {
                    void handleAddStock(query);
                  }
                } else if (e.key === "Escape") {
                  setShowSuggest(false);
                }
              }}
              placeholder="输入 A 股代码或名称（如 600519、五粮液）"
              className="min-w-0 w-full bg-transparent text-xs outline-none"
              style={{ color: "var(--bq-text)" }}
            />
            {query && (
              <button
                type="button"
                onClick={() => setQuery("")}
                className="opacity-55 hover:opacity-100 cursor-pointer"
                title="清空输入"
              >
                <X size={13} />
              </button>
            )}
          </div>
          <button
            type="button"
            disabled={adding || !query.trim()}
            onClick={() => void handleAddStock(query)}
            className="flex shrink-0 items-center gap-1 rounded-lg px-2.5 py-1.5 text-xs font-medium text-white transition opacity-95 hover:opacity-100 disabled:opacity-45 cursor-pointer"
            style={{ background: "var(--bq-accent)" }}
          >
            <Plus size={13} />
            添加
          </button>

          {showSuggest && (
            <div
              className="absolute top-10 left-0 right-14 z-40 max-h-64 overflow-y-auto rounded-xl border p-1.5 shadow-xl"
              style={{
                background: "var(--bq-bg)",
                borderColor: "var(--bq-border)",
              }}
            >
              <div className="px-2 py-1 text-[11px] opacity-55">
                {query.trim() ? "A 股匹配结果" : "热门 A 股 / 指数"}
              </div>
              {suggestions.length === 0 ? (
                <div className="px-2 py-2.5 text-center text-xs opacity-60">
                  未找到匹配标的，可直接输入 6 位 A 股代码回车添加
                </div>
              ) : (
                suggestions.map((s) => (
                  <button
                    key={s.symbol}
                    type="button"
                    onClick={() => void handleAddStock(s.symbol, s.name)}
                    className="flex w-full items-center justify-between rounded-lg px-2.5 py-1.5 text-left text-xs transition hover:bg-black/10 cursor-pointer"
                  >
                    <span className="flex items-center gap-2">
                      <span
                        className="rounded px-1.5 py-0.5 text-[10px]"
                        style={{
                          background: "var(--bq-accent-soft)",
                          color: "var(--bq-accent)",
                        }}
                      >
                        {s.market}
                      </span>
                      <span className="font-medium">{s.name}</span>
                    </span>
                    <span className="font-mono opacity-65">{s.code}</span>
                  </button>
                ))
              )}
            </div>
          )}
        </div>

        {/* Right: Compact Breadth Pill + Auto Source Status + Refresh */}
        <div className="flex flex-wrap items-center gap-1.5 text-xs">
          {breadth.quoted > 0 && (
            <div
              className="flex items-center gap-2 rounded-lg border px-2 py-1.5 font-mono text-[11px] tabular-nums"
              style={{
                borderColor: "var(--bq-border)",
                background: "var(--bq-surface)",
              }}
              title={`当前列表共 ${breadth.quoted} 只已取得报价`}
            >
              <span style={getDeltaStyle(1)}>涨 {breadth.up}</span>
              <span style={getDeltaStyle(-1)}>跌 {breadth.down}</span>
              {breadth.flat > 0 && <span className="opacity-65">平 {breadth.flat}</span>}
            </div>
          )}

          <div
            className="flex items-center gap-1.5 rounded-lg border px-2.5 py-1.5 text-[11px]"
            style={{ borderColor: "var(--bq-border)", background: "var(--bq-surface)" }}
            title={snapshot?.last_error || "自动查询腾讯、新浪、东财，缺失的股票由下一源补查"}
          >
            <span
              className="h-1.5 w-1.5 shrink-0 rounded-full"
              style={{
                background: snapshot?.last_error
                  ? "var(--bq-danger)"
                  : snapshot?.is_trading_time
                    ? "#2f8564"
                    : "var(--bq-text-muted)",
              }}
            />
            <span>自动 · {activeSourceLabel}</span>
            {snapshot?.last_refresh_at && (
              <span className="font-mono tabular-nums opacity-75">
                {formatTimeShort(snapshot.last_refresh_at)}
              </span>
            )}
            {snapshot?.last_error ? (
              <span style={{ color: "var(--bq-danger)" }}>
                {visibleWatchlist.length === 0 || !quoteMap.size ? "暂无报价" : "部分缺报"}
              </span>
            ) : (
              !snapshot?.is_trading_time && <span className="opacity-65">休市</span>
            )}
          </div>

          <button
            type="button"
            disabled={refreshing}
            onClick={() => void handleRefresh()}
            className="flex items-center gap-1 rounded-lg border px-2.5 py-1.5 text-xs font-medium transition hover:bg-black/10 disabled:opacity-50 cursor-pointer"
            style={{
              borderColor: "var(--bq-border)",
              background: "var(--bq-surface)",
            }}
            title="立即手动刷新一次最新行情"
          >
            <RefreshCw size={13} className={refreshing ? "animate-spin" : ""} />
            刷新
          </button>
        </div>
      </div>

      {/* Row 2: Compact Utility, Sort, Hidden Alerts & Prevent Sleep Bar */}
      <div
        className="flex flex-wrap items-center justify-between gap-2 rounded-xl border px-2.5 py-1.5 text-xs"
        style={{
          borderColor: "var(--bq-border)",
          background: "var(--bq-surface)",
        }}
      >
        {/* Sort Segmented Controls */}
        <div className="flex flex-wrap items-center gap-1.5" data-bq-market-sort="true">
          <span className="text-[11px] opacity-60">排序</span>
          <div
            className="flex items-center overflow-hidden rounded-lg border"
            style={{
              borderColor: "var(--bq-border)",
              background: "var(--bq-bg)",
            }}
          >
            {SORT_PRESETS.map((preset) => {
              const active = sortMode === preset.id;
              return (
                <button
                  key={preset.id}
                  type="button"
                  onClick={() => handleChangeSortMode(preset.id)}
                  className="px-2 py-1 text-[11px] transition cursor-pointer whitespace-nowrap"
                  style={{
                    background: active ? "var(--bq-accent-soft)" : "transparent",
                    color: active ? "var(--bq-accent)" : "var(--bq-text)",
                    fontWeight: active ? 600 : 400,
                  }}
                >
                  {preset.label}
                </button>
              );
            })}
          </div>
        </div>

        {/* Utility Controls: Background Hidden Panel, Keep Awake, Interval, Trading Hours, Color Mode */}
        <div className="flex flex-wrap items-center gap-1.5">
          <button
            type="button"
            data-bq-hidden-panel-toggle="true"
            onClick={() => setShowHiddenPanel((v) => !v)}
            className="inline-flex items-center gap-1 rounded-lg border px-2 py-1 text-[11px] transition hover:bg-black/5 cursor-pointer whitespace-nowrap"
            style={{
              borderColor:
                showHiddenPanel || hiddenCleanable.length > 0
                  ? "var(--bq-accent)"
                  : "var(--bq-border)",
              background:
                showHiddenPanel || hiddenCleanable.length > 0
                  ? "var(--bq-accent-soft)"
                  : "var(--bq-bg)",
              color:
                showHiddenPanel || hiddenCleanable.length > 0
                  ? "var(--bq-accent)"
                  : "var(--bq-text)",
              fontWeight: showHiddenPanel || hiddenCleanable.length > 0 ? 600 : 400,
            }}
            title="查看不在列表但保留后台提醒的标的，并支持一键清理无效项"
          >
            <Bell size={11} />
            <span>后台提醒</span>
            {hiddenStocks.length > 0 && (
              <span className="font-mono tabular-nums">({hiddenStocks.length})</span>
            )}
            {hiddenCleanable.length > 0 && (
              <span className="ml-0.5 rounded px-1 text-[10px] opacity-90" style={{ background: "var(--bq-bg)" }}>
                可清{hiddenCleanable.length}
              </span>
            )}
          </button>

          {onTogglePreventSleep && (
            <button
              type="button"
              data-bq-prevent-sleep-toggle="true"
              disabled={togglingSleep}
              aria-pressed={preventSleep}
              onClick={() => void handleToggleSleepClick()}
              className="inline-flex items-center gap-1 rounded-lg border px-2 py-1 text-[11px] transition hover:bg-black/5 disabled:opacity-50 cursor-pointer whitespace-nowrap"
              style={{
                borderColor: preventSleep ? "var(--bq-accent)" : "var(--bq-border)",
                background: preventSleep ? "var(--bq-accent-soft)" : "var(--bq-bg)",
                color: preventSleep ? "var(--bq-accent)" : "var(--bq-text)",
                fontWeight: preventSleep ? 600 : 400,
              }}
              title="开启后阻止 Windows 自动息屏与休眠（适合盯盘常亮，退出 BQ 后自动恢复）"
            >
              {preventSleep ? <Sun size={11} /> : <Monitor size={11} />}
              <span>{preventSleep ? "防休眠·开" : "防休眠"}</span>
            </button>
          )}

          <select
            value={cfg.refresh_interval_secs}
            onChange={(e) => {
              void onUpdateMarketConfig({
                refresh_interval_secs: Number(e.target.value),
              });
            }}
            className="rounded-lg border px-2 py-1 text-[11px] outline-none cursor-pointer"
            style={{
              borderColor: "var(--bq-border)",
              background: "var(--bq-bg)",
              color: "var(--bq-text)",
            }}
            title="后台自动刷新间隔"
          >
            <option value={5}>5秒</option>
            <option value={10}>10秒</option>
            <option value={30}>30秒</option>
            <option value={60}>60秒</option>
            <option value={0}>仅手动</option>
          </select>

          <label
            className="flex cursor-pointer items-center gap-1 rounded-lg border px-2 py-1 text-[11px] whitespace-nowrap"
            style={{
              borderColor: "var(--bq-border)",
              background: "var(--bq-bg)",
            }}
            title="仅在 A 股交易时段 (09:15-11:32, 13:00-15:05) 自动刷新"
          >
            <input
              type="checkbox"
              checked={cfg.trading_hours_only}
              onChange={(e) => {
                void onUpdateMarketConfig({
                  trading_hours_only: e.target.checked,
                });
              }}
              className="h-3.5 w-3.5 accent-[var(--bq-accent)]"
            />
            <span>仅交易时段</span>
          </label>

          <div
            className="flex items-center overflow-hidden rounded-lg border"
            style={{
              borderColor: "var(--bq-border)",
              background: "var(--bq-bg)",
            }}
            title="切换涨跌配色模式"
          >
            {COLOR_SCHEMES.map((s) => {
              const active = (cfg.color_scheme || "soft-cn") === s.id;
              return (
                <button
                  key={s.id}
                  type="button"
                  onClick={() => {
                    void onUpdateMarketConfig({ color_scheme: s.id });
                  }}
                  className="px-2 py-1 text-[11px] transition cursor-pointer whitespace-nowrap"
                  style={{
                    background: active ? "var(--bq-accent-soft)" : "transparent",
                    color: active ? "var(--bq-accent)" : "var(--bq-text)",
                    fontWeight: active ? 600 : 400,
                  }}
                >
                  {s.label}
                </button>
              );
            })}
          </div>
        </div>
      </div>

      {/* Collapsible Hidden Background Alerts & Cleanup Panel */}
      {showHiddenPanel && (
        <div
          data-bq-hidden-panel="true"
          className="rounded-xl border px-3 py-2.5 text-xs"
          style={{
            borderColor: "var(--bq-accent)",
            background: "var(--bq-surface)",
          }}
        >
          <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
            <div className="flex flex-wrap items-center gap-2">
              <span className="font-semibold" style={{ color: "var(--bq-accent)" }}>
                后台监控（不在列表）
              </span>
              <span className="opacity-70">
                监控中 {hiddenActive.length} 只 · 无需提醒可清理 {hiddenCleanable.length} 只
              </span>
            </div>
            <div className="flex items-center gap-1.5">
              <button
                type="button"
                data-bq-cleanup-stale-stocks="true"
                disabled={cleaningHidden || hiddenCleanable.length === 0}
                onClick={() => void handleCleanupHidden()}
                className="inline-flex items-center gap-1 rounded-lg border px-2.5 py-1 text-[11px] font-medium transition hover:bg-black/5 disabled:opacity-45 cursor-pointer"
                style={{
                  borderColor:
                    hiddenCleanable.length > 0 ? "var(--bq-danger)" : "var(--bq-border)",
                  color:
                    hiddenCleanable.length > 0 ? "var(--bq-danger)" : "var(--bq-text-muted)",
                }}
                title="一键清除所有不在列表且没有启用中提醒规则的标的（及孤立已禁用提醒）"
              >
                <Trash2 size={11} />
                <span>清除无需提醒 ({hiddenCleanable.length})</span>
              </button>
              <button
                type="button"
                onClick={() => setShowHiddenPanel(false)}
                className="rounded p-1 opacity-60 transition hover:bg-black/10 hover:opacity-100 cursor-pointer"
                title="收起面板"
              >
                <X size={13} />
              </button>
            </div>
          </div>

          {hiddenStocks.length === 0 ? (
            <div className="rounded-lg border border-dashed px-3 py-4 text-center text-[11px] opacity-60" style={{ borderColor: "var(--bq-border)" }}>
              暂无已隐藏的标的。点击自选行操作栏的「隐藏」图标即可在列表中收起它，同时继续在后台保留价格提醒。
            </div>
          ) : (
            <div className="space-y-1.5 max-h-52 overflow-y-auto pr-0.5">
              {hiddenStocks.map((item) => {
                const q = quoteMap.get(item.symbol);
                const stockAlerts = alertsBySymbol.get(item.symbol) ?? [];
                const activeCount = stockAlerts.filter((a) => a.enabled).length;
                const cleanable = activeCount === 0;
                return (
                  <div
                    key={item.symbol}
                    data-bq-hidden-stock={item.symbol}
                    className="flex flex-wrap items-center justify-between gap-2 rounded-lg border px-2.5 py-2"
                    style={{
                      borderColor: "var(--bq-border)",
                      background: "var(--bq-bg)",
                    }}
                  >
                    <div className="min-w-0 flex-1 space-y-1">
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="font-semibold">{q?.name || item.name}</span>
                        <span className="font-mono text-[10.5px] opacity-55">
                          {item.symbol.toUpperCase()}
                        </span>
                        {q && (
                          <span className="font-mono text-[11px] tabular-nums" style={getDeltaStyle(q.change)}>
                            {q.price.toFixed(2)} ({q.change_pct >= 0 ? "+" : ""}{q.change_pct.toFixed(2)}%)
                          </span>
                        )}
                        <span
                          className="rounded px-1.5 py-0.5 text-[10px]"
                          style={{
                            background: cleanable
                              ? isDarkTheme
                                ? "rgba(255,255,255,0.08)"
                                : "rgba(0,0,0,0.06)"
                              : "var(--bq-accent-soft)",
                            color: cleanable ? "var(--bq-text-muted)" : "var(--bq-accent)",
                          }}
                        >
                          {cleanable ? "无需提醒（可清理）" : `后台监控中 · ${activeCount} 条提醒`}
                        </span>
                      </div>

                      {stockAlerts.length > 0 && (
                        <div className="flex flex-wrap items-center gap-1.5">
                          {stockAlerts.map((a) => (
                            <span
                              key={a.id}
                              className="inline-flex items-center gap-1 rounded border px-1.5 py-0.5 text-[10.5px]"
                              style={{ borderColor: "var(--bq-border)" }}
                            >
                              <button
                                type="button"
                                onClick={() => void handleToggleAlert(a)}
                                className="cursor-pointer opacity-80 hover:opacity-100"
                                title={a.enabled ? "暂停此提醒" : "重新启用"}
                                style={{
                                  color: a.enabled ? "var(--bq-accent)" : "var(--bq-text-muted)",
                                }}
                              >
                                {a.enabled ? <Bell size={10} /> : <BellOff size={10} />}
                              </button>
                              <span className={a.enabled ? "" : "opacity-55 line-through"}>
                                {formatConditionSummary(a.condition, a.threshold)}
                              </span>
                              {a.last_triggered_at && (
                                <button
                                  type="button"
                                  onClick={() => void handleResetAlert(a.id)}
                                  className="cursor-pointer opacity-70 hover:opacity-100"
                                  title="重置并重新启用"
                                >
                                  <RotateCcw size={10} />
                                </button>
                              )}
                              <button
                                type="button"
                                onClick={() => void handleDeleteAlert(a.id)}
                                className="cursor-pointer opacity-65 hover:opacity-100"
                                style={{ color: "var(--bq-danger)" }}
                                title="删除此提醒"
                              >
                                <X size={10} />
                              </button>
                            </span>
                          ))}
                        </div>
                      )}
                    </div>

                    <div className="flex shrink-0 items-center gap-1">
                      <button
                        type="button"
                        onClick={() => void handleUnhideStock(item.symbol, q?.name || item.name)}
                        className="inline-flex items-center gap-1 rounded-md border px-2 py-1 text-[11px] transition hover:bg-black/5 cursor-pointer"
                        style={{ borderColor: "var(--bq-border)" }}
                        title="恢复显示到自选列表"
                      >
                        <Eye size={11} />
                        恢复列表
                      </button>
                      <button
                        type="button"
                        onClick={() => void handleRemoveStock(item.symbol, q?.name || item.name)}
                        className="rounded-md p-1.5 opacity-70 transition hover:bg-black/10 hover:opacity-100 cursor-pointer"
                        style={{ color: "var(--bq-danger)" }}
                        title="彻底移除此标的及所有提醒"
                      >
                        <Trash2 size={12} />
                      </button>
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </div>
      )}

      {/* Subtle Recent Alert Trigger Strip */}
      {alertLogs.length > 0 && (
        <div
          className="flex flex-wrap items-center justify-between gap-2 rounded-xl border px-3 py-2 text-xs"
          style={{
            borderColor: unreadLogsCount > 0 ? "var(--bq-accent)" : "var(--bq-border)",
            background: unreadLogsCount > 0 ? "var(--bq-accent-soft)" : "var(--bq-surface)",
          }}
        >
          <div className="flex min-w-0 flex-1 flex-wrap items-center gap-x-3 gap-y-1">
            <span
              className="flex shrink-0 items-center gap-1 font-semibold"
              style={{ color: "var(--bq-accent)" }}
            >
              <Bell size={13} />
              触发记录{unreadLogsCount > 0 ? ` (${unreadLogsCount})` : ""}
            </span>
            {alertLogs.slice(0, 3).map((log) => (
              <span key={log.id} className={`truncate ${log.read ? "opacity-65" : "font-medium"}`}>
                {!log.read && "• "}
                {log.stock_name} {log.triggered_price.toFixed(2)}（
                {formatConditionSummary(log.condition, log.threshold)}）
                {log.note ? ` · ${log.note}` : ""}
              </span>
            ))}
          </div>
          <div className="flex shrink-0 items-center gap-2">
            {unreadLogsCount > 0 && (
              <button
                type="button"
                onClick={() => void handleMarkAllRead()}
                className="flex items-center gap-1 rounded px-2 py-0.5 transition hover:bg-black/10 cursor-pointer"
                style={{ color: "var(--bq-accent)" }}
              >
                <CheckCheck size={12} />
                全部已读
              </button>
            )}
            <button
              type="button"
              onClick={() => void handleClearLogs()}
              className="rounded px-2 py-0.5 opacity-70 transition hover:bg-black/10 hover:opacity-100 cursor-pointer"
            >
              清空
            </button>
          </div>
        </div>
      )}

      {/* Clean 7-Column Watchlist Table with Anti-Flat-Line Intraday Sparklines */}
      <div
        className="min-h-[150px] flex-1 overflow-auto rounded-xl border"
        style={{
          borderColor: "var(--bq-border)",
          background: "var(--bq-surface)",
        }}
      >
        {visibleWatchlist.length === 0 ? (
          <div className="flex h-full min-h-[220px] flex-col items-center justify-center gap-1.5 text-sm opacity-60">
            <div>
              {hiddenStocks.length > 0
                ? "当前列表为空（仍有隐藏标的保留在后台监控）"
                : "暂未添加 A 股自选标的"}
            </div>
            <div className="text-xs">
              {hiddenStocks.length > 0
                ? "点击上方「后台提醒」即可查看、恢复或一键清理无需提醒的标的"
                : "在上方输入 6 位代码或股票名称（如 600519 / 贵州茅台）即可开始盯盘"}
            </div>
          </div>
        ) : (
          <table className="w-full min-w-[500px] border-collapse text-left text-xs">
            <thead>
              <tr
                className="sticky top-0 z-10 border-b text-[11px] opacity-80"
                style={{
                  borderColor: "var(--bq-border)",
                  background: "var(--bq-bg-header)",
                }}
              >
                <th className="px-2 py-2 lg:px-3 font-medium">标的</th>
                <th className="px-1.5 py-2 lg:px-2 text-center font-medium whitespace-nowrap">
                  分时
                </th>
                <th className="px-1.5 py-2 lg:px-2.5 text-right font-medium whitespace-nowrap">
                  最新价
                </th>
                <th
                  className="px-1.5 py-2 lg:px-2.5 text-right font-medium"
                  aria-sort={pctAriaSort}
                >
                  <button
                    type="button"
                    onClick={() => handleChangeSortMode(nextChangePctSortMode(sortMode))}
                    className="inline-flex items-center justify-end gap-0.5 rounded px-1 py-0.5 transition hover:bg-black/10 cursor-pointer whitespace-nowrap"
                    style={
                      sortMode === "change_pct_desc" || sortMode === "change_pct_asc"
                        ? { color: "var(--bq-accent)", fontWeight: 600 }
                        : undefined
                    }
                    title="点击切换按涨跌幅排序（降序 / 升序 / 默认）"
                  >
                    <span>涨跌幅</span>
                    {sortMode === "change_pct_desc" ? (
                      <ArrowDown size={11} />
                    ) : sortMode === "change_pct_asc" ? (
                      <ArrowUp size={11} />
                    ) : (
                      <ArrowUpDown size={11} className="opacity-55" />
                    )}
                  </button>
                </th>
                <th
                  className="px-1.5 py-2 lg:px-2.5 text-right font-medium"
                  aria-sort={turnoverAriaSort}
                >
                  <button
                    type="button"
                    onClick={() => handleChangeSortMode(nextTurnoverSortMode(sortMode))}
                    className="inline-flex items-center justify-end gap-0.5 rounded px-1 py-0.5 transition hover:bg-black/10 cursor-pointer whitespace-nowrap"
                    style={
                      sortMode === "turnover_desc" || sortMode === "turnover_asc"
                        ? { color: "var(--bq-accent)", fontWeight: 600 }
                        : undefined
                    }
                    title="点击切换按成交额排序（降序 / 升序 / 默认）"
                  >
                    <span>成交额</span>
                    {sortMode === "turnover_desc" ? (
                      <ArrowDown size={11} />
                    ) : sortMode === "turnover_asc" ? (
                      <ArrowUp size={11} />
                    ) : (
                      <ArrowUpDown size={11} className="opacity-55" />
                    )}
                  </button>
                </th>
                <th className="px-1.5 py-2 lg:px-2.5 font-medium whitespace-nowrap">价格提醒</th>
                <th className="px-2 py-2 lg:px-3 text-right font-medium whitespace-nowrap">操作</th>
              </tr>
            </thead>
            <tbody>
              {sortedWatchlist.map((item) => {
                const q = quoteMap.get(item.symbol);
                const intraday = intradayMap[item.symbol] ?? null;
                const stockAlerts = alertsBySymbol.get(item.symbol) ?? [];
                const activeAlerts = stockAlerts.filter((a) => a.enabled);
                const triggeredOnce = stockAlerts.find(
                  (a) => !a.enabled && a.last_triggered_at
                );
                const isExpanded = expandedSymbol === item.symbol;
                const delta = q?.change ?? 0;
                const pct = q?.change_pct ?? 0;
                const deltaStyle = getDeltaStyle(delta);
                const deltaBadgeStyle = getDeltaBadgeStyle(delta);
                const prefix = getDeltaPrefix(delta);
                const marketBadge = getMarketBadge(item.symbol);
                const activityLabel = getActivitySubLabel(q);
                const ampPct = computeAmplitudePct(q);

                return (
                  <React.Fragment key={item.symbol}>
                    <tr
                      data-bq-stock-row={item.symbol}
                      className="cursor-pointer border-b transition hover:bg-black/5"
                      tabIndex={0}
                      aria-expanded={selected === item.symbol}
                      onClick={(e) => {
                        if (!(e.target as Element).closest("button,input,select,a"))
                          select(selected === item.symbol ? null : item.symbol);
                      }}
                      onKeyDown={(e) => {
                        if (e.target === e.currentTarget && ["Enter", " "].includes(e.key)) {
                          e.preventDefault();
                          e.currentTarget.click();
                        }
                      }}
                      style={{
                        borderColor: "var(--bq-border)",
                        background:
                          selected === item.symbol ? "var(--bq-surface)" : undefined,
                      }}
                    >
                      {/* 1. Stock Name + Market Badge + Code & Memo hint */}
                      <td className="px-2 py-2.5 lg:px-3">
                        <div className="flex items-center gap-1.5">
                          {item.pinned && (
                            <Pin
                              size={11}
                              className="shrink-0 fill-current"
                              style={{ color: "var(--bq-accent)" }}
                            />
                          )}
                          {marketBadge && (
                            <span
                              className="shrink-0 rounded px-1 py-0.25 text-[10px] leading-tight opacity-85"
                              style={{
                                background: "var(--bq-accent-soft)",
                                color: "var(--bq-accent)",
                              }}
                            >
                              {marketBadge}
                            </span>
                          )}
                          <span className="truncate text-[13px] font-semibold">
                            {q?.name || item.name}
                          </span>
                        </div>
                        <div className="mt-0.5 font-mono text-[10.5px] opacity-55 whitespace-nowrap">
                          {item.symbol.toUpperCase()} ·{" "}
                          {memoText(memos.data?.[item.symbol]) ? "有备注" : "点击备注"}
                        </div>
                      </td>

                      {/* 2. Intraday Mini Sparkline (Auto-scaled to prevent flat lines) */}
                      <td className="px-1.5 py-1.5 lg:px-2">
                        <div className="mx-auto w-[78px] max-lg:scale-90 origin-center">
                          <MiniIntradaySparkline
                            symbol={item.symbol}
                            series={intraday}
                            prevClose={q?.prev_close ?? 0}
                            change={delta}
                            colorScheme={cfg.color_scheme}
                            isDarkTheme={isDarkTheme}
                            mode={chartScaleMode}
                          />
                        </div>
                      </td>

                      {/* 3. Latest Price + Open Sub-line */}
                      <td className="px-1.5 py-2.5 lg:px-2.5 text-right tabular-nums">
                        <div
                          className="font-mono text-[13px] lg:text-[13.5px] font-semibold leading-tight"
                          style={deltaStyle}
                        >
                          {q ? q.price.toFixed(2) : "--"}
                        </div>
                        {q && q.open > 0 && (
                          <div className="mt-0.5 font-mono text-[10.5px] opacity-55 whitespace-nowrap">
                            开 {q.open.toFixed(2)}
                          </div>
                        )}
                      </td>

                      {/* 4. Merged Change % Pill + Change Amount Sub-line */}
                      <td className="px-1.5 py-2.5 lg:px-2.5 text-right tabular-nums">
                        {q ? (
                          <div className="flex flex-col items-end">
                            <span
                              className="inline-flex justify-end rounded-md px-1.5 py-0.5 font-mono text-[11.5px] lg:text-[12px] font-semibold leading-tight whitespace-nowrap"
                              style={deltaBadgeStyle}
                            >
                              {prefix}
                              {pct.toFixed(2)}%
                            </span>
                            <span
                              className="mt-0.5 font-mono text-[10.5px] leading-tight opacity-75 whitespace-nowrap"
                              style={deltaStyle}
                            >
                              {(cfg.color_scheme || "soft-cn") === "mono"
                                ? prefix
                                : delta > 0
                                  ? "+"
                                  : ""}
                              {delta.toFixed(2)}
                            </span>
                          </div>
                        ) : (
                          <span className="font-mono text-xs opacity-50">--</span>
                        )}
                      </td>

                      {/* 5. Turnover + Turnover Rate / Amplitude Sub-line */}
                      <td
                        className="px-1.5 py-2.5 lg:px-2.5 text-right tabular-nums"
                        title={buildQuoteTooltip(q)}
                      >
                        <div className="font-mono text-[11.5px] lg:text-[12px] font-medium leading-tight whitespace-nowrap">
                          {q ? formatTurnover(q.turnover) : "--"}
                        </div>
                        {activityLabel && (
                          <div className="mt-0.5 font-mono text-[10.5px] opacity-60 whitespace-nowrap">
                            {activityLabel}
                          </div>
                        )}
                      </td>

                      {/* 6. Price Alert Trigger Pill */}
                      <td className="px-1.5 py-2.5 lg:px-2.5">
                        <button
                          type="button"
                          onClick={() => handleToggleExpand(item.symbol, q)}
                          className="inline-flex max-w-[132px] lg:max-w-[160px] items-center gap-1 truncate rounded-md border px-1.5 py-0.5 text-[11px] transition hover:bg-black/5 cursor-pointer"
                          style={{
                            borderColor:
                              activeAlerts.length > 0 || triggeredOnce
                                ? "var(--bq-accent)"
                                : "var(--bq-border)",
                            background:
                              activeAlerts.length > 0
                                ? "var(--bq-accent-soft)"
                                : "transparent",
                            color:
                              activeAlerts.length > 0 || triggeredOnce
                                ? "var(--bq-accent)"
                                : "var(--bq-text-muted)",
                          }}
                        >
                          {activeAlerts.length > 0 ? (
                            <>
                              <Bell size={10} className="shrink-0" />
                              <span className="truncate">
                                {formatConditionSummary(
                                  activeAlerts[0].condition,
                                  activeAlerts[0].threshold
                                )}
                                {activeAlerts.length > 1
                                  ? ` +${activeAlerts.length - 1}`
                                  : ""}
                              </span>
                            </>
                          ) : triggeredOnce ? (
                            <>
                              <CheckCheck size={10} className="shrink-0" />
                              <span>已触发</span>
                            </>
                          ) : (
                            <span>+ 设提醒</span>
                          )}
                        </button>
                      </td>

                      {/* 7. Row Actions */}
                      <td className="px-2 py-2.5 lg:px-3 text-right whitespace-nowrap">
                        <div className="inline-flex items-center gap-0.5">
                          <button
                            type="button"
                            onClick={() => handleToggleExpand(item.symbol, q)}
                            title="管理该标的的价格提醒"
                            className="rounded p-1 lg:p-1.5 opacity-75 transition hover:bg-black/10 hover:opacity-100 cursor-pointer"
                            style={
                              isExpanded
                                ? { color: "var(--bq-accent)", opacity: 1 }
                                : undefined
                            }
                          >
                            <Bell size={13} />
                          </button>
                          <button
                            type="button"
                            onClick={() => void handleTogglePin(item.symbol)}
                            title={item.pinned ? "取消置顶" : "置顶该标的"}
                            className="rounded p-1 lg:p-1.5 opacity-75 transition hover:bg-black/10 hover:opacity-100 cursor-pointer"
                            style={
                              item.pinned
                                ? { color: "var(--bq-accent)", opacity: 1 }
                                : undefined
                            }
                          >
                            <Pin size={13} className={item.pinned ? "fill-current" : ""} />
                          </button>
                          <button
                            type="button"
                            onClick={() =>
                              void handleWriteStockNote(item.symbol, q?.name || item.name, q)
                            }
                            title="将当前行情写入复盘便签"
                            className="rounded p-1 lg:p-1.5 opacity-75 transition hover:bg-black/10 hover:opacity-100 cursor-pointer"
                          >
                            <FilePlus2 size={13} />
                          </button>
                          <button
                            type="button"
                            data-bq-hide-stock={item.symbol}
                            onClick={() =>
                              void handleHideStock(
                                item.symbol,
                                q?.name || item.name,
                                activeAlerts.length
                              )
                            }
                            title="从列表隐藏（保留后台提醒）"
                            className="rounded p-1 lg:p-1.5 opacity-75 transition hover:bg-black/10 hover:opacity-100 cursor-pointer"
                          >
                            <EyeOff size={13} />
                          </button>
                          <button
                            type="button"
                            onClick={() =>
                              void handleRemoveStock(item.symbol, q?.name || item.name)
                            }
                            title="移除自选并删除提醒"
                            className="rounded p-1 lg:p-1.5 opacity-70 transition hover:bg-black/10 hover:opacity-100 cursor-pointer"
                            style={{ color: "var(--bq-danger)" }}
                          >
                            <Trash2 size={13} />
                          </button>
                        </div>
                      </td>
                    </tr>

                    {/* Expandable Expanded Intraday Chart + Quote Metrics Strip + Stock Memo */}
                    {selected === item.symbol && (
                      <tr
                        className="border-b"
                        style={{
                          borderColor: "var(--bq-border)",
                          background: "var(--bq-bg)",
                        }}
                      >
                        <td colSpan={7} className="px-4 py-3">
                          <ExpandedIntradayChart
                            symbol={item.symbol}
                            series={intraday}
                            loading={Boolean(loadingIntraday[item.symbol])}
                            fallbackPrevClose={q?.prev_close ?? 0}
                            activeAlerts={activeAlerts}
                            colorScheme={cfg.color_scheme}
                            isDarkTheme={isDarkTheme}
                            change={delta}
                            scaleMode={chartScaleMode}
                            onScaleModeChange={handleChangeChartScaleMode}
                            onRefresh={() => void fetchSingleIntraday(item.symbol, true)}
                          />
                          {q && (
                            <div
                              data-bq-quote-detail={item.symbol}
                              className="mb-2.5 flex flex-wrap items-center gap-x-3.5 gap-y-1 rounded-lg border px-3 py-2 font-mono text-[11px] tabular-nums opacity-85"
                              style={{
                                borderColor: "var(--bq-border)",
                                background: "var(--bq-surface)",
                              }}
                            >
                              <span>今开 {q.open.toFixed(2)}</span>
                              <span>昨收 {q.prev_close.toFixed(2)}</span>
                              <span>最高 {q.high.toFixed(2)}</span>
                              <span>最低 {q.low.toFixed(2)}</span>
                              {ampPct !== null && <span>振幅 {ampPct.toFixed(2)}%</span>}
                              <span>成交量 {formatVolumeLots(q.volume)}</span>
                              <span>成交额 {formatTurnover(q.turnover)}</span>
                              {q.turnover_rate != null && q.turnover_rate > 0 && (
                                <span>换手率 {q.turnover_rate.toFixed(2)}%</span>
                              )}
                              {q.volume_ratio != null && q.volume_ratio > 0 && (
                                <span>量比 {q.volume_ratio.toFixed(2)}</span>
                              )}
                              <span className="opacity-70">
                                来源：{SOURCE_LABELS[q.source] || q.source}
                              </span>
                            </div>
                          )}
                          {memos.editor(item.symbol)}
                        </td>
                      </tr>
                    )}

                    {/* Expandable Single-Stock Alert Drawer */}
                    {isExpanded && (
                      <tr
                        className="border-b"
                        style={{
                          borderColor: "var(--bq-border)",
                          background: "var(--bq-bg)",
                        }}
                      >
                        <td colSpan={7} className="px-4 py-3">
                          <div className="space-y-2.5">
                            <div className="flex items-center justify-between">
                              <span className="text-xs font-semibold">
                                {q?.name || item.name}（{item.symbol.toUpperCase()}）· 自定义价格提醒
                              </span>
                              <button
                                type="button"
                                onClick={() => setExpandedSymbol(null)}
                                className="rounded p-1 opacity-60 hover:bg-black/10 hover:opacity-100 cursor-pointer"
                                title="收起"
                              >
                                <X size={13} />
                              </button>
                            </div>

                            {/* Existing Alert Rules */}
                            {stockAlerts.length > 0 ? (
                              <div className="space-y-1.5">
                                {stockAlerts.map((a) => (
                                  <div
                                    key={a.id}
                                    className="flex flex-wrap items-center justify-between gap-2 rounded-lg border px-3 py-1.5 text-xs"
                                    style={{
                                      borderColor: "var(--bq-border)",
                                      background: "var(--bq-surface)",
                                    }}
                                  >
                                    <div className="flex flex-wrap items-center gap-2">
                                      <button
                                        type="button"
                                        onClick={() => void handleToggleAlert(a)}
                                        className="flex items-center gap-1 rounded px-1.5 py-0.5 transition hover:bg-black/10 cursor-pointer"
                                        style={{
                                          color: a.enabled
                                            ? "var(--bq-accent)"
                                            : "var(--bq-text-muted)",
                                        }}
                                        title={a.enabled ? "点击暂停" : "点击启用"}
                                      >
                                        {a.enabled ? <Bell size={12} /> : <BellOff size={12} />}
                                      </button>
                                      <span
                                        className={
                                          a.enabled ? "font-medium" : "opacity-60 line-through"
                                        }
                                      >
                                        {formatConditionSummary(a.condition, a.threshold)}
                                      </span>
                                      <span
                                        className="rounded border px-1.5 py-0.5 text-[10px] opacity-75"
                                        style={{ borderColor: "var(--bq-border)" }}
                                      >
                                        {REPEAT_LABELS[a.repeat_mode] || a.repeat_mode}
                                        {a.repeat_mode === "cooldown"
                                          ? ` ${a.cooldown_minutes}m`
                                          : ""}
                                      </span>
                                      {a.write_to_note && (
                                        <span className="text-[10px] opacity-65">写入便签</span>
                                      )}
                                      {a.note && <span className="opacity-75">· {a.note}</span>}
                                      {a.last_triggered_at && (
                                        <span className="text-[11px] opacity-55">
                                          （上次触发 {a.last_triggered_price?.toFixed(2) ?? "--"} @{" "}
                                          {formatTimeShort(a.last_triggered_at)}）
                                        </span>
                                      )}
                                    </div>
                                    <div className="flex items-center gap-1">
                                      {a.last_triggered_at && (
                                        <button
                                          type="button"
                                          onClick={() => void handleResetAlert(a.id)}
                                          className="flex items-center gap-0.5 rounded border px-2 py-0.5 text-[11px] hover:bg-black/10 cursor-pointer"
                                          style={{ borderColor: "var(--bq-border)" }}
                                          title="清除触发状态并重新启用"
                                        >
                                          <RotateCcw size={10} />
                                          重置
                                        </button>
                                      )}
                                      <button
                                        type="button"
                                        onClick={() => void handleDeleteAlert(a.id)}
                                        className="rounded p-1 opacity-70 hover:bg-black/10 hover:opacity-100 cursor-pointer"
                                        style={{ color: "var(--bq-danger)" }}
                                        title="删除此提醒"
                                      >
                                        <Trash2 size={12} />
                                      </button>
                                    </div>
                                  </div>
                                ))}
                              </div>
                            ) : (
                              <div className="text-[11px] opacity-60">
                                该标的暂无提醒规则，可在下方快速添加。
                              </div>
                            )}

                            {/* Add New Alert Rule Inline Form */}
                            <div
                              className="flex flex-wrap items-center gap-2 rounded-lg border p-2.5 text-xs"
                              style={{
                                borderColor: "var(--bq-border)",
                                background: "var(--bq-surface)",
                              }}
                            >
                              <select
                                value={alertCond}
                                onChange={(e) =>
                                  handleCondChange(e.target.value as PriceAlertCondition, q)
                                }
                                className="rounded-md border px-2 py-1 text-xs outline-none cursor-pointer"
                                style={{
                                  borderColor: "var(--bq-border)",
                                  background: "var(--bq-bg)",
                                  color: "var(--bq-text)",
                                }}
                              >
                                {(Object.keys(CONDITION_LABELS) as PriceAlertCondition[]).map(
                                  (k) => (
                                    <option key={k} value={k}>
                                      {CONDITION_LABELS[k]}
                                    </option>
                                  )
                                )}
                              </select>

                              <input
                                type="number"
                                step={alertCond.startsWith("change_pct") ? "0.1" : "0.01"}
                                value={alertThreshold}
                                onChange={(e) => setAlertThreshold(e.target.value)}
                                placeholder={
                                  alertCond.startsWith("change_pct") ? "幅度%" : "目标价"
                                }
                                className="w-24 rounded-md border px-2 py-1 font-mono text-xs outline-none"
                                style={{
                                  borderColor: "var(--bq-border)",
                                  background: "var(--bq-bg)",
                                  color: "var(--bq-text)",
                                }}
                              />

                              <select
                                value={alertRepeat}
                                onChange={(e) =>
                                  setAlertRepeat(e.target.value as PriceAlertRepeatMode)
                                }
                                className="rounded-md border px-2 py-1 text-xs outline-none cursor-pointer"
                                style={{
                                  borderColor: "var(--bq-border)",
                                  background: "var(--bq-bg)",
                                  color: "var(--bq-text)",
                                }}
                              >
                                <option value="once">仅一次</option>
                                <option value="daily">每日一次</option>
                                <option value="cooldown">冷却重复</option>
                              </select>

                              {alertRepeat === "cooldown" && (
                                <label className="flex items-center gap-1">
                                  <input
                                    type="number"
                                    min={1}
                                    max={1440}
                                    value={alertCooldown}
                                    onChange={(e) => setAlertCooldown(e.target.value)}
                                    className="w-14 rounded-md border px-1.5 py-1 text-center font-mono text-xs outline-none"
                                    style={{
                                      borderColor: "var(--bq-border)",
                                      background: "var(--bq-bg)",
                                      color: "var(--bq-text)",
                                    }}
                                  />
                                  <span className="opacity-70">分钟</span>
                                </label>
                              )}

                              <input
                                type="text"
                                value={alertNote}
                                onChange={(e) => setAlertNote(e.target.value)}
                                placeholder="备注（如：减仓/关注支撑）"
                                className="min-w-[140px] flex-1 rounded-md border px-2 py-1 text-xs outline-none"
                                style={{
                                  borderColor: "var(--bq-border)",
                                  background: "var(--bq-bg)",
                                  color: "var(--bq-text)",
                                }}
                              />

                              <label className="flex cursor-pointer items-center gap-1 opacity-85">
                                <input
                                  type="checkbox"
                                  checked={alertWriteNote}
                                  onChange={(e) => setAlertWriteNote(e.target.checked)}
                                  className="h-3.5 w-3.5 accent-[var(--bq-accent)]"
                                />
                                <span>记入复盘便签</span>
                              </label>

                              <button
                                type="button"
                                disabled={savingAlert}
                                onClick={() =>
                                  void handleCreateAlert(item.symbol, q?.name || item.name)
                                }
                                className="rounded-md px-3 py-1 text-xs font-medium text-white transition opacity-95 hover:opacity-100 disabled:opacity-50 cursor-pointer"
                                style={{ background: "var(--bq-accent)" }}
                              >
                                添加提醒
                              </button>
                            </div>
                          </div>
                        </td>
                      </tr>
                    )}
                  </React.Fragment>
                );
              })}
            </tbody>
          </table>
        )}
      </div>

      {/* Subtle Footer Note */}
      <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] opacity-55">
        <span>
          点击表头「涨跌幅 / 成交额」排序 · 点击任意行展开分时大图与备注 · 可隐藏标的保留后台提醒
        </span>
        <span>
          {sortMode !== "default" ? `当前按${SORT_MODE_LABELS[sortMode]} · ` : ""}
          列表 {visibleWatchlist.length} 只
          {hiddenStocks.length > 0 ? ` · 隐藏 ${hiddenStocks.length} 只` : ""} · 启用提醒{" "}
          {alerts.filter((a) => a.enabled).length} 条
        </span>
      </div>
    </div>
  );
};
