export type Rect=[number,number,number,number];
export function align([x,y,w,h]:Rect,peers:Rect[],scale:number){
 const gap=Math.round(6*scale),limit=10*scale;
 let dx=Infinity,dy=Infinity;
 for(const [a,b,u,v] of peers){
  const overlapX=Math.min(x+w,a+u)-Math.max(x,a);
  const overlapY=Math.min(y+h,b+v)-Math.max(y,b);
  if(overlapX < -gap-limit||overlapY < -gap-limit)continue;
  const xs=[a-x,a+u-w-x],ys=[b-y,b+v-h-y];
  if(overlapY>=0)xs.push(a-w-gap-x,a+u+gap-x);
  if(overlapX>=0)ys.push(b-h-gap-y,b+v+gap-y);
  for(const n of xs)if(Math.abs(n)<Math.abs(dx)&&Math.abs(n)<=limit)dx=n;
  for(const n of ys)if(Math.abs(n)<Math.abs(dy)&&Math.abs(n)<=limit)dy=n;
 }
 return {x:Number.isFinite(dx)?x+dx:x,y:Number.isFinite(dy)?y+dy:y};
}