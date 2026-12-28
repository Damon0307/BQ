import { useEffect, useRef, useState } from "react";
import { listen } from "@tauri-apps/api/event";
import { invoke } from "@tauri-apps/api/core";
import { isTauriRuntime } from "../lib/api";
import { alertFor, indexes, normalize, ageMs, fetchMarket, newAlerts, polling, Quote, Watch } from "../lib/market";

const card = "rounded-xl border border-[var(--bq-border)] bg-[var(--bq-surface)] p-3";
const btn = "cursor-pointer rounded-lg px-3 py-2 bg-[var(--bq-accent-soft)] text-[var(--bq-accent)] disabled:opacity-50";
const input = "w-24 rounded-lg border border-[var(--bq-border)] bg-transparent px-2 py-2";
const change = (q: Quote) => (q.pct > 0 ? "+" : "") + q.pct.toFixed(2) + "%";
const stamp = (q: Quote) => q.stamp.replace(/^(....)(..)(..)(..)(..)(..)$/, "$1-$2-$3 $4:$5:$6");

function Price({ q }: { q?: Quote }) {
  if (!q) return <div className="py-2 opacity-60">暂无报价</div>;
  return <>
    <div className="flex flex-wrap items-baseline gap-x-2 tabular-nums"
      style={{color: q.pct > 0 ? "#dc5252" : q.pct < 0 ? "#15956c" : undefined}}>
      <strong className="text-lg">{q.price.toFixed(2)}</strong>{change(q)}
    </div>
    <div className="opacity-65">{stamp(q)} · {q.source}{polling() && ageMs(q)>20000 ? " · 已延迟" : ""}</div>
  </>;
}

type Props = {
  active: boolean;
  popup: (message: string) => void;
  items: Watch[];
  save: (list: Watch[]) => Promise<void>;
  write: (title: string, content: string) => Promise<void>;
};

export function MarketPanel({ items, save, write, active, popup }: Props) {
  const [quotes, setQuotes] = useState<Record<string, Quote>>({});
  const [code, setCode] = useState("");
  const [upper, setUpper] = useState("");
  const [lower, setLower] = useState("");
  const [error, setError] = useState("");
  const [status, setStatus] = useState("");
  const [busy, setBusy] = useState(false);
  const [loading, setLoading] = useState(false);
  const [tick, setTick] = useState(0);
  const [now, setNow] = useState(Date.now);
  const seen = useRef(new Map<string,string>());
  const latest = useRef(popup);
  latest.current = popup;
  const key = JSON.stringify(items);
  useEffect(() => {
    if (!isTauriRuntime()) {
      setStatus("请在 BQ 桌面端打开行情");
      return;
    }
    const list: Watch[] = JSON.parse(key);
    for (const s of seen.current.keys()) {
      if (!list.some(i => i.symbol === s && (i.upper || i.lower))) seen.current.delete(s);
    }
    let disposed = false, pending = false;
    async function refresh(manual = false) {
      if (disposed || pending) return;
      const visible = active && !document.hidden;
      if (visible) setNow(Date.now());
      if (!(manual && visible) && !polling()) return;
      const symbols = visible ? [...indexes,...list.map(i=>i.symbol)] :
        list.filter(i=>i.upper || i.lower).map(i=>i.symbol);
      if (!symbols.length) return;
      pending = true;
      if (visible) setLoading(true);
      try {
        const next = await fetchMarket(symbols,(symbols,sina) =>
          invoke<string>("market_quotes", {symbols,sina}));
        if (disposed) return;
        const messages = newAlerts(list,next,seen.current);
        if (messages.length) {
          const body = messages.join(" · ");
          latest.current(body);
          void invoke("market_popup", {body}).catch(()=>setError("弹窗未能打开，请检查主窗口中的提醒"));
        }
        if (visible) {
          setQuotes(next);
          const count = Object.keys(next).length;
          const delayed = polling() && Object.values(next).some(q=>ageMs(q)>20000);
          setStatus(!count ? "双源均无有效报价，请检查网络或稍后重试" :
            count < symbols.length ? "部分行情缺失，缺失项暂停提醒" :
            delayed ? "部分报价延迟，延迟项暂停提醒" : "");
        }
      } finally {
        pending = false;
        if (!disposed) { setLoading(false); setNow(Date.now()); }
      }
    }
    const show = () => { if (!document.hidden) void refresh(true); };
    const first = window.setTimeout(() => void refresh(true),0);
    const off = listen("bq://market-tick", () => void refresh());
    document.addEventListener("visibilitychange", show);
    return () => {
      disposed = true;
      window.clearTimeout(first);
      void off.then(fn=>fn());
      document.removeEventListener("visibilitychange",show);
    };
  }, [key, tick, active]);

  async function run(fn: () => Promise<void>) {
    setBusy(true);
    setError("");
    try { await fn(); } catch { setError("操作失败，请检查便携目录写入权限"); }
    finally { setBusy(false); }
  }

  const symbol = normalize(code);
  const exists = items.some(i => i.symbol === symbol);
  function reset() { setCode(""); setUpper(""); setLower(""); setError(""); }
  function submit() {
    if (!symbol || indexes.includes(symbol)) return setError("请输入沪深京六位个股代码");
    if (!exists && items.length >= 30) return setError("最多添加 30 只自选股");
    if ([upper, lower].some(v => v && (!/^\d+(\.\d{1,2})?$/.test(v) || !(Number(v) > 0 && Number(v) < 1e7))) ||
        (upper && lower && Number(lower) >= Number(upper))) return setError("请输入正数，最多两位小数，下限须低于上限");
    const item = { symbol, upper: Number(upper) || undefined, lower: Number(lower) || undefined };
    void run(async () => {
      await save(exists ? items.map(i => i.symbol === symbol ? item : i) : [...items, item]);
      reset();
    });
  }

  return <section className="space-y-4 text-xs">
    <div className="flex flex-wrap items-center justify-between gap-2">
      <h2 className="text-base font-semibold">A 股盯盘</h2>
      <span className="ml-auto opacity-70">{polling(now) ? "约 5 秒刷新" : "当前时段暂停轮询"} · 北京时间</span>
      {isTauriRuntime() && <button className={btn} onClick={() => void invoke("market_popup", {
        body:"测试成功 · 到价时会在这里显示股票名称与价格。"
      }).catch(()=>setError("无法打开提醒弹窗"))}>测试提醒</button>}
      <button className={btn} disabled={loading} onClick={() => setTick(t => t + 1)}>{loading ? "更新中…" : "刷新"}</button>
    </div>
    <div className="grid grid-cols-3 gap-2">
      {indexes.map((s, i) => <div className={card} key={s}>
        {["上证指数", "深证成指", "创业板指"][i]}<Price q={quotes[s]} />
      </div>)}
    </div>
    {status && <p role="status">{status}</p>}
    <h3 className="text-sm font-semibold">我的自选 · {items.length} / 30</h3>
    <form className="flex flex-wrap items-center gap-2" onSubmit={e => { e.preventDefault(); submit(); }}>
      <input className={input} aria-label="股票代码" placeholder="六位代码" value={code} onChange={e => {
        const v = e.target.value;
        setCode(v);
        const row = items.find(x => x.symbol === normalize(v));
        setUpper(row?.upper?.toString() ?? ""); setLower(row?.lower?.toString() ?? "");
      }} />
      <input className={input} aria-label="上限价" placeholder="上限价" value={upper} onChange={e => setUpper(e.target.value)} />
      <input className={input} aria-label="下限价" placeholder="下限价" value={lower} onChange={e => setLower(e.target.value)} />
      <button className={btn} disabled={busy}>{exists ? "更新提醒" : "加入自选"}</button>
      {code && <button type="button" onClick={reset}>取消</button>}
    </form>
    {error && <p role="alert">{error}</p>}
    {!items.length && <div className={card}>输入股票代码添加自选。提醒价可以留空，之后点「设置」补充。</div>}
    {items.map(item => {
      const s = item.symbol, q = quotes[s];
      const hit = alertFor(item, q, now);
      return <div key={s} className={card + " flex flex-wrap items-center gap-3"}>
        <div className="min-w-24">
          <strong className="text-sm">{q?.name || s}</strong>
          <div className="opacity-60">{s.toUpperCase()}</div>
        </div>
        <Price q={q} />
        <div className="grid gap-1">
          <span>上 {item.upper ?? "—"} · 下 {item.lower ?? "—"}</span>
          {hit && <strong role="alert" className="rounded bg-amber-200 px-2 py-1 text-amber-950">{hit}</strong>}
        </div>
        <div className="ml-auto flex items-center gap-3">
          <button onClick={() => { setCode(s); setUpper(String(item.upper ?? "")); setLower(String(item.lower ?? "")); document.querySelector<HTMLInputElement>('[aria-label="股票代码"]')?.focus(); }}>设置</button>
          <button disabled={busy || !q} className={btn} onClick={() => void run(() => write(
            "盯盘 · " + q.name + " " + s,
            [stamp(q) + "  " + q.price.toFixed(2) + "  " + change(q), "提醒上限 " + (item.upper ?? "—") + " / 下限 " + (item.lower ?? "—"),
             "", "板块与指数表现：", "首板低点与分歧承接：", "持有第几天 / 是否已试盘一次：", "- [ ] 第 4–5 天复核异动与退出条件"].join("\n")
          ))}>记复盘</button>
          <button disabled={busy} onClick={() => void run(async () => {
            await save(items.filter(x => x.symbol !== s)); if (symbol === s) reset();
          })}>移除</button>
        </div>
      </div>;
    })}
    <p className="leading-5 opacity-70">腾讯行情 · 缺失或延迟时尝试新浪。仅发送查询代码。工作日 09:15–11:31、13:00–15:01 轮询，未排除节假日。报价可能延迟，请核对时间。设置提醒价后，切换页面或隐藏主窗仍会监测该股票。超过 20 秒的报价不触发。到价弹窗显示 12 秒，老板键隐藏期间不弹出。</p>
  </section>;
}
