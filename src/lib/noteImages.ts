export interface TextBlock {
  text: string;
  absent?: boolean;
  image?: { src:string; alt:string; raw:string };
}

// Only turn BQ attachment lines into images. Keep code examples and remote links literal.
export function splitNote(raw: string): TextBlock[] {
  if (!raw.includes("![")) return [{ text:raw }];
  let fenced = false;
  const blocks: TextBlock[] = [];
  const lines = raw.split("\n");
  let first = 0;
  lines.forEach((line,i) => {
    if (line.trimStart().startsWith("```")) fenced = !fenced;
    if (fenced) return;
    const m = line.trim().match(/^!\[([^\]]*)\]\(((?:\.\.\/)?assets\/[^/\\()]+)\)$/i);
    if (!m) return;
    blocks.push({absent:i===first,text:lines.slice(first,i).join("\n"), image:{alt:m[1],src:m[2],raw:line}});
    first = i+1;
  });
  blocks.push({absent:first===lines.length,text:lines.slice(first).join("\n")});
  return blocks;
}

export function joinNote(blocks: TextBlock[]) {
  return blocks.flatMap(b=>[...(b.absent && !b.text ? [] : [b.text]),...(b.image ? [b.image.raw] : [])]).join("\n");
}

export function insertImage(text:string, start:number, end:number, path:string) {
  return text.slice(0,start)+"\n![]("+path+")\n"+text.slice(end);
}
