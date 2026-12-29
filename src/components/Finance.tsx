import {useEffect,useRef,useState} from "react";
import {ClipboardList,Wallet,Calculator,CalendarCheck,Files} from "lucide-react";
import {invoke} from "@tauri-apps/api/core";
import {api,isTauriRuntime} from "../lib/api";
import {readRows,validDay,balance,cents,closed,csv,fmt,localDay,occurrence,tax,upper,type Kind,type Row} from "../lib/finance";
import "./finance.css";
export type Section=Kind|"calc";
export const financeTabs=[
 {id:"tasks",label:"财务事项跟进",icon:ClipboardList},
 {id:"ledger",label:"应收应付",icon:Wallet},
 {id:"calc",label:"财务计算器",icon:Calculator},
 {id:"cycles",label:"周期工作清单",icon:CalendarCheck},
 {id:"docs",label:"单据管理",icon:Files}
] as const;
const options={
 tasks:["待处理","进行中","等待他人","已完成"],ledger:["应收","应付"],
 cycles:["每日","每周","每月","每季","每年"],docs:["待补件","待核验","已核验","已归档"]
};
const labels={tasks:"事项",ledger:"往来",cycles:"周期任务",docs:"单据"};
const blank=(kind:Kind):Row=>({kind,id:crypto.randomUUID(),title:"",party:"",date:localDay(),amount:"",status:options[kind][0],code:"",memo:"",asset:"",file:"",checklist:"",payments:[],completed:[],archived:false});
const key="money-preview-1";
const read=()=>isTauriRuntime()?invoke<string>("finance_load"):Promise.resolve(localStorage.getItem(key)??"[]");
const msg=(e:unknown)=>e instanceof Error?e.message:String(e);
function Calc(){
 const [value,V]=useState(""),[rate,R]=useState(""),[inclusive,I]=useState(true);
 const [base,B]=useState(""),[start,S]=useState(localDay()),[end,E]=useState(localDay());
 const [history,H]=useState<string[]>([]);
 let summary="",detail="",err="",total=0n;
 try{
  const nums=value.trim().split(/[\s；;]+/).filter(Boolean);
  total=nums.reduce((a,b)=>a+cents(b),0n);
  summary=nums.length+" 笔合计 ¥"+fmt(total)+" · "+upper(total);
  if(rate){
   const t=tax(total,rate,inclusive);
   detail=(inclusive?"含税反算":"未税加税")+" "+rate+"%　未税 ¥"+fmt(t.net)+"　税额 ¥"+fmt(t.tax)+"　含税 ¥"+fmt(t.total);
  }
  if(base){
   const b=cents(base);
   if(!b)throw Error("比较基数不能为零");
   detail+="　较上期 "+(Number(total-b)/Number(b)*100).toFixed(2)+"%";
  }
 }catch(e){err=msg(e)}
 return <div className="mf-box">
 <label>金额（可从 Excel 粘贴多行，用空格或换行分隔）<textarea placeholder="例如 1200.50" rows={4} value={value} onChange={e=>V(e.target.value)}/></label>
 <div className="mf-grid"><label>换算方式<select value={inclusive?"含税反算":"未税加税"} onChange={e=>I(e.target.value==="含税反算")}><option>含税反算</option><option>未税加税</option></select></label>
 <label>税率 %（选填）<input value={rate} onChange={e=>R(e.target.value)}/></label>
 <label>上期金额（选填）<input value={base} onChange={e=>B(e.target.value)}/></label></div>
 <div className="mf-result">{err||<><strong>{summary}</strong><p>{detail}</p></>}</div>
 <button disabled={!!err||!value.trim()} onClick={()=>H([value+" → "+summary+" "+detail,...history].slice(0,20))}>保留本次计算</button>
 <button onClick={()=>{V("");B("");R("");H([])}}>清空记录</button>
 <div className="mf-grid"><label>开始日期<input type="date" value={start} onChange={e=>S(e.target.value)}/></label><label>结束日期<input type="date" value={end} onChange={e=>E(e.target.value)}/></label></div>
 {start&&end&&<p>日期间隔　{Math.abs(Date.parse(end)-Date.parse(start))/86400000} 天</p>}
 {history.map((s,i)=><p key={i}>{s}</p>)}</div>
}

export function Finance({section,onCounts}:{section?:Section;onCounts:(counts:Record<string,number>)=>void}){
 const [rows,setRows]=useState<Row[]>([]),[ready,Ready]=useState(false),raw=useRef("[]");
 const [error,ErrorText]=useState(""),[busy,Busy]=useState(false),[info,Info]=useState("");
 const [query,Q]=useState(""),[filter,F]=useState("全部"),[month,M]=useState(""),[today,T]=useState(localDay());
 const [draft,D]=useState<Row|null>(null),[pay,P]=useState(""),[when,W]=useState(localDay()),[note,N]=useState("");
 const [preview,Preview]=useState(""),[file,FilePick]=useState<File|null>(null);
 const lock=useRef(false);
 const fileInput=useRef<HTMLInputElement>(null);
 useEffect(()=>{
  let active=true;
  Promise.resolve().then(read).then(s=>{
   if(!active)return;
   const data=readRows(s);
   raw.current=s;setRows(data);Ready(true);
  }).catch(e=>{if(active)ErrorText("台账读取失败，已暂停写入。"+msg(e))});
  const id=setInterval(()=>T(localDay()),30000);
  return ()=>{active=false;clearInterval(id)};
 },[]);
 useEffect(()=>{Q("");F("全部");M("");Info("")},[section]);
 useEffect(()=>()=>{if(preview.startsWith("blob:"))URL.revokeObjectURL(preview)},[preview]);
 function edit(r:Row|null){D(r);P("");W(localDay());N("");FilePick(null);Preview("");ErrorText("");Info("")}
 async function run(fn:()=>Promise<void>){
  if(lock.current)return;
  lock.current=true;Busy(true);ErrorText("");Info("");
  try{await fn()}catch(e){ErrorText(msg(e))}finally{Busy(false);lock.current=false}
 }
 async function save(r:Row){
  const next=[r,...rows.filter(x=>x.id!==r.id)],text=JSON.stringify(next);
  readRows(text);
  if(isTauriRuntime())await invoke("finance_save",{previous:raw.current,next:text});
  else localStorage.setItem(key,text);
  raw.current=text;setRows(next);if(!draft||draft.kind===r.kind)edit(null);Info("已保存");
 }
 async function submit(d:Row){
  const r={...d,title:d.title.trim(),party:d.party.trim(),code:d.code.trim()};
  if(!r.title||!validDay(r.date)||r.date<"1900-01-01"||r.date>"9999-12-31")throw Error("请填写摘要和有效日期");
  if(r.amount)r.amount=fmt(cents(r.amount)).replaceAll(",","");
  if(r.amount&&cents(r.amount)<0n)throw Error("金额不能为负数");
  if(r.kind==="ledger"){
   if(!r.party||cents(r.amount||"0")<=0n)throw Error("请填写往来单位和正数金额");
   if(note.trim()&&!pay.trim())throw Error("已填写收付说明，请补充本次金额");
   if(pay){
    if(!validDay(when)||cents(pay)<=0n)throw Error("请填写收付日期和正数金额");
    r.payments=[...r.payments,{value:fmt(cents(pay)).replaceAll(",",""),date:when,note}];
   }
   if(balance(r)<0n)throw Error("累计收付超过总金额，请核对");
  }
  if(r.kind==="docs"){
   if(r.code&&rows.some(x=>x.kind==="docs"&&x.id!==r.id&&x.code.toUpperCase()===r.code.toUpperCase()))throw Error("已存在相同单号，请检查历史记录");
   if(file){
    const ext=file.name.split(".").pop()!.toLowerCase();
    if(!["png","jpeg","jpg","webp","pdf","xlsx","xls"].includes(ext)||file.size>12*1024*1024||!file.size)throw Error("支持图片、PDF、Excel，单个附件上限 12 MB");
    const data=await new Promise<string>((ok,no)=>{const reader=new FileReader();reader.onload=()=>ok(String(reader.result));reader.onerror=()=>no(Error("无法读取附件"));reader.readAsDataURL(file)});
    r.asset=await api.savePastedImage(data,ext);r.file=file.name;
    if(rows.some(x=>x.id!==r.id&&x.asset===r.asset))throw Error("这份附件已经登记，请勿重复提交");
   }
  }
  await save(r);
 }
 async function exportRows(list:Row[]){
  const data=csv(list);
  if(isTauriRuntime())Info("导出成功　"+await invoke<string>("finance_export",{csv:data}));
  else{const link=document.createElement("a");link.download="BQ.csv";link.href=URL.createObjectURL(new Blob([data]));link.click();setTimeout(()=>URL.revokeObjectURL(link.href),1000)}
 }
 useEffect(()=>{
  const counts:Record<string,number>={};
  for(const r of rows)if(!r.archived&&r.kind!=="docs"&&!closed(r)&&occurrence(r)<=today)
    counts[r.kind]=(counts[r.kind]??0)+1;
  onCounts(counts);
 },[rows,today,onCounts]);
 const calculator=<div hidden={section!=="calc"} className="mf" key="calculator"><Calc/></div>;
 if(!section)return <>{null}{calculator}</>;
 const kind=section==="calc"?"tasks":section;
 const d=draft?.kind===section?draft:null;
 const patch=(p:Partial<Row>)=>{if(d)D({...d,...p})};
 const overdue=(r:Row)=>!closed(r)&&occurrence(r)<=today;
 const list=rows.filter(r=>r.kind===section&&r.archived===(filter==="已移出")&&
  (["全部","已移出"].includes(filter)||filter==="到期未办"&&overdue(r)||filter==="已结清"&&closed(r)||r.status===filter)&&
  occurrence(r).startsWith(month)&&[r.title,r.party,r.code,r.memo,r.file,r.checklist].join(" ").toLowerCase().includes(query.trim().toLowerCase()))
  .sort((a,b)=>Number(closed(a))-Number(closed(b))||occurrence(a).localeCompare(occurrence(b)));
 const title=financeTabs.find(t=>t.id===section)!.label;
 const count=list.filter(overdue).length;
 const sum=(side:string)=>fmt(list.filter(r=>r.status===side).reduce((n,r)=>n+balance(r),0n));
 const formField=(name:"title"|"party"|"date"|"amount"|"code",label:string,disabled=false)=><label>{label}<input disabled={disabled} type={name==="date"?"date":"text"} value={d?.[name]??""} onChange={e=>patch({[name]:e.target.value})}/></label>;
 const cycle=kind==="cycles",ledger=kind==="ledger",docs=kind==="docs";
 return <><section className="mf">
 <div className="mf-line"><h2>{title}</h2>
 {section!=="calc"&&!d&&ready&&<div><button disabled={busy||!list.length} onClick={()=>run(()=>exportRows(list))}>导出 CSV</button>
 <button className="mf-add" disabled={busy} onClick={()=>{if(!draft||confirm("放弃另一个页面未提交的修改？"))edit(blank(kind))}}>＋ 新增{labels[kind]}</button></div>}</div>
 {!d&&error&&<p role="alert">{error}</p>}{info&&<p className="mf-result">{info}</p>}
 {section==="calc"||!ready?null:d?<fieldset disabled={busy} className="mf-box">
 <div className="mf-grid">
 {formField("title",docs?"单据名称":"摘要")}
 {formField("party",ledger?"往来单位":docs?"开票单位":"经办人")}
 <label>{ledger?"方向":cycle?"重复频率":"状态"}<select disabled={ledger&&!!d.payments.length||cycle&&!!d.completed.length} value={d.status} onChange={e=>patch({status:e.target.value})}>{options[kind].map(s=><option key={s}>{s}</option>)}</select></label>
 {formField("date",cycle?"首次执行日期":docs?"单据日期":ledger?"到期日":"下次跟进日期",cycle&&!!d.completed.length)}
 {!cycle&&formField("amount",ledger?"总金额（元）":"金额（选填）")}
 {docs&&formField("code","单号 / 发票号码")}
 </div>
 {kind==="tasks"&&<label>补件清单（每行一项）<textarea value={d.checklist} onChange={e=>patch({checklist:e.target.value})}/></label>}
 {ledger&&<>
 <h3>登记本次{d.status==="应收"?"收款":"付款"}（可选）</h3>
 <div className="mf-grid"><label>本次金额<input value={pay} onChange={e=>P(e.target.value)}/></label><label>收付日期<input type="date" value={when} onChange={e=>W(e.target.value)}/></label><label>凭据 / 说明<input value={note} onChange={e=>N(e.target.value)}/></label></div>
 {d.payments.map((p,i)=><p key={i}>{p.date}　¥{p.value}　{p.note} <button onClick={()=>{if(confirm("撤回这笔收付？保存后生效"))patch({payments:d.payments.filter((_,j)=>i!==j)})}}>撤回</button></p>)}</>}
 {docs&&<><label>导入图片、PDF 或 Excel（单份 ≤ 12 MB）
 <input ref={fileInput} type="file" accept=".jpeg,.jpg,.png,.webp,.pdf,.xls,.xlsx" onChange={e=>{FilePick(e.target.files?.[0]??null);Preview("")}}/></label>
 {file&&<p>待保存附件 · {file.name} <button onClick={()=>{FilePick(null);const el=fileInput.current;if(el)el.value=""}}>取消选择</button></p>}
 {d.asset&&<button onClick={()=>run(async()=>{
  if(!/^\.\.\/assets\/[\w.-]+$/.test(d.asset))throw Error("附件地址异常");
  const data=await api.readAssetDataUrl(d.asset);
  if(!data)throw Error("附件不存在");
  const blob=await (await fetch(data)).blob();
  const url=URL.createObjectURL(blob);
  if(/\.xlsx?$/i.test(d.file)){
   const a=document.createElement("a");a.download=d.file;a.href=url;a.click();setTimeout(()=>URL.revokeObjectURL(url),3000);
  }else Preview(url);
 })}>{/\.xlsx?$/i.test(d.file)?"另存":"预览"}已存附件 · {d.file}</button>}
 {preview&&(/\.pdf$/i.test(d.file)?<iframe title="单据预览" src={preview} style={{width:"100%",height:400}}/>:<img alt="单据预览" src={preview}/>)}</>}
 {cycle&&d.completed.length>0&&<p>已完成期次　{d.completed.join(" · ")}</p>}
 <label>备注 / 跟进记录<textarea value={d.memo} onChange={e=>patch({memo:e.target.value})}/></label>
 <button className="mf-add" onClick={()=>run(()=>submit(d))}>保存</button><button onClick={()=>edit(null)}>取消</button>
 {error&&<p role="alert">{error}</p>}
 </fieldset>:<>
 <div className="mf-grid"><input placeholder="搜索摘要、单位、单号" value={query} onChange={e=>Q(e.target.value)}/>
 <select aria-label="筛选" value={filter} onChange={e=>F(e.target.value)}>{["全部",...options[kind],...ledger?["已结清"]:[],...docs?[]:["到期未办"],"已移出"].map(s=><option key={s}>{s}</option>)}</select>
 <input type="month" aria-label="月份" value={month} onChange={e=>M(e.target.value)}/></div>
 <div className="mf-result">当前 {list.length} 条　{!docs&&"到期未办 "+count+" 条"}{ledger&&<strong>　待收 ¥{sum("应收")}　待付 ¥{sum("应付")}</strong>}</div>
 {!list.length&&<div className="mf-box">{query||month||filter!=="全部"?"未找到符合条件的记录":({tasks:"登记待办、经办人和缺少的单据，按跟进日期排列。",ledger:"按往来单位登记应收和应付，分次记录实际收付款。",cycles:"添加日、周、月、季或年度任务，勾选完成后自动进入下一期。",docs:"登记单号和开票单位，导入附件后可按月份查找。"}[kind])}</div>}
 {list.map(r=><article className="mf-box" key={r.id}>
 <div className="mf-line"><strong>{r.title}　{r.amount&&"¥"+fmt(cents(r.amount))}</strong><span>{r.status} {ledger&&(closed(r)?"· 已结清":"· 余额 ¥"+fmt(balance(r)))}</span></div>
 <p><span className={!docs&&overdue(r)?"mf-due":""}>{!docs&&overdue(r)?occurrence(r)===today?"今日到期 ":"已逾期 ":""}{occurrence(r)}</span>　{r.party}　{r.code}　{r.file}</p>
 {r.memo&&<p style={{whiteSpace:"pre-wrap"}}>{r.memo}</p>}
 {r.checklist.split("\n").map((s,i)=>s.trim()&&<label className="mf-check" key={i}><input type="checkbox" disabled={busy||r.archived} checked={s.startsWith("✓ ")} onChange={()=>run(()=>save({...r,checklist:r.checklist.split("\n").map((v,j)=>i!==j?v:v.startsWith("✓ ")?v.slice(2):"✓ "+v).join("\n")}))}/>{s.replace(/^✓ /,"")}</label>)}
 {!r.archived&&<><button disabled={busy} onClick={()=>{if(!draft||confirm("放弃其他页面的未提交修改？"))edit(r)}}>{ledger?"收付 / 编辑":docs?"查看 / 编辑":"编辑"}</button>
 {cycle&&<button disabled={busy} onClick={()=>run(()=>save({...r,completed:[...r.completed,occurrence(r)]}))}>完成本期</button>}
 {cycle&&r.completed.length>0&&<button disabled={busy} onClick={()=>run(()=>save({...r,completed:r.completed.slice(0,-1)}))}>撤销上期</button>}
 {kind==="tasks"&&<button disabled={busy} onClick={()=>run(()=>save({...r,status:closed(r)?"进行中":"已完成"}))}>{closed(r)?"重新打开":"完成"}</button>}</>}
 <button disabled={busy} onClick={()=>{if(r.archived||confirm("移出后不再计入汇总，可在已移出中恢复。"))void run(()=>save({...r,archived:!r.archived}))}}>{r.archived?"恢复":"移出"}</button>
 </article>)}</>}
 </section>{calculator}</>
}
