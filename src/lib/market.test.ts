import { expect, test } from "vitest";
import { alertFor, normalize, parseQuotes, polling } from "./market";

test("normalize mainland symbols", () => {
  expect(["600519","000001","300750","920001","SH600519","60051&",""].map(normalize))
    .toEqual(["sh600519","sz000001","sz300750","bj920001","sh600519","",""]);
});

test("only requested, matched and priced records", () => {
  const row = 'v_sz000001="51~示例~000001~11~10~' + "~".repeat(25) + '20261228100500~";';
  expect(parseQuotes(row, ["sz000001"]).sz000001.pct).toBeCloseTo(10);
  expect(parseQuotes(row, ["sh000001"])).toEqual({});
  expect(parseQuotes(row.replace("~11~", "~0~"), ["sz000001"])).toEqual({});
  expect(parseQuotes(row.replace("~000001~", "~600519~"), ["sz000001"])).toEqual({});
});

test("only fresh quotes during polling hours trigger inclusive limits", () => {
  const now = Date.parse("2026-12-28T02:05:00Z");
  const q = { name:"测试", price:11, pct:10, stamp:"20261228100500" };
  const item = { symbol:"sz000001", upper:11, lower:9 };
  expect(alertFor(item,q,now)).toBe("已达上限");
  expect(alertFor(item,{...q,price:9},now)).toBe("已达下限");
  expect(alertFor(item,q,now+91000)).toBe("");
  expect(polling(now + 7200000)).toBe(false);
  expect(polling(now - 86400000)).toBe(false);
});
