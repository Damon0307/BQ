import {useEffect,useState} from "react";
import {clock} from "../lib/daylight";
export function useView(settings?:Record<string,string>){
 const [time,set]=useState(()=>clock(new Date()));
 const active=!!settings&&(settings.day==="on"||settings.season==="自动"||settings.terms==="on");
 useEffect(()=>{
  if(!active)return;
  const refresh=()=>{const next=clock(new Date());set(old=>JSON.stringify(old)===JSON.stringify(next)?old:next)};
  refresh();
  const ticker=setInterval(refresh,60000);
  window.addEventListener("focus",refresh);document.addEventListener("visibilitychange",refresh);
  return ()=>{clearInterval(ticker);window.removeEventListener("focus",refresh);document.removeEventListener("visibilitychange",refresh)};
 },[active]);
 return {phase:settings?.day==="on"?time.phase:"",branch:time.branch,
 season:settings?.season==="自动"?time.season:settings?.season||"",
 term:settings?.terms==="on"?time.term:""};
}

const themeNames=["jiangnan","bamboo","changan"];
export function Landscape({skin,phase="",season="",term=""}:{skin:string;phase?:string;season?:string;term?:string}){
 const custom=themeNames.includes(skin);
 if(!custom&&!season&&!phase&&!term)return null;
 const night=skin==="changan"||phase==="夜晚";
 const ink=night?"#94afd9":skin==="bamboo"?"#336146":"#28625d";
 const snow=season==="冬"||["大雪","小雪","冬至","大寒","小寒"].includes(term);
 const red=season==="秋"||["霜降","寒露","秋分","立秋","白露","处暑"].includes(term);
 const lotus=season==="夏"||["立夏","大暑","小暑","夏至","小满","芒种"].includes(term);
 const rain=skin==="jiangnan"||["雨水","谷雨","清明"].includes(term);
 const petal=snow?"#ffffff":red?"#c2652c":lotus?"#258675":"#d07989";
 return <div aria-hidden="true" className="bq-scene bq-extra pointer-events-none absolute overflow-hidden" data-motif={skin}>
  <svg viewBox="0 0 640 220" width="100%" height="100%" preserveAspectRatio="none" fill="none">
   {custom&&<>
    <path d="M0 116Q64 60 122 95T255 104T395 103Q470 55 539 97L640 60V220H0Z" fill={ink} opacity=".23"/>
    <path d="M0 163Q82 110 165 151T323 138Q397 117 478 164T640 118V220H0Z" fill={ink} opacity=".31"/>
   </>}
   {(phase||skin==="changan")&&<circle cx={night?440:176} cy={night?53:68} r="26" fill={night?"#fff3ce":phase==="傍晚"?"#ef8150":"#ffcb75"}/>}
   {night&&Array.from({length:24},(_,i)=><circle key={i} cx={12+i*97%610} cy={10+i*39%85} r={i%3===0?1.5:.9} fill="#ffefd8"/>)}
   {phase==="清晨"&&<path d="M0 120Q150 98 250 121T540 106M43 149Q240 123 421 151" stroke="white" strokeWidth="9" opacity=".7"/>}
   {rain&&Array.from({length:66},(_,i)=><path key={i} d={`M${14+i*83%647} ${20+i*31%135}l-7 15`} stroke={ink} opacity=".37"/>)}
   {skin==="jiangnan"&&<>
    <path d="M0 185H640V220H0Z" fill="#86c6c0"/>
    {[360,448,540].map((x,i)=><g key={x} transform={`translate(${x} ${i%2?106:127})`}>
     <path d="M0 0L45-34L95 0V65H0Z" fill="#fffdf6"/>
     <path d="M-10 2Q12-5 45-38Q74-10 105 2L95 8L45-23L0 9Z" fill="#224046"/>
     <path d="M16 12h18v20H16zM56 15h20v45H56Z" fill={ink}/></g>)}
    <path d="M20 187Q165 64 332 187H279Q173 104 79 187Z" fill="#365863"/>
    <path d="M242 144v-43" stroke={ink} strokeWidth="3"/><path d="M203 110Q243 62 281 110Z" fill="#b6412c"/>
    <path d="M292 201q54 8 107-2l-14 11h-77zM319 201q16-36 41 0z" fill="#193943"/>
    <path d="M6 201h141m3 10h73m200-12h160" stroke="#eefbf6" strokeWidth="3"/>
   </>}
   {skin==="bamboo"&&<g stroke={ink}>
    <path d="M393 220V63H604V220M409 220V78H588V220M413 113H588M413 169H588M450 78V220M516 78V220M559 78V220" strokeWidth="5" opacity=".54"/>
    {[55,116,164].map((x,i)=><g key={x} transform={`translate(${x} 220) rotate(${i*9-13})`}>
     <path d="M0 0V-64M0-68V-142M0-146V-220" strokeWidth="10"/>
     {[-70,-145].map(y=><g key={y} transform={`translate(0 ${y})`}>
      <path d="M0 0Q37-44 97-43M0-3L-45-34" strokeWidth="2"/>
      <path fill={ink} d="M23-22Q51-22 66 11Q41 2 23-22M43-32Q43-64 88-79Q66-45 43-32M63-40Q94-48 134-15Q93-18 63-40M-20-16Q-33-54-72-53Z"/>
     </g>)}</g>)}
    <ellipse cx="367" cy="206" rx="64" ry="11" fill="#343c38"/><path d="M297 199L458 163" strokeWidth="5"/>
   </g>}
   {skin==="changan"&&[105,269,537].map((x,i)=><g key={x} transform={`translate(${x} 220) scale(${i===2?1.2:.76})`}>
    {[0,-54,-108].map((y,j)=><g key={j} transform={`translate(0 ${y}) scale(${1-j*.14} 1)`}>
     <path d="M-60 0V-55H60V0Z" fill="#874432"/>
     <path d="M-94-61Q-63-49-18-85H18Q56-52 94-61Q68-37 0-48Q-68-37-94-61Z" fill="#18273e" stroke="#f7bc64" strokeWidth="3"/>
     {[-40,-12,12,40].map(cx=><rect key={cx} x={cx-6} y="-39" width="12" height="26" fill="#ffcf6e"/>)}
     {[-75,75].map(cx=><g key={cx}><path d={`M${cx}-54v44`} stroke="#ffcf6e" strokeWidth="2"/><ellipse cx={cx} cy="-32" rx="9" ry="13" fill="#ff7248"/></g>)}
    </g>)}
   </g>)}
   {(season||term)&&<>
    {lotus&&!snow&&!red?<g>
     <path d="M91 220Q80 170 105 144M157 220Q186 176 153 148" stroke="#257159" strokeWidth="3"/>
     <ellipse cx="76" cy="202" rx="63" ry="13" fill="#388765"/>
     <path d="M103 163Q67 154 65 126Q86 131 93 144L105 108L116 144Q131 122 143 128Q137 156 103 163Z" fill="#de8091"/>
     <path d="M153 148q-40-2-35 13t35-13q36-21 41 2t-41-2" fill={petal}/>
     <path d="M189 102q-42-30-33-10t33 10q27-28 30-15t-30 15M184 100l23 15" stroke={ink} strokeWidth="2"/>
    </g>:<g><path d="M0 182Q63 149 95 84M54 144L46 82M75 114L155 90" stroke={ink} strokeWidth="5"/>
     {[[47,88],[55,130],[95,84],[125,98],[154,89],[87,106]].map(([x,y],i)=>
      <g key={x} transform={`translate(${x} ${y}) rotate(${i*37})`} fill={petal}>
      {red?<path d="M0 0l-17-5 7-4-5-14 12 6L2-31l6 17 12-2-9 12Z"/>:
       [0,72,144,216,288].map(a=><ellipse key={a} transform={`rotate(${a})`} cy="-6" rx="5" ry="7"/>)}
      </g>)}
    </g>}
    {snow&&<><path d="M0 201Q110 173 258 204T640 190V220H0" fill="#fff"/>{Array.from({length:53},(_,i)=><circle key={i} cx={i*47%639} cy={i*23%200} r={1+i%3} fill="#fff" stroke="#94adc8" strokeWidth=".5"/>)}</>}
    {term&&<text x="235" y="74" fill={ink} fontSize="20" letterSpacing="5">{term}</text>}
   </>}
  </svg>
 </div>
}
