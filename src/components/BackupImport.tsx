import { flushMemos } from "./StockMemo";
import { useRef, useState } from "react";
import { open } from "@tauri-apps/plugin-dialog";
import { invoke } from "@tauri-apps/api/core";
import { isTauriRuntime } from "../lib/api";

interface Plan {
  token: string; saved: string; notes: number; same: number; conflicts: number; assets: number;
  stocks: number; alerts: number; memos: number; reminders: number; backup?: string;
}

export function BackupImport({ refresh }: { refresh: () => Promise<void> }) {
  const ref = useRef<HTMLDialogElement>(null);
  const [path, file] = useState("");
  const [plan, preview] = useState<Plan>();
  const [replace, choose] = useState(false);
  const [busy, wait] = useState(false);
  const [error, fail] = useState("");
  async function pick() {
    wait(true); preview(undefined); fail(""); choose(false); file("");
    try {
      await flushMemos();
      if (!isTauriRuntime()) throw Error("导入备份请使用 Windows 便携版");
      const p = await open({multiple:false, filters:[{name:"BQ 备份",extensions:["zip"]}]});
      if (!p) return;
      file(p);
      ref.current?.showModal();
      preview(await invoke<Plan>("import_backup",{path:p,mode:"preview"}));
    } catch (e) { fail(String(e)); if (!ref.current?.open) ref.current?.showModal(); }
    finally { wait(false); }
  }
  async function apply() {
    if (!plan || busy || plan.backup) return;
    wait(true); fail("");
    try {
      await flushMemos();
      const result = await invoke<Plan>("import_backup",{path,mode:replace?"replace":"merge",token:plan.token});
      preview(result);
      try { await refresh(); } catch { fail("数据已导入，请重新打开管理中心刷新列表"); }
    } catch (e) { fail(String(e)); }
    finally { wait(false); }
  }
  return <>
    <button disabled={busy} onClick={pick} className="mt-2 w-full rounded-lg border py-1.5 text-xs hover:bg-black/10"
      style={{borderColor:"var(--bq-border)"}}>导入备份 (.zip)</button>
    <dialog ref={ref} onCancel={e=>{if(busy)e.preventDefault()}}
      className="m-auto max-h-[90vh] w-[480px] max-w-[92vw] space-y-3 overflow-auto rounded-2xl p-5 text-left text-sm shadow-xl backdrop:bg-black/35"
      style={{background:"var(--bq-surface)",color:"inherit"}}>
      <h2 className="text-base font-bold">{plan?.backup ? "导入完成" : "从另一台电脑导入"}</h2>
      <p className="break-all text-xs opacity-75">{path.split(/[\\/]/).pop()}</p>
      {plan?.backup ? <p className="break-all">导入前的数据已备份至备份目录下的 {plan.backup}</p> : plan && <>
        {plan.saved && <p>备份时间　{new Date(plan.saved).toLocaleString("zh-CN")}</p>}
        <p>便签 {plan.notes} 条（相同 {plan.same}，冲突 {plan.conflicts}），图片 {plan.assets} 张<br/>
          自选 {plan.stocks} 只，备注 {plan.memos} 条，价格提醒 {plan.alerts} 条，定时提醒 {plan.reminders} 条</p>
        <label className="block"><input type="radio" name="mode" checked={!replace} disabled={busy} onChange={()=>choose(false)}/> 合并 · 冲突便签另存副本，其他冲突保留本机记录</label>
        <label className="block"><input type="radio" name="mode" checked={replace} disabled={busy} onChange={()=>choose(true)}/> 覆盖 · 用备份替换相同 ID 的记录和同代码的备注</label>
        <p className="text-xs leading-relaxed opacity-80">两种模式均保留本机独有数据及系统设置。导入前自动备份。请仅导入可信的 BQ 压缩包，导入的提醒可能立即触发。</p>
      </>}
      {busy && <p>{plan ? "正在处理，请勿退出…" : "正在校验备份…"}</p>}
      {error && <p role="alert" className="break-all text-red-500">{error}</p>}
      <div className="flex justify-end gap-4">
        <button disabled={busy} onClick={()=>ref.current?.close()}>{plan?.backup ? "完成" : "关闭"}</button>
        {plan && !plan.backup && <button disabled={busy} className="rounded-lg bg-teal-700 px-4 py-2 text-white" onClick={apply}>
          {replace ? "确认覆盖冲突项" : "确认合并"}</button>}
      </div>
    </dialog>
  </>;
}
