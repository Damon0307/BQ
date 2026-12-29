import {getLunarInfo} from "./lunar";
export const seasons=["春","夏","秋","冬"];
export function clock(date:Date){
 const hour=date.getHours(),month=date.getMonth()+1;
 const phase=hour<5||hour>=20?"夜晚":hour<7?"清晨":hour<12?"上午":hour<17?"午后":"傍晚";
 return {phase,branch:"子丑寅卯辰巳午未申酉戌亥"[Math.floor((hour+1)/2)%12]+"时",
 season:seasons[(Math.floor(month%12/3)+3)%4],term:getLunarInfo(date).solarTerm};
}