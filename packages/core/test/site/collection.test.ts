import { expect, it } from "vitest";
import { siteInputs, type SiteBatch } from "../../src/site/collection.ts";
import type { ResourceCandidate } from "../../src/site/resources.ts";

const base = {
  state: "archived" as const, private: false, inherited: false, id: "PRIVATE_ID", folders: ["案例"],
  files: [{ approved: true, displayName: "示例说明", purpose: "示例用途", path: "PRIVATE_PATH" },
    { approved: false, displayName: "PRIVATE_FILE", purpose: "PRIVATE_PURPOSE" }],
};
it("PROJ-03、AI-02、MCP-03 定为公开的待办、会话、出处和回执不产生站点内容", () => {
  const local = { project:"PRIVATE_PROJECT", evidence:"PRIVATE_EVIDENCE", conversation:"PRIVATE_CHAT",
    requestId:"PRIVATE_REQUEST", receipt:"PRIVATE_RECEIPT", source:"PRIVATE_ORIGIN" };
  const pending = { ...local, id:"pending", title:"PRIVATE_TODO", route:"docs/private_pending",
    state:"draft" as const, body:"PRIVATE_BODY", private:false, inherited:false };
  const target = { type:"article", id:pending.id } as const;
  const inputs = siteInputs({
    ...batch,
    articles: [...batch.articles, pending, { ...local, title:"说明", state:"archived", route:"docs/clean", body:"已核准" }],
    aliases:[{ target, route:"docs/private_alias", approved:true }],
    links:[{ from:tool, to:target, kind:"body", approved:true }, { from:agent, to:tool, kind:"source", approved:true }],
  });
  expect(JSON.stringify(inputs)).not.toMatch(/private_|relations/i);
  expect(inputs["docs/clean.md"]).toContain("已核准");
});
const tool = {
  ...base, type: "tool", route: "tools/demo/data", title: "转换",
  fields: { kind: "url", purpose: "转换表格", url: "https://example.invalid", platform: "", version: "PRIVATE_VER", usage: "导入", output: "" },
  approved: ["purpose", "url", "usage"],
} satisfies ResourceCandidate;
const agent = {
  ...base, type: "agent", route: "agents/demo/data", title: "转换",
  fields: { role: "转换记录", example: "样例", capabilities: ["分析表格"], instructions: "PRIVATE_INSTRUCTION", permissions: ["PRIVATE_READ"] },
  approved: ["role", "dependencies", "example"],
} as const;
const skill = {
  ...base, route: "skills/demo/data", title: "核对", skill: { scenario: "核对数据", steps: ["检查"], example: "", result: "", inputs: "" },
  approved: ["scenario", "steps"] as const,
};
const flow = {
  ...base, type: "workflow", title: "处理", route: "workflows/demo/check", approved: ["goal", "input", "steps"],
  fields: { goal: "交付", input: "待转换", steps: [
    { executor: { type: "agent", id: "PRIVATE_ID" }, action: "转换数据", output: "列表" },
    { executor: null, action: "复核", output: "已核对" },
  ] },
} satisfies ResourceCandidate;
const snapshot = {
  name: "demo/sample", url: "https://github.com/demo/sample", description: "工具", language: "Go",
  license: "MIT", stars: 0, forks: 0, pushedAt: "2025-02-03", fetchedAt: "2025-03-04",
  note: "PRIVATE_NOTE", repoId: 123, savedAt: "PRIVATE_SAVED",
};
const bookmark = {
  ...base, type: "bookmark", route: "bookmarks/demo/sample", fields: snapshot,
  approved: ["description", "url", "language", "license", "stars", "forks", "pushedAt", "fetchedAt"],
} satisfies ResourceCandidate;
const batch: SiteBatch = {
  articles: [{ route: "docs", title: "知识库", body: "", section: true },
    { route: "docs/article", title: "文档", body: "正文", id: "a" }],
  skills: [skill], resources: [tool, agent, flow, bookmark],
  links: [
    { from: agent, to: tool, kind: "manual", approved: true },
    { from: agent, to: tool, kind: "dependency", approved: true },
    { from: agent, to: tool, kind: "dependency", approved: true },
    { from: flow, to: agent, kind: "dependency", approved: false },
    { from: flow, to: bookmark, kind: "source", approved: true },
    { from: { type: "article", id: "a" }, to: { type: "skill", id: skill.id }, kind: "body", approved: true },
  ],
  aliases: [{ target: tool, route: "tools/previous", approved: true }],
};
function page(input: SiteBatch, route: string) {
  return JSON.parse(siteInputs(input)[route + ".md"].split("\n")[0]);
}

it("RES-07 WEB-01 普通链接只取标题、网址和中文简介，仓库和工具复用卡片，最近添加不暴露时间", () => {
  const card={ ...bookmark, added:1700000000000, fields:{ ...snapshot, title:"图表" } };
  const book={ ...bookmark,id:"book",route:"bookmarks/demo/book",added:1800000000000,
    fields:{ ...snapshot,kind:"link" as const,name:"reading.example.org",title:"读物",url:"https://reading.example.org/abc.pdf" } };
  const hidden={ ...book,id:"hidden",route:"bookmarks/demo/hidden",private:true,added:1750000000000 };
  const otherTool={...tool,id:"other",added:1600000000000,route:"tools/demo/other"};
  const definition={displayName:"tool.yaml",purpose:"PRIVATE_CONFIG",approved:true};
  const source={...tool,files:[definition,...tool.files]};
  const sample={ ...batch,resources:[book,card,hidden,source,otherTool] };
  const output=page(sample,book.route);
  expect(output).toMatchObject({title:"读物",card:{source:"reading.example.org"},recent:2});
  expect(output.fields).toEqual({description:"工具",url:book.fields.url});
  expect(page(sample,card.route)).toMatchObject({title:"图表",card:{source:"demo/sample",stars:"0"},recent:1,fields:{stars:0}});
  expect(page(sample,tool.route)).toMatchObject({title:tool.title,card:{source:"example.invalid"},recent:0});
  expect(page(sample,tool.route).files).toEqual([{displayName:"示例说明",purpose:"示例用途"}]);
  expect(JSON.stringify(siteInputs(sample))).not.toMatch(/1700000000000|1800000000000|hidden|PRIVATE/);
  const render=(fields: typeof book.fields, approved=book.approved)=>page({...sample,resources:[{...book,fields,approved}]},book.route);
  expect(()=>render({...book.fields,url:"file:///private"})).toThrow("公开网址");
  expect(()=>render(book.fields,["description"])).toThrow("url");
  expect(()=>render(book.fields,["url"])).toThrow("description");
  expect(()=>render({...book.fields,title:"  "})).toThrow("公开名称");
  expect(()=>render({...book.fields,title:""})).toThrow("公开名称");
});

it("RES-01 WEB-01 网址和来源分别准入，文件工具及未核准来源不导出该字段", () => {
  const sourceUrl = "https://github.com/plait-board/drawnix";
  const fields = { ...tool.fields, url: "https://drawnix.com/", sourceUrl };
  const approved = [...tool.approved, "sourceUrl"];
  const view = (value: typeof fields, keys = approved, kind: "url" | "file" = "url") => {
    const entry = { ...tool, approved: keys, fields: { ...value, kind } };
    return page({ ...batch, resources: [entry] }, tool.route).fields;
  };
  expect(view(fields)).toMatchObject({ url: fields.url, sourceUrl });
  expect(view(fields, tool.approved)).not.toHaveProperty("sourceUrl");
  expect(view(fields, approved, "file")).not.toHaveProperty("sourceUrl");
  expect(view({ ...fields, sourceUrl: "" })).not.toHaveProperty("sourceUrl");
  for (const link of ["https://user:pass@example.org/repo", "file:///private", "invalid"]) {
    expect(() => view({ ...fields, sourceUrl: link })).toThrow("无凭据的公开网址");
  }
});

it("RES-01、04、05、07、08 严格投影各自允许的公开字段与文件", () => {
  expect(JSON.stringify(siteInputs(batch))).not.toMatch(/PRIVATE|repoId|permissions|executor/);
  expect(page(batch, tool.route)).toMatchObject({ fields: { purpose: "转换表格", url: tool.fields.url, usage: "导入" } });
  expect(page(batch, agent.route).fields).toEqual({ role: "转换记录", dependencies: ["分析表格"], example: "样例" });
  expect(page(batch, flow.route).fields.steps).toEqual([
    { action: "转换数据", input: "待转换", output: "列表", manual: false },
    { action: "复核", input: "列表", output: "已核对", manual: true },
  ]);
  expect(page(batch, bookmark.route)).toMatchObject({ title: snapshot.name, order: 0, fields: { stars: 0, language: "Go" } });
  expect(page(batch, skill.route).files).toEqual([{ displayName: "示例说明", purpose: "示例用途" }]);
});

it("LINK-01 同名、同 id 的不同类型按稳定身份解析，只展示一次获准的直接关系", () => {
  expect(page(batch, agent.route).relations).toEqual([tool.route]);
  expect(page(batch, flow.route).relations).toBeUndefined();
  const paired = { from: flow, to: agent, kind: "dependency" as const, approved: true };
  const approved = { ...batch, links: [...batch.links, paired] };
  expect(page(approved, flow.route).fields.steps[0].performer).toEqual(agent.title);
  const moved = { ...flow, fields: { ...flow.fields, steps: [...flow.fields.steps].reverse() } };
  const reordered = page({ ...approved, resources: [moved, agent] }, flow.route).fields.steps;
  expect(reordered[0]).toMatchObject({ input: "待转换", output: "已核对", manual: true });
  expect(reordered[1]).toMatchObject({ input: "已核对", action: "转换数据", performer: agent.title });
  expect(page({ ...approved, resources: [flow] }, flow.route).fields.steps[0]).not.toHaveProperty("performer");
  for (const executor of [tool, { ...skill, type: "skill" as const }]) {
    const runner = { ...flow, fields: { ...flow.fields, steps: [{ ...flow.fields.steps[0], executor }] } };
    const input = { ...batch, resources: [runner, tool], links: [{ ...paired, to: executor }] };
    expect(page(input, flow.route).fields.steps[0].performer).toBe(executor.title);
  }
  expect(page(batch, "docs/article").relations).toEqual([skill.route]);
  expect(page(batch, tool.route).aliases).toEqual(["/tools/previous/"]);
  const old = { target: tool, route: "tools/first", approved: true };
  const links = [...batch.links, { from: agent, to: agent, kind: "dependency" as const, approved: true },
    { from: { type: "tool" as const, id: "gone" }, to: agent, kind: "body" as const, approved: true }];
  expect(page({ ...batch, links }, agent.route).relations).toEqual([tool.route]);
  expect(page({ ...batch, aliases: [...batch.aliases, old] }, tool.route).aliases).toEqual(["/tools/previous/", "/tools/first/"]);
  expect(() => siteInputs({ ...batch, aliases: [old, old] })).toThrow(/重复/);
  const unapproved = { ...batch, links: [batch.links[0]], aliases: [{ target: tool, route: "tools/unapproved", approved: false }] };
  expect(page(unapproved, agent.route).relations).toBeUndefined();
  expect(page(unapproved, tool.route).aliases).toBeUndefined();
  expect(() => siteInputs({ ...batch, aliases: [{ target: tool, route: "tools/demo", approved: true }] })).toThrow(/重复/);
  expect(() => siteInputs({ ...batch, aliases: [{ target: tool, route: "tools/DEMO/DATA", approved: true }] })).toThrow(/重复/);
  expect(() => siteInputs({ ...batch, aliases: [{ target: tool, route: "skills/old", approved: true }] })).toThrow(/地址/);
  expect(() => siteInputs({ ...batch, resources: [tool, { ...tool, route: "tools/demo/renamed" }] })).toThrow(/身份/);
});

it("RES-09、PUB-01 待办、删除、私有父级和撤权后，目录、别名、快照顺序、关系全部重算", () => {
  const hidden = { ...bookmark, private: true, id: "b", route: "bookmarks/demo/b" };
  for (const resources of [[], [{ ...tool, state: "draft" as const }], [{ ...tool, private: true }], [{ ...tool, inherited: true }]]) {
    const after = { ...batch, resources: [hidden, ...resources, agent, bookmark], skills: [{ ...skill, private: true }] };
    expect(JSON.stringify(siteInputs(after))).not.toMatch(/tools\/|skills\/|relations|aliases/);
    expect(page(after, bookmark.route).order).toBe(0);
  }
});

it("RES-01、04、05、07 缺少公开说明、夹带凭据、无效引用或错误的原仓库不得生成页面", () => {
  const invalid: ResourceCandidate[] = [
    { ...tool, title: " " }, { ...agent, approved: [] }, { ...tool, approved: ["purpose"] },
    { ...agent, fields: { ...agent.fields, role: "" } }, { ...tool, approved: ["url"] },
    { ...flow, fields: { ...flow.fields, goal: "" } },
    { ...flow, fields: { ...flow.fields, steps: [{ executor: null, action: "检查", output: "" }] } },
    { ...bookmark, fields: { ...snapshot, name: "INVALID" } },
    { ...flow, fields: { ...flow.fields, steps: [] } }, { ...flow, approved: ["goal", "steps"] },
    { ...flow, fields: { ...flow.fields, steps: [{ executor: null, action: "", output: "无" }] } },
    { ...bookmark, fields: { ...snapshot, url: snapshot.url + "/unexpected" } },
    { ...bookmark, approved: [] },
    ...["file:///tmp/file", "javascript:alert(1)", "https://user@example.org", "https://:pass@example.org", "relative"].map(url =>
      ({ ...tool, fields: { ...tool.fields, url } })),
  ];
  for (const value of invalid) expect(() => siteInputs({ ...batch, resources: [value] })).toThrow();
  const steps = [flow.fields.steps[0], { executor: null, action: "确认", output: " " }];
  expect(() => siteInputs({ ...batch, resources: [{ ...flow, fields: { ...flow.fields, steps } }] })).toThrow(/第 2 步/);
  const file = { ...tool, fields: { ...tool.fields, kind: "file" as const, url: "file:///PRIVATE_LOCAL" } };
  expect(page({ ...batch, resources: [file] }, file.route).fields).not.toHaveProperty("url");
  expect(page({ ...batch, resources: [{ ...agent, approved: ["role"] }] }, agent.route).fields).toEqual({ role: "转换记录" });
});
