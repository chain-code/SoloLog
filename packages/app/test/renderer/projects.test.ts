import { createPinia, setActivePinia } from "pinia";
import { expect, it, vi } from "vitest";
import { projectGroups, projectLookup, projectSummary, useProjectsStore } from "../../src/renderer/stores/projects.ts";

const api = vi.hoisted(()=>({list:{query:vi.fn()},onEvent:{subscribe:vi.fn()}}));
const error = vi.hoisted(()=>vi.fn());
vi.mock("../../src/renderer/api/index.ts",()=>({api:{projects:api},messageOf:(e:Error)=>e.message}));
vi.mock("../../src/renderer/stores/ui.ts",()=>({useUiStore:()=>({error})}));

it("PROJ-07 目录和列表共用类型分组，子项目隔离",()=>{
  const a={type:"skill" as const,title:"deploy",subproject:"",version:"v",id:"p",client:"项目",description:"说明"};
  const b={...a,id:"q",subproject:"sdk"};
  expect(projectGroups([a,b])).toEqual({skill:[a],tool:[],workflow:[],agent:[]});
  expect(projectGroups([a,b],true).skill).toEqual([b]);
});

it("PROJ-07 已安装清单和已知资源名只查本机，分析和提炼仍留在原对话",()=>{
  const rows=[{type:"skill",title:"deploy"},{type:"tool",title:"deploy-check"}] as const;
  expect(projectLookup("帮我找到这个项目中已安装的skill",rows)).toEqual({type:"skill",query:""});
  expect(projectLookup("列出 Agents",rows)).toEqual({type:"agent",query:""});
  expect(projectLookup("有哪些工作流",rows)).toEqual({type:"workflow",query:""});
  expect(projectLookup("有哪些工具",rows)).toEqual({type:"tool",query:""});
  expect(projectLookup("找一下 Deploy-check",rows)).toEqual({type:"tool",query:"deploy-check"});
  expect(projectLookup("分析 main.py 并提炼 Skill",rows)).toBeUndefined();
  expect(projectLookup("请找一下 main.py 给我提炼 Skills",rows)).toBeUndefined();
  expect(projectLookup("查看 main.py",rows)).toBeUndefined();
});

it("PROJ-08 阅读中询问当前用途只展示本机说明和配套路径，提炼另走授权",()=>{
  const item={title:"deploy",description:"核对版本",files:[{path:"SKILL.md"},{path:"scripts/check.py"}]};
  expect(projectSummary("这个技能有什么作用",item)).toBe("deploy · 核对版本\n组成文件 · SKILL.md、scripts/check.py");
  expect(projectSummary("当前用途",{...item,files:[]})).toBe("deploy · 核对版本");
  expect(projectSummary("从这个项目提炼一篇文章",item)).toBeUndefined();
  expect(projectSummary("有哪些 Agent",item)).toBeUndefined();
  expect(projectSummary("作用")).toBeUndefined();
});

it("PROJ-01 PROJ-07 清单和对话按项目隔离，解绑只清该项，切仓全部清空",async()=>{
  setActivePinia(createPinia());
  const store=useProjectsStore();
  const a=store.conversation("a");
  a.question="原问题";
  const b=store.conversation("b");
  b.question="另一个项目";
  expect(a.inventory).toEqual([]);
  expect(store.conversation("a")).toBe(a);
  expect(store.conversation("b").inventory).not.toBe(a.inventory);
  api.list.query.mockResolvedValueOnce([{id:"a",name:"项目 A",path:"/a"},{id:"b",name:"项目 B",path:"/b"}]).mockRejectedValueOnce(new Error("不可用"));
  await store.refresh();
  expect(store.items[0]?.name).toBe("项目 A");
  await store.refresh();
  expect(error).toHaveBeenCalledWith("不可用");
  const unsubscribe=vi.fn();
  api.onEvent.subscribe.mockReturnValueOnce({unsubscribe});
  const close=store.connect();
  const notify=api.onEvent.subscribe.mock.calls[0]![1].onData;
  notify({projectId:"a",stage:"thinking"});
  expect(a.stage).toBeUndefined();
  a.stage="reading";
  notify({projectId:"a",stage:"thinking"});
  expect(a.stage).toBe("thinking");
  close();
  expect(unsubscribe).toHaveBeenCalledOnce();
  store.forget("a");
  expect(store.items).toEqual([{id:"b",name:"项目 B",path:"/b"}]);
  expect(store.conversation("a").question).toBe("");
  expect(store.conversation("b").question).toBe("另一个项目");
  store.reset();
  expect(store.conversation("b").question).toBe("");
});
