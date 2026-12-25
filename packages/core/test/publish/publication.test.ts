import { randomUUID } from "node:crypto";
import { expect, it } from "vitest";
import { commandInputs } from "../../src/contract/commands.ts";

it("PUB-02 发布核对只能选择六库，目标与模板不由界面传入",()=>{
  const review = commandInputs["publish.review"];
  const binding = randomUUID();
  expect(review.safeParse({ binding,selected:["docs"] }).success).toBe(true);
  for (const selected of [[],["docs","docs"],["projects"],["inbox"]]) {
    expect(review.safeParse({binding,selected}).success).toBe(false);
  }
  expect(review.safeParse({binding,selected:["docs"],destination:"."}).success).toBe(false);
  const publication = {binding,ticket:randomUUID(),confirmed:true};
  const start = commandInputs["jobs.start"];
  expect(start.safeParse({kind:"publish",publication}).success).toBe(true);
  expect(start.safeParse({kind:"upload",publication}).success).toBe(false);
  expect(start.safeParse({kind:"publish",publication:{...publication,confirmed:false}}).success).toBe(false);
});
