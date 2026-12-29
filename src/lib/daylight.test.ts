import {expect,it} from "vitest";
import {clock} from "./daylight";
it("maps four seasons and all twelve local hours",()=>{
 expect([0,3,6,9].map(m=>clock(new Date(2026,m,1)).season)).toEqual(["冬","春","夏","秋"]);
 const hours=Array.from({length:24},(_,h)=>clock(new Date(2026,1,1,h)));
 expect(new Set(hours.map(t=>t.branch)).size).toBe(12);
 expect(new Set(hours.map(t=>t.phase)).size).toBe(5);
 expect(hours[23].branch).toBe("子时");
});