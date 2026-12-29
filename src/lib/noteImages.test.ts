import { expect,test } from "vitest";
import { splitNote, joinNote, insertImage } from "./noteImages";

test("paste produces editable text on both sides of the image",()=>{
  const md=insertImage("甲乙丙",1,2,"../assets/123.png");
  const parts=splitNote(md);
  expect(parts.map(p=>p.text)).toEqual(["甲","丙"]);
  expect(parts[0].image?.src).toBe("../assets/123.png");
  expect(joinNote(parts)).toBe(md);
  parts[1].text+="丁";
  expect(joinNote(parts)).toBe(md+"丁");
});
test("consecutive images, code and remote references",()=>{
  const md="A\n![](../assets/a.png)\n\n![附件](../assets/b.jpg)\nB";
  expect(splitNote(md)).toHaveLength(3);
  expect(joinNote(splitNote(md))).toBe(md);
  expect(splitNote("```\n"+md+"\n```")).toHaveLength(1);
  expect(splitNote("![](https://example.com/p.png)")).toHaveLength(1);
});
