import { useEffect, useRef, useState } from "react";
import { api } from "../lib/api";
import { splitNote } from "../lib/noteImages";

export function ResolvedImage({src,alt,small=false}:{src:string;alt:string;small?:boolean}) {
  const [url,setUrl] = useState("");
  const [failed,setFailed] = useState(false);
  const box = useRef<HTMLDivElement>(null);
  useEffect(()=>{
    let active=true;
    setUrl("");
    setFailed(false);
    const load=()=>void api.readAssetDataUrl(src).then(data=>{
      if (!active) return;
      if (data) setUrl(data); else setFailed(true);
    }).catch(()=>{if(active)setFailed(true);});
    const observer = new IntersectionObserver(entries=>{
      if (entries.some(e=>e.isIntersecting)) { observer.disconnect();load(); }
    },{rootMargin:"150px"});
    if (box.current) observer.observe(box.current);
    return ()=>{active=false;observer.disconnect();};
  },[src]);
  return <div ref={box} className="my-1 min-h-6 min-w-0">
    {failed ? <span className="text-xs opacity-70">图片附件暂时无法读取</span> :
      url ? <img src={url} alt={alt || "便签图片"} onError={()=>setFailed(true)} draggable={false}
        className={small ? "max-h-28 max-w-full rounded-md object-contain" : "max-h-60 max-w-full rounded-md object-contain"} /> :
        <span className="text-xs opacity-55">正在加载图片…</span>}
  </div>;
}

export function NoteSummary({text,format}:{text:string;format?:(s:string)=>string}) {
  const parts=splitNote(text);
  const body=parts.map(p=>p.text).join("\n").trim();
  const first=parts[0].image;
  return <>
    {body && <p className={(first ? "line-clamp-2" : "line-clamp-4")+" whitespace-pre-wrap break-words text-sm leading-[1.68] opacity-85"}>
      {format ? format(body) : body.replace(/\*\*([^*]+)\*\*/g,"$1").replace(/\x60([^\x60]+)\x60/g,"$1")}
    </p>}
    {first && <ResolvedImage key={first.src} small src={first.src} alt={first.alt}/>}
    {parts.length>2 && <span className="text-xs opacity-60">共 {parts.length-1} 张图片</span>}
    {!first && !body && <span className="text-sm opacity-60">（空白便签）</span>}
  </>;
}
