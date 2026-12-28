import React, { useEffect, useMemo, useRef, useState } from "react";
import {
  Bell,
  BellOff,
  CheckCheck,
  ChevronDown,
  FilePlus2,
  Pin,
  Plus,
  RefreshCw,
  RotateCcw,
  Search,
  Server,
  Trash2,
  X,
} from "lucide-react";
import { api, errorMessage } from "../lib/api";
import {
  MarketColorScheme,
  MarketConfig,
  MarketSnapshot,
  MarketSourceMode,
  Note,
  PriceAlert,
  PriceAlertCondition,
  PriceAlertRepeatMode,
  StockQuote,
  StockSearchResult,
} from "../types";

interface MarketWatchViewProps {
  snapshot: MarketSnapshot | null;
  isDarkTheme?: boolean;
  onSnapshotChange: (snap: MarketSnapshot) => void;
  onUpdateMarketConfig: (patch: Partial<MarketConfig>) => Promise<void>;
  onCreatedNote?: (note: Note) => void;
  onToast: (msg: string) => void;
}

const SOURCE_LABELS: Record<string, string> = {
  auto: "自动主备",
  tencent: "腾讯源",
  sina: "新浪源",
  eastmoney: "东财源",
};

const COLOR_SCHEMES: { id: MarketColorScheme; label: string }[] = [
  { id: "soft-cn", label: "柔和红绿" },
  { id: "mono", label: "素色隐身" },
  { id: "soft-us", label: "绿涨红跌" },
];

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

function formatTurnover(wan: number): string {
  if (!wan || wan <= 0) return "--";
  if (wan >= 10000) return `${(wan / 10000).toFixed(2)}亿`;
  return `${wan.toFixed(0)}万`;
}

export const MarketWatchView: React.FC<MarketWatchViewProps> = ({
  snapshot,
  isDarkTheme = false,
  onSnapshotChange,
  onUpdateMarketConfig,
  onCreatedNote,
  onToast,
}) => {
  const [query, setQuery] = useState("");
  const [suggestions, setSuggestions] = useState<StockSearchResult[]>([]);
  const [showSuggest, setShowSuggest] = useState(false);
  const [adding, setAdding] = useState(false);
  const [refreshing, setRefreshing] = useState(false);
  const [probing, setProbing] = useState(false);
  const [showSourcePanel, setShowSourcePanel] = useState(false);
  const [expandedSymbol, setExpandedSymbol] = useState<string | null>(null);

  // Add-alert form state for the currently expanded stock
  const [alertCond, setAlertCond] = useState<PriceAlertCondition>("price_gte");
  const [alertThreshold, setAlertThreshold] = useState("");
  const [alertRepeat, setAlertRepeat] = useState<PriceAlertRepeatMode>("once");
  const [alertCooldown, setAlertCooldown] = useState("30");
  const [alertNote, setAlertNote] = useState("");
  const [alertWriteNote, setAlertWriteNote] = useState(false);
  const [savingAlert, setSavingAlert] = useState(false);

  const searchWrapRef = useRef<HTMLDivElement | null>(null);
  const sourceWrapRef = useRef<HTMLDivElement | null>(null);
  const initialFetchedRef = useRef(false);

  const cfg: MarketConfig = snapshot?.config ?? {
    source_mode: "auto",
    refresh_interval_secs: 10,
    trading_hours_only: true,
    color_scheme: "soft-cn",
  };
  const watchlist = snapshot?.watchlist ?? [];
  const alerts = snapshot?.alerts ?? [];
  const alertLogs = snapshot?.alert_logs ?? [];
  const sourceHealth = snapshot?.source_health ?? [];

  const quoteMap = useMemo(() => {
    const map = new Map<string, StockQuote>();
    for (const q of snapshot?.quotes ?? []) {
      map.set(q.symbol, q);
    }
    return map;
  }, [snapshot?.quotes]);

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

  // Close dropdowns on outside click or Escape
  useEffect(() => {
    if (!showSuggest && !showSourcePanel) return;
    const onPointerDown = (e: MouseEvent) => {
      if (
        showSuggest &&
        searchWrapRef.current &&
        !searchWrapRef.current.contains(e.target as Node)
      ) {
        setShowSuggest(false);
      }
      if (
        showSourcePanel &&
        sourceWrapRef.current &&
        !sourceWrapRef.current.contains(e.target as Node)
      ) {
        setShowSourcePanel(false);
      }
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        setShowSuggest(false);
        setShowSourcePanel(false);
      }
    };
    document.addEventListener("mousedown", onPointerDown);
    window.addEventListener("keydown", onKeyDown);
    return () => {
      document.removeEventListener("mousedown", onPointerDown);
      window.removeEventListener("keydown", onKeyDown);
    };
  }, [showSuggest, showSourcePanel]);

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
      snapshot.watchlist.length > 0 &&
      snapshot.quotes.length === 0 &&
      !initialFetchedRef.current
    ) {
      initialFetchedRef.current = true;
      void handleRefresh();
    }
  }, [snapshot]);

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

  const getDeltaPrefix = (delta: number): string => {
    if (Math.abs(delta) < 1e-6) return "";
    if ((cfg.color_scheme || "soft-cn") === "mono") {
      return delta > 0 ? "▲ " : "▼ ";
    }
    return delta > 0 ? "+" : "";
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
      if (next.last_error) {
        onToast(`刷新异常：${next.last_error}`);
      }
    } catch (err) {
      onToast(`刷新失败：${errorMessage(err, "网络异常")}`);
    } finally {
      setRefreshing(false);
    }
  };

  const handleProbeSources = async () => {
    if (probing) return;
    setProbing(true);
    try {
      await api.testMarketSources();
      await reloadSnapshot();
      onToast("已完成三源连通性测速");
    } catch {
      onToast("数据源测速失败");
    } finally {
      setProbing(false);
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

  const handleRemoveStock = async (symbol: string, name: string) => {
    try {
      await api.removeWatchStock(symbol);
      if (expandedSymbol === symbol) setExpandedSymbol(null);
      await reloadSnapshot();
      onToast(`已移除 ${name}`);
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
    const summary = q
      ? `> 记录时间：${timeLabel}（来源：${SOURCE_LABELS[q.source] || q.source}）\n\n- 最新价：**${q.price.toFixed(2)}**（${q.change >= 0 ? "+" : ""}${q.change.toFixed(2)} / ${q.change_pct >= 0 ? "+" : ""}${q.change_pct.toFixed(2)}%）\n- 今开 / 昨收：${q.open.toFixed(2)} / ${q.prev_close.toFixed(2)}\n- 日内区间：${q.low.toFixed(2)} – ${q.high.toFixed(2)}\n- 成交额：${formatTurnover(q.turnover)}\n\n## 观察记录\n- [ ] `
      : `> 记录时间：${timeLabel}\n\n## 观察记录\n- [ ] `;
    try {
      const note = await api.createStockNote(symbol, name, summary);
      onCreatedNote?.(note);
      onToast(`已为「${name}」创建盯盘便签`);
    } catch {
      onToast("创建盯盘便签失败");
    }
  };

  const activeSourceLabel = snapshot?.active_source
    ? SOURCE_LABELS[snapshot.active_source] || snapshot.active_source
    : SOURCE_LABELS[cfg.source_mode] || "待刷新";

  return (
    <div className="flex h-full flex-col gap-3.5 text-sm">
      {/* Top Compact Control Bar */}
      <div className="flex flex-wrap items-center justify-between gap-2.5">
        {/* A-share Search & Quick Add */}
        <div ref={searchWrapRef} className="relative flex min-w-[230px] flex-1 max-w-md items-center gap-1.5">
          <div
            className="flex flex-1 items-center gap-2 rounded-lg border px-2.5 py-1.5"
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
              className="w-full bg-transparent text-xs outline-none"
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

        {/* Right Controls: Source Popover, Interval, Trading Hours, Color Mode, Manual Refresh */}
        <div className="flex flex-wrap items-center gap-2 text-xs">
          {/* Multi-source health pill & switcher */}
          <div ref={sourceWrapRef} className="relative">
            <button
              type="button"
              onClick={() => setShowSourcePanel((v) => !v)}
              className="flex items-center gap-1.5 rounded-lg border px-2.5 py-1.5 transition hover:bg-black/5 cursor-pointer"
              style={{
                borderColor: showSourcePanel ? "var(--bq-accent)" : "var(--bq-border)",
                background: "var(--bq-surface)",
              }}
              title="查看多源状态、切换数据源或测速"
            >
              <span
                className="inline-block h-1.5 w-1.5 rounded-full"
                style={{
                  background: snapshot?.last_error
                    ? "var(--bq-danger)"
                    : snapshot?.is_trading_time
                      ? "#2f8564"
                      : "var(--bq-text-muted)",
                }}
              />
              <span>
                {activeSourceLabel} · {formatTimeShort(snapshot?.last_refresh_at)}
              </span>
              {!snapshot?.is_trading_time && (
                <span className="opacity-55">休市</span>
              )}
              <ChevronDown size={12} className="opacity-60" />
            </button>

            {showSourcePanel && (
              <div
                className="absolute top-10 right-0 z-40 w-80 rounded-xl border p-3 shadow-2xl"
                style={{
                  background: "var(--bq-bg)",
                  borderColor: "var(--bq-border)",
                }}
              >
                <div className="mb-2 flex items-center justify-between">
                  <span className="flex items-center gap-1.5 text-xs font-semibold">
                    <Server size={13} />
                    多源行情与故障转移
                  </span>
                  <button
                    type="button"
                    disabled={probing}
                    onClick={() => void handleProbeSources()}
                    className="flex items-center gap-1 rounded border px-2 py-0.5 text-[11px] transition hover:bg-black/10 disabled:opacity-50 cursor-pointer"
                    style={{ borderColor: "var(--bq-border)" }}
                  >
                    <RefreshCw size={11} className={probing ? "animate-spin" : ""} />
                    {probing ? "测速中..." : "测试连通性"}
                  </button>
                </div>

                <div className="mb-2.5 grid grid-cols-4 gap-1">
                  {(["auto", "tencent", "sina", "eastmoney"] as MarketSourceMode[]).map((m) => (
                    <button
                      key={m}
                      type="button"
                      onClick={() => {
                        void onUpdateMarketConfig({ source_mode: m });
                      }}
                      className="rounded-md border py-1 text-[11px] transition cursor-pointer"
                      style={{
                        borderColor:
                          cfg.source_mode === m ? "var(--bq-accent)" : "var(--bq-border)",
                        background:
                          cfg.source_mode === m ? "var(--bq-accent-soft)" : "var(--bq-surface)",
                        color:
                          cfg.source_mode === m ? "var(--bq-accent)" : "var(--bq-text)",
                      }}
                    >
                      {m === "auto" ? "自动" : SOURCE_LABELS[m].replace("源", "")}
                    </button>
                  ))}
                </div>

                <div className="space-y-1.5 border-t pt-2" style={{ borderColor: "var(--bq-border)" }}>
                  {sourceHealth.map((h) => (
                    <div
                      key={h.id}
                      className="flex items-center justify-between rounded-md px-2 py-1 text-[11px]"
                      style={{ background: "var(--bq-surface)" }}
                    >
                      <span className="flex items-center gap-1.5">
                        <span
                          className="inline-block h-1.5 w-1.5 rounded-full"
                          style={{
                            background: h.last_checked_at
                              ? h.ok
                                ? "#2f8564"
                                : "var(--bq-danger)"
                              : "var(--bq-text-muted)",
                          }}
                        />
                        <span>{h.label}</span>
                      </span>
                      <span className="font-mono opacity-75">
                        {h.last_checked_at
                          ? h.ok
                            ? `${h.latency_ms ?? 0} ms`
                            : "不可用"
                          : "未检测"}
                      </span>
                    </div>
                  ))}
                </div>
                {snapshot?.last_error && (
                  <div
                    className="mt-2 rounded-md border px-2 py-1 text-[11px]"
                    style={{
                      borderColor: "var(--bq-danger)",
                      color: "var(--bq-danger)",
                    }}
                  >
                    {snapshot.last_error}
                  </div>
                )}
              </div>
            )}
          </div>

          {/* Refresh Interval */}
          <select
            value={cfg.refresh_interval_secs}
            onChange={(e) => {
              void onUpdateMarketConfig({
                refresh_interval_secs: Number(e.target.value),
              });
            }}
            className="rounded-lg border px-2 py-1.5 text-xs outline-none cursor-pointer"
            style={{
              borderColor: "var(--bq-border)",
              background: "var(--bq-surface)",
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
            className="flex cursor-pointer items-center gap-1 rounded-lg border px-2 py-1.5"
            style={{
              borderColor: "var(--bq-border)",
              background: "var(--bq-surface)",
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

          {/* 3-State Color Scheme */}
          <div
            className="flex items-center overflow-hidden rounded-lg border"
            style={{
              borderColor: "var(--bq-border)",
              background: "var(--bq-surface)",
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
                  className="px-2 py-1.5 text-[11px] transition cursor-pointer"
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

          <button
            type="button"
            disabled={refreshing}
            onClick={() => void handleRefresh()}
            className="flex items-center gap-1 rounded-lg border px-2.5 py-1.5 font-medium transition hover:bg-black/10 disabled:opacity-50 cursor-pointer"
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
            <span className="flex shrink-0 items-center gap-1 font-semibold" style={{ color: "var(--bq-accent)" }}>
              <Bell size={13} />
              触发记录{unreadLogsCount > 0 ? ` (${unreadLogsCount})` : ""}
            </span>
            {alertLogs.slice(0, 3).map((log) => (
              <span key={log.id} className={`truncate ${log.read ? "opacity-65" : "font-medium"}`}>
                {!log.read && "• "}
                {log.stock_name} {log.triggered_price.toFixed(2)}（{formatConditionSummary(log.condition, log.threshold)}）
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

      {/* Clean Minimal Watchlist Table */}
      <div
        className="min-h-0 flex-1 overflow-auto rounded-xl border"
        style={{
          borderColor: "var(--bq-border)",
          background: "var(--bq-surface)",
        }}
      >
        {watchlist.length === 0 ? (
          <div className="flex h-full min-h-[220px] flex-col items-center justify-center gap-1.5 text-sm opacity-60">
            <div>暂未添加 A 股自选标的</div>
            <div className="text-xs">在上方输入 6 位代码或股票名称（如 600519 / 贵州茅台）即可开始盯盘</div>
          </div>
        ) : (
          <table className="w-full border-collapse text-left text-xs">
            <thead>
              <tr
                className="sticky top-0 z-10 border-b text-[11px] opacity-70"
                style={{
                  borderColor: "var(--bq-border)",
                  background: "var(--bq-bg-header)",
                }}
              >
                <th className="px-3.5 py-2.5 font-medium">标的</th>
                <th className="px-3 py-2.5 text-right font-medium">最新价</th>
                <th className="px-3 py-2.5 text-right font-medium">涨跌幅</th>
                <th className="px-3 py-2.5 text-right font-medium">涨跌额</th>
                <th className="hidden px-3 py-2.5 text-right font-medium md:table-cell">日内区间</th>
                <th className="px-3 py-2.5 font-medium">价格提醒</th>
                <th className="px-3.5 py-2.5 text-right font-medium">操作</th>
              </tr>
            </thead>
            <tbody>
              {watchlist.map((item) => {
                const q = quoteMap.get(item.symbol);
                const stockAlerts = alertsBySymbol.get(item.symbol) ?? [];
                const activeAlerts = stockAlerts.filter((a) => a.enabled);
                const triggeredOnce = stockAlerts.find(
                  (a) => !a.enabled && a.last_triggered_at
                );
                const isExpanded = expandedSymbol === item.symbol;
                const delta = q?.change ?? 0;
                const pct = q?.change_pct ?? 0;
                const deltaStyle = getDeltaStyle(delta);
                const prefix = getDeltaPrefix(delta);

                return (
                  <React.Fragment key={item.symbol}>
                    <tr
                      className="border-b transition hover:bg-black/5"
                      style={{ borderColor: "var(--bq-border)" }}
                    >
                      <td className="px-3.5 py-2.5">
                        <div className="flex items-center gap-1.5">
                          {item.pinned && (
                            <Pin
                              size={11}
                              className="shrink-0 fill-current"
                              style={{ color: "var(--bq-accent)" }}
                            />
                          )}
                          <span className="text-[13px] font-medium">{q?.name || item.name}</span>
                        </div>
                        <div className="mt-0.5 font-mono text-[11px] opacity-55">
                          {item.symbol.toUpperCase()}
                        </div>
                      </td>

                      <td
                        className="px-3 py-2.5 text-right font-mono text-[13px] font-semibold tabular-nums"
                        style={deltaStyle}
                      >
                        {q ? q.price.toFixed(2) : "--"}
                      </td>

                      <td
                        className="px-3 py-2.5 text-right font-mono font-medium tabular-nums"
                        style={deltaStyle}
                      >
                        {q ? `${prefix}${pct.toFixed(2)}%` : "--"}
                      </td>

                      <td
                        className="px-3 py-2.5 text-right font-mono tabular-nums"
                        style={deltaStyle}
                      >
                        {q
                          ? `${(cfg.color_scheme || "soft-cn") === "mono" ? prefix : delta > 0 ? "+" : ""}${delta.toFixed(2)}`
                          : "--"}
                      </td>

                      <td className="hidden px-3 py-2.5 text-right font-mono text-[11px] tabular-nums opacity-70 md:table-cell">
                        {q ? `${q.low.toFixed(2)} – ${q.high.toFixed(2)}` : "--"}
                      </td>

                      <td className="px-3 py-2.5">
                        <button
                          type="button"
                          onClick={() => handleToggleExpand(item.symbol, q)}
                          className="inline-flex max-w-[180px] items-center gap-1 truncate rounded-md border px-2 py-0.5 text-[11px] transition hover:bg-black/5 cursor-pointer"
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
                                {activeAlerts.length > 1 ? ` +${activeAlerts.length - 1}` : ""}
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

                      <td className="px-3.5 py-2.5 text-right">
                        <div className="inline-flex items-center gap-0.5">
                          <button
                            type="button"
                            onClick={() => handleToggleExpand(item.symbol, q)}
                            title="管理该标的的价格提醒"
                            className="rounded p-1.5 opacity-75 transition hover:bg-black/10 hover:opacity-100 cursor-pointer"
                            style={isExpanded ? { color: "var(--bq-accent)", opacity: 1 } : undefined}
                          >
                            <Bell size={13} />
                          </button>
                          <button
                            type="button"
                            onClick={() => void handleTogglePin(item.symbol)}
                            title={item.pinned ? "取消置顶" : "置顶该标的"}
                            className="rounded p-1.5 opacity-75 transition hover:bg-black/10 hover:opacity-100 cursor-pointer"
                            style={item.pinned ? { color: "var(--bq-accent)", opacity: 1 } : undefined}
                          >
                            <Pin size={13} className={item.pinned ? "fill-current" : ""} />
                          </button>
                          <button
                            type="button"
                            onClick={() => void handleWriteStockNote(item.symbol, q?.name || item.name, q)}
                            title="将当前行情写入复盘便签"
                            className="rounded p-1.5 opacity-75 transition hover:bg-black/10 hover:opacity-100 cursor-pointer"
                          >
                            <FilePlus2 size={13} />
                          </button>
                          <button
                            type="button"
                            onClick={() => void handleRemoveStock(item.symbol, q?.name || item.name)}
                            title="移除自选"
                            className="rounded p-1.5 opacity-70 transition hover:bg-black/10 hover:opacity-100 cursor-pointer"
                            style={{ color: "var(--bq-danger)" }}
                          >
                            <Trash2 size={13} />
                          </button>
                        </div>
                      </td>
                    </tr>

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
                                      <span className={a.enabled ? "font-medium" : "opacity-60 line-through"}>
                                        {formatConditionSummary(a.condition, a.threshold)}
                                      </span>
                                      <span className="rounded border px-1.5 py-0.5 text-[10px] opacity-75" style={{ borderColor: "var(--bq-border)" }}>
                                        {REPEAT_LABELS[a.repeat_mode] || a.repeat_mode}
                                        {a.repeat_mode === "cooldown" ? ` ${a.cooldown_minutes}m` : ""}
                                      </span>
                                      {a.write_to_note && (
                                        <span className="text-[10px] opacity-65">写入便签</span>
                                      )}
                                      {a.note && <span className="opacity-75">· {a.note}</span>}
                                      {a.last_triggered_at && (
                                        <span className="text-[11px] opacity-55">
                                          （上次触发 {a.last_triggered_price?.toFixed(2) ?? "--"} @ {formatTimeShort(a.last_triggered_at)}）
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
                              <div className="text-[11px] opacity-60">该标的暂无提醒规则，可在下方快速添加。</div>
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
                                {(Object.keys(CONDITION_LABELS) as PriceAlertCondition[]).map((k) => (
                                  <option key={k} value={k}>
                                    {CONDITION_LABELS[k]}
                                  </option>
                                ))}
                              </select>

                              <input
                                type="number"
                                step={alertCond.startsWith("change_pct") ? "0.1" : "0.01"}
                                value={alertThreshold}
                                onChange={(e) => setAlertThreshold(e.target.value)}
                                placeholder={alertCond.startsWith("change_pct") ? "幅度%" : "目标价"}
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
          支持沪 / 深 / 北交所 A 股与指数 · 三源自动容灾（腾讯 / 新浪 / 东财）· 数据仅作盯盘参考
        </span>
        <span>
          自选 {watchlist.length} 只 · 启用提醒 {alerts.filter((a) => a.enabled).length} 条
        </span>
      </div>
    </div>
  );
};
