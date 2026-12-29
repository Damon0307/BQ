import {createPortal} from "react-dom";
import {invoke} from "@tauri-apps/api/core";
import {isTauriRuntime} from "../lib/api";
import { useEffect, useRef, useState } from "react";
import { api } from "../lib/api";
import { splitNote } from "../lib/noteImages";

export function ResolvedImage({src,alt,small=false}:{src:string;alt:string;small?:boolean}) {
  const [open,setOpen]=useState(false);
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
      url ? <img onClick={small?undefined:e=>{e.stopPropagation();setOpen(true)}} style={small?undefined:{cursor:"zoom-in"}} title={small?alt:"单击放大，滚轮缩放"} tabIndex={small?undefined:0} onKeyDown={e=>{if(!small&&e.key==="Enter")setOpen(true)}} src={url} alt={alt || "便签图片"} onError={()=>setFailed(true)} draggable={false}
        className={small ? "max-h-28 max-w-full rounded-md object-contain" : "max-h-60 max-w-full rounded-md object-contain"} /> :
        <span className="text-xs opacity-55">正在加载图片…</span>}
    {open&&url&&<Viewer url={url} src={src} close={()=>setOpen(false)}/>}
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

function Viewer({url,src,close}:{url:string;src:string;close:()=>void}){
 const [zoom,Z]=useState(1),[status,S]=useState("");
 const ref=useRef<HTMLDialogElement>(null),img=useRef<HTMLImageElement>(null);
 useEffect(()=>{
   const dlg=ref.current!;
   dlg.showModal();
   const wheel=(e:WheelEvent)=>{e.preventDefault();Z(z=>Math.min(8,Math.max(.25,z*(e.deltaY<0?1.2:1/1.2))))};
   dlg.addEventListener("wheel",wheel,{passive:false});
   return ()=>{dlg.removeEventListener("wheel",wheel);dlg.close()};
 },[]);
 async function copy(){
  try{
    const image=img.current!,canvas=document.createElement("canvas");
    if(image.naturalWidth*image.naturalHeight>32000000)throw Error();
    canvas.width=image.naturalWidth;canvas.height=image.naturalHeight;
    canvas.getContext("2d")!.drawImage(image,0,0);
    const png=new Promise<Blob>((resolve,reject)=>canvas.toBlob(b=>b?resolve(b):reject(),"image/png"));
    await navigator.clipboard.write([new ClipboardItem({"image/png":png})]);S("已复制原尺寸图片");
  }catch{S("无法复制，请另存原图")}
 }
 async function save(){
  try{
   if(isTauriRuntime())S("已另存至 "+await invoke<string>("export_original_image",{assetRef:src}));
   else{const a=document.createElement("a");a.href=url;a.download=src.split("/").pop()||"image.png";a.click()}
  }catch{S("另存失败，请检查附件和目录权限")}
 }
 return createPortal(<dialog ref={ref} aria-label="图片查看" onCancel={close} onDoubleClick={e=>e.stopPropagation()}
   onKeyDown={e=>{e.stopPropagation();if(e.key==="Escape"){e.preventDefault();close()}}}
   onWheel={e=>e.stopPropagation()} onClick={e=>e.stopPropagation()}
   style={{margin:0,padding:0,width:"100vw",height:"100vh",maxWidth:"none",maxHeight:"none",background:"#10191ff7",color:"white"}}>
   <div className="flex flex-col h-full">
    <div className="flex flex-wrap gap-3 items-center p-2 text-xs">
     <button onClick={()=>Z(z=>Math.max(.25,z/1.25))}>−</button>
     <button title="适应窗口" onClick={()=>Z(1)}>{Math.round(zoom*100)}%</button>
     <button onClick={()=>Z(z=>Math.min(8,z*1.25))}>＋</button>
     <button onClick={()=>void copy()}>复制原图</button><button onClick={()=>void save()}>另存原图</button>
     <button onClick={close}>关闭</button>
    </div>
    {status&&<p role="status" className="px-3 text-xs break-all select-text">{status}</p>}
    <div className="flex flex-1 min-h-0 overflow-auto">
     <img ref={img} alt="原图" src={url} style={{width:zoom*100+"%",height:zoom*100+"%",objectFit:"contain",maxWidth:"none",flexShrink:0,margin:"auto"}}/>
    </div>
   </div></dialog>,document.body);
}
