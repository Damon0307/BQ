// Keep pasted cell values as text. Do not execute spreadsheet formulas or inject clipboard HTML.
const encode=(s:string)=>s.replaceAll("&","&amp;").replaceAll("<","&lt;").replaceAll("|","&#124;").replace(/\r?\n/g,"<br>").replaceAll("<br/>","&lt;br/&gt;");
export function readCells(s:string){
 return s.trim().slice(1,-1).split("|").map(v=>v.slice(1,-1).replaceAll("<br>","\n").replaceAll("&#124;","|").replaceAll("&lt;","<").replaceAll("&amp;","&"));
}
export function tableText(rows:string[][]){
 const width=rows.reduce((m,r)=>Math.max(m,r.length),0);
 if(!width||width*rows.length>20000)return "";
 const line=(r:string[])=>"| "+Array.from({length:width},(_,i)=>encode(r[i]??"")).join(" | ")+" |";
 return "\n"+[line(rows[0]),line(Array(width).fill("---")),...rows.slice(1).map(line)].join("\n")+"\n";
}
export function splitTSV(text:string){
 const rows:string[][]=[];let row:string[]=[],field="",quoted=false;
 text=text.replace(/\r\n?/g,"\n").replace(/\n$/,"");
 for(let i=0;i<text.length;i++){
  const c=text[i];
  if(c==='"'&&quoted&&text[i+1]==='"'){field+='"';i++}
  else if(c==='"'&&(quoted||!field))quoted=!quoted;
  else if(!quoted&&(c==="\t"||c==="\n")){
   row.push(field);field="";
   if(c==="\n"){rows.push(row);row=[]}
  }else field+=c;
 }
 row.push(field);rows.push(row);
 return rows;
}
export function officePaste(html:string,plain:string){
 if(plain.includes("\t")&&(!html||/<table\b/i.test(html)))return tableText(splitTSV(plain))||plain;
 if(!html||html.length>2000000)return "";
 const fragment=document.createElement("template");
 fragment.innerHTML=html;
 const table=fragment.content.querySelector("table");
 if(table)return tableText(Array.from(table.rows,row=>Array.from(row.cells,c=>c.textContent??"")))||plain;
 function walk(node:Node):string{
  if(node.nodeType===3)return (node.textContent??"").replace(/\s+/g," ");
  if(!(node instanceof Element))return "";
  const tag=node.localName;
  if(["style","script","template","head","iframe","noscript","svg","object"].includes(tag)||node.hasAttribute("hidden"))return "";
  if(tag==="br")return "\n";
  const body=Array.from(node.childNodes,walk).join("");
  if(tag==="a"){
   const href=node.getAttribute("href")??"";
   if(/^https?:\/\/[^\s]+$/i.test(href))return "["+(body.trim()||href).replaceAll("]","") +"]("+href.replaceAll(")","%29")+")";
  }
  if(tag==="li")return (node.parentElement?.tagName==="OL"?String(Array.from(node.parentElement.children).indexOf(node)+1)+". ":"- ")+body.trim()+"\n";
  return /^(p|h[1-6]|div|ul|ol|blockquote|section|article)$/.test(tag)?body.trim()+"\n":body;
 }
 return Array.from(fragment.content.childNodes,walk).join("").trim().replace(/\n{3,}/g,"\n\n");
}
