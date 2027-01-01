import { useEffect, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { isTauriRuntime } from "../lib/api";

const FIXED_QUESTIONS = [
  {
    key: "sector",
    index: 0,
    label: "1. 板块节奏怎么样？",
    placeholder: "如：主线领涨 / 轮动分歧 / 退潮观望…",
  },
  {
    key: "stock",
    index: 1,
    label: "2. 个股情况怎么样？",
    placeholder: "如：放量突破 / 承接强弱 / 关键支撑位…",
  },
] as const;

type Memos = Record<string, string[]>;
let pending = Promise.resolve();
const dirty = new Map<string, string[]>();

export async function flushMemos() {
  await pending;
  if (dirty.size) {
    throw new Error("有盯盘备注未保存，请在盯盘页展开备注并重试");
  }
}

export async function readMemos(): Promise<Memos> {
  await pending;
  const saved = isTauriRuntime()
    ? await invoke<Memos>("stock_memos")
    : JSON.parse(localStorage.getItem("bq_memos") || "{}");
  return { ...saved, ...Object.fromEntries(dirty) };
}

export function memoText(values?: string[]) {
  if (!values) return "";
  const lines: string[] = [];
  if (values[0]?.trim()) lines.push(`${FIXED_QUESTIONS[0].label} ${values[0].trim()}`);
  if (values[1]?.trim()) lines.push(`${FIXED_QUESTIONS[1].label} ${values[1].trim()}`);
  if (values[2]?.trim()) lines.push(`其他备注：\n${values[2].trim()}`);
  return lines.length ? lines.join("\n\n") + "\n\n" : "";
}

export function useMemos(onToast: (s: string) => void) {
  const [data, set] = useState<Memos | null>(null);
  const [status, indicate] = useState("");
  useEffect(() => {
    let active = true;
    readMemos().then(m => {
      if (active) {
        set(m);
        if (dirty.size) indicate("存在未保存的备注");
      }
    }).catch(() => onToast("读取备注失败，请重新进入盯盘页"));
    return () => { active = false; };
  }, []);
  function save(symbol: string, values: string[]) {
    dirty.set(symbol, values);
    set(old => ({ ...old, [symbol]: values }));
    indicate("保存中…");
    pending = pending.then(async () => {
      if (dirty.get(symbol) !== values) return;
      if (isTauriRuntime()) await invoke("stock_memos", { symbol, values });
      else localStorage.setItem("bq_memos", JSON.stringify({
        ...JSON.parse(localStorage.getItem("bq_memos") || "{}"), [symbol]: values
      }));
      if (dirty.get(symbol) === values) dirty.delete(symbol);
      indicate(dirty.size ? "仍有备注待保存" : "已保存");
    }).catch(() => {
      indicate("保存失败，请重试");
      onToast("备注未保存，请检查磁盘后重试");
    });
  }
  function editor(symbol: string) {
    if (!data) return "备注暂不可用";
    const raw = data[symbol];
    const values: [string, string, string] = [
      raw?.[0] ?? "",
      raw?.[1] ?? "",
      raw?.[2] ?? "",
    ];
    const updateField = (idx: 0 | 1 | 2, nextVal: string) => {
      const next: [string, string, string] = [...values];
      next[idx] = nextVal;
      save(symbol, next);
    };
    const focusSibling = (el: HTMLElement, field: string) => {
      const box = el.closest("[data-bq-stock-memo]");
      const target = box?.querySelector<HTMLElement>(`[data-bq-memo-field="${field}"]`);
      target?.focus();
    };
    return (
      <div
        data-bq-stock-memo={symbol}
        className="rounded-lg border px-3 py-2.5 text-xs"
        style={{
          borderColor: "var(--bq-border)",
          background: "var(--bq-surface)",
        }}
      >
        <div className="mb-1.5 flex items-center justify-between gap-2">
          <span className="font-semibold opacity-80">观察记录</span>
          <div role="status" className="text-[11px] opacity-65">
            {status || "自动保存"}
            {dirty.size > 0 && status !== "保存中…" && (
              <button
                type="button"
                className="ml-2 underline cursor-pointer"
                onClick={() => dirty.forEach((v, k) => save(k, v))}
              >
                重试
              </button>
            )}
          </div>
        </div>

        <div className="divide-y" style={{ borderColor: "var(--bq-border)" }}>
          {FIXED_QUESTIONS.map((q) => (
            <label
              key={q.key}
              className="flex flex-wrap items-baseline gap-x-2 gap-y-1 py-1.5 sm:flex-nowrap"
              style={{ borderColor: "var(--bq-border)" }}
            >
              <span className="shrink-0 font-medium opacity-85">{q.label}</span>
              <input
                type="text"
                data-bq-memo-field={q.key}
                className="min-w-0 flex-1 bg-transparent text-xs outline-none placeholder:opacity-45"
                style={{ color: "var(--bq-text)" }}
                value={values[q.index]}
                maxLength={500}
                placeholder={q.placeholder}
                onKeyDown={(e) => {
                  if (e.key === "Enter" && !e.nativeEvent.isComposing) {
                    e.preventDefault();
                    focusSibling(e.currentTarget, q.index === 0 ? "stock" : "notes");
                  }
                }}
                onChange={(e) => updateField(q.index, e.target.value)}
              />
            </label>
          ))}

          <div className="pt-2" style={{ borderColor: "var(--bq-border)" }}>
            <textarea
              data-bq-memo-field="notes"
              rows={3}
              maxLength={2000}
              value={values[2]}
              placeholder="其他备注（自由记录买卖计划、盘中异动、复盘想法…）"
              className="block w-full resize-y bg-transparent text-xs leading-relaxed outline-none placeholder:opacity-45"
              style={{ color: "var(--bq-text)" }}
              onChange={(e) => updateField(2, e.target.value)}
            />
          </div>
        </div>
      </div>
    );
  }
  return { data, editor };
}
