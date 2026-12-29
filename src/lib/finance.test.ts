import {it,expect} from "vitest";
import {readRows,validDay,balance,cents,upper,tax,occurrence,type Row} from "./finance";
it("adds exact cents and rejects malformed amounts",()=>{
 expect(cents("0.1")+cents("0.20")).toBe(30n);
 for(const n of ["-","0.001","1,2","1e6"])expect(()=>cents(n)).toThrow();
 expect(upper(cents("123456.78"))).toBe("壹拾贰万叁仟肆佰伍拾陆元柒角捌分");
 expect(upper(cents("100010001"))).toBe("壹亿零壹万零壹元整");
});
it("balances partial receipts",()=>{
 expect(balance({amount:"100",payments:[{value:"26.98"},{value:"73"}]} as Row)).toBe(2n);
});
it("rounds tax to cents",()=>{
 expect(tax(11300n,"13",true).net).toBe(10000n);
 expect(tax(5n,"10",false).total).toBe(6n);
});
it("preserves month-end anchor",()=>{
 const r={date:"2028-01-31",kind:"cycles",status:"每月",completed:["2028-01-31"]} as Row;
 expect(occurrence(r)).toBe("2028-02-29");
 r.completed.push("2028-02-29");
 expect(occurrence(r)).toBe("2028-03-31");
});
it("rejects duplicate identifiers and invalid calendar dates",()=>{
 const r={id:"one",kind:"ledger",title:"测试",date:"2028-02-29",amount:"10",party:"A",status:"应收",memo:"",code:"",file:"",asset:"",checklist:"",completed:[],payments:[],archived:false};
 expect(readRows(JSON.stringify([r]))).toEqual([r]);
 expect(()=>readRows(JSON.stringify([r,r]))).toThrow();
 expect(()=>readRows(JSON.stringify([{...r,checklist:null}]))).toThrow();
 expect(validDay("2027-02-29")).toBe(false);
});