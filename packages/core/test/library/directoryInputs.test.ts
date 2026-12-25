import { randomUUID } from "node:crypto";
import { expect, it } from "vitest";
import { commandInputs } from "../../src/contract/commands.ts";

it("WS-07 L-11 目录操作限定类型、绑定、版本与确认，不接受根目录和混用操作", () => {
  const binding = randomUUID();
  const mark = { binding, type:"bookmark",folder:"阅读" };
  const section = { binding,path:"文章" };
  const removal = {action:"keep",version:"current",confirmed:true};
  const change = commandInputs["library.changeFolder"];
  expect(commandInputs["section.impact"].parse(section)).toEqual(section);
  expect(commandInputs["library.folderImpact"].parse(mark)).toEqual(mark);
  expect(change.parse({...mark,...removal})).toMatchObject(removal);
  expect(change.parse({...mark,action:"move",parent:""})).toMatchObject({parent:""});
  expect(change.parse({...mark,action:"rename",name:" 新名称 "})).toMatchObject({name:"新名称"});
  for (const invalid of [{folder:""},{type:"article"},{confirmed:false},{version:""},{action:"move"},{name:"额外"}]) {
    expect(change.safeParse({...mark,...removal,...invalid}).success).toBe(false);
  }
  const remove = commandInputs["section.remove"];
  expect(remove.parse({...section,...removal,action:"delete"})).toMatchObject({action:"delete"});
  for (const invalid of [{path:""},{binding:""},{version:""},{confirmed:false},{action:"move"}]) {
    expect(remove.safeParse({...section,...removal,...invalid}).success).toBe(false);
  }
});
