export type Kind = "tasks"|"ledger"|"cycles"|"docs";
export type Row = {
 id:string; kind:Kind; title:string; party:string; date:string; amount:string; status:string;
 memo:string; code:string; asset:string; file:string; checklist:string;
 payments:{date:string;value:string;note:string}[]; completed:string[]; archived:boolean;
}
export const localDay=(d=new Date())=>[d.getFullYear(),String(d.getMonth()+1).padStart(2,"0"),String(d.getDate()).padStart(2,"0")].join("-");
export function cents(s:string){
 const v=s.trim().replace(/^([¥￥])\s*/,"");
 if(!/^-?(?:\d{1,12}|\d{1,3}(?:,\d{3}){1,3})(?:\.\d{1,2})?$/.test(v)) throw Error("请输入有效金额，最多 12 位整数、2 位小数");
 const [a,b=""]=v.replaceAll(",","").replace("-","").split(".");
 return BigInt(a+b.padEnd(2,"0"))*(v.startsWith("-")?-1n:1n);
}
export const abs=(v:bigint)=>v<0n?-v:v;
export const fmt=(v:bigint)=>(v<0n?"-":"")+(abs(v)/100n).toLocaleString("en-US")+"."+String(abs(v)%100n).padStart(2,"0");
export const balance=(r:Row)=>cents(r.amount||"0")-r.payments.reduce((a,b)=>a+cents(b.value),0n);
export function upper(n:bigint){
 if(abs(n)>=100000000000000n) return "超出大写转换范围";
 if(!n)return "零元整";
 const digits="零壹贰叁肆伍陆柒捌玖", whole=String(abs(n)/100n);
 let out="",zero=false,group=false;
 for(let i=0;i<whole.length;i++){
  const pos=whole.length-i-1,d=Number(whole[i]);
  if(d){
   if(zero&&out)out+="零";
   out+=digits[d]+["","拾","佰","仟"][pos%4];group=true;zero=false;
  }else zero=true;
  if(pos%4===0){if(group)out+=["","万","亿"][pos/4];group=false}
 }
 const j=Number(abs(n)/10n%10n),f=Number(abs(n)%10n);
 return (n<0n?"负":"")+(out||"零")+"元"+(j?digits[j]+"角":f&&out?"零":"")+(f?digits[f]+"分":j?"":"整");
}
export function tax(v:bigint,rate:string,inclusive:boolean){
 const r=cents(rate);
 if(r<0n||r>10000n)throw Error("税率需在 0 至 100 之间");
 const den=inclusive?10000n+r:10000n;
 const t=(abs(v)*r+den/2n)/den*(v<0n?-1n:1n);
 return {net:inclusive?v-t:v,tax:t,total:inclusive?v:v+t};
}
export function occurrence(row:Row){
 if(row.kind!=="cycles")return row.date;
 const [y,m,d]=row.date.split("-").map(Number);
 const done=new Set(row.completed);
 for(let i=0;i<=done.size;i++){
  const months=({"每月":1,"每季":3,"每年":12} as Record<string,number>)[row.status];
  const at=months?new Date(y,m-1+months*i,Math.min(d,new Date(y,m+months*i,0).getDate())):
   new Date(y,m-1,d+i*(row.status==="每周"?7:1));
  if(!done.has(localDay(at))) return localDay(at);
 }
 return row.date;
}
export const closed=(r:Row)=>r.kind==="ledger"?balance(r)===0n:["已完成","已归档"].includes(r.status);
export function csv(rows:Row[]){
 const quote=(s:string)=>'"'+(/^\s*[=+\-@]/.test(s)?"'":"")+s.replaceAll('"','""')+'"';
 return "\ufeff"+[["摘要","往来单位或经办人","状态或方向","日期","金额","余额","单号","附件","补件清单","备注","分次收付","完成记录"],...rows.map(r=>
 [r.title,r.party,r.status,occurrence(r),r.amount,r.kind==="ledger"?fmt(balance(r)):"",r.code,r.file,r.checklist,r.memo,r.payments.map(p=>[p.date,p.value,p.note].join(" ")).join("\n"),r.completed.join(" ")])].map(row=>row.map(quote).join(",")).join("\r\n");
}
