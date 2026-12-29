import { useEffect, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { isTauriRuntime } from "../lib/api";

const labels = ["买入逻辑", "观察重点", "自定义备注"];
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
  return values?.map((value, i) => value.trim() ? labels[i] + "：" + value.trim() + "\n\n" : "").join("") || "";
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
    const values = data[symbol] || ["", "", ""];
    return <>
      <div className="grid gap-3 lg:grid-cols-3">
        {labels.map((label, i) => (
          <label key={label} className="min-w-0 text-xs">
            {label}
            <input className="mt-1 block w-full rounded-lg border bg-transparent px-2 py-2 text-sm"
              style={{borderColor:"var(--bq-border)"}} value={values[i]} maxLength={160}
              placeholder={["为什么关注它？", "接下来观察什么？", "写一句提醒…"][i]}
              onKeyDown={e => { if (e.key === "Enter" && !e.nativeEvent.isComposing) e.currentTarget.blur(); }}
              onChange={e => save(symbol, values.map((v, j) => j === i ? e.target.value : v))}/>
          </label>
        ))}
      </div>
      <div role="status" className="mt-1 text-right text-xs opacity-75">{status || "自动保存"}
        {dirty.size > 0 && status !== "保存中…" && <button className="ml-2 underline"
          onClick={() => dirty.forEach((v,k) => save(k,v))}>重试</button>}
      </div>
    </>;
  }
  return { data, editor };
}
