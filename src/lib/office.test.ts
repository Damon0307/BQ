import {it,expect} from "vitest";
import {splitTSV,readCells,tableText} from "./office";
import {align} from "./snap";
it("keeps zeros, blanks, pipes, line breaks and negative values",()=>{
 const data=splitTSV('代码\t说明\t金额\r\n001\t\t-4.50\r\n002\t"甲|乙\n丙"\t0\r\n');
 expect(data[1]).toEqual(["001","","-4.50"]);
 const lines=tableText(data).trim().split("\n");
 expect(readCells(lines[3])).toEqual(["002","甲|乙\n丙","0"]);
});
it("snaps edges on nearby displays but leaves distant windows alone",()=>{
 expect(align([-295,4,200,300],[[-500,0,200,300]],1)).toEqual({x:-294,y:0});
 expect(align([0,0,200,300],[[205,800,200,300]],1)).toEqual({x:0,y:0});
});