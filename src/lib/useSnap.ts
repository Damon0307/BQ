import {useEffect,useRef,useState} from "react";
import {invoke} from "@tauri-apps/api/core";
import {PhysicalPosition} from "@tauri-apps/api/dpi";
import {getCurrentWindow} from "@tauri-apps/api/window";
import {align,type Rect} from "./snap";
export function useSnap(enabled:boolean){
 const [guide,show]=useState("");
 const drag=useRef<((alt:boolean)=>void)|null>(null);
 useEffect(()=>{
  if(!enabled)return;
  const win=getCurrentWindow();
  let session=0,active=false,timer=0,expires=0,peers:Promise<Rect[]>=Promise.resolve([]),revision=0;
  const stop=()=>{active=false;session++;clearTimeout(expires);clearTimeout(timer);show("")};
  const key=(e:KeyboardEvent)=>{if(e.altKey)stop()};
  window.addEventListener("keydown",key);
  drag.current=alt=>{
   stop();if(alt)return;
   active=true;expires=window.setTimeout(stop,20000);
   peers=invoke<Rect[]>("snap_neighbors").catch(()=>[]);
  };
  const off=win.onMoved(({payload:p})=>{
   if(!active)return;
   const gen=session,id=++revision;
   clearTimeout(timer);
   void Promise.all([peers,win.outerSize(),win.scaleFactor()]).then(([near,size,scale])=>{
    if(gen!==session||id!==revision)return;
    const target=align([p.x,p.y,size.width,size.height],near,scale);
    const guide=(target.x!==p.x?"x":"")+(target.y!==p.y?"y":"");
    show(guide);
    timer=window.setTimeout(()=>{
     if(gen!==session||id!==revision)return;
     stop();
     if(guide)void win.setPosition(new PhysicalPosition(target.x,target.y)).catch(()=>{});
    },180);
   }).catch(stop);
  });
  return ()=>{stop();drag.current=null;window.removeEventListener("keydown",key);void off.then(fn=>fn()).catch(()=>{})};
 },[enabled]);
 return {guide,drag};
}