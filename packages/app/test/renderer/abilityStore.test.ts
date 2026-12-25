import { createPinia, setActivePinia } from "pinia";
import { afterEach, expect, it, vi } from "vitest";
import { createApp, nextTick, reactive } from "vue";
import { createMemoryHistory, createRouter } from "vue-router";
import { canArrange, canDrop, movable, newLabel, packageNode, purpose, useAbilityStore } from "../../src/renderer/stores/ability.ts";

const ipc=vi.hoisted(()=>({read:vi.fn(),write:vi.fn()}));
vi.mock("../../src/renderer/api/index.ts",()=>({
  api:{library:{file:{query:ipc.read},update:{mutate:ipc.write}}},messageOf:String,
}));
vi.mock("../../src/renderer/stores/ui.ts",()=>({useUiStore:()=>({closeOverlay:vi.fn()})}));
vi.mock("../../src/renderer/stores/resources.ts",()=>({useResourcesStore:()=>catalog}));
const flow={type:"workflow" as const,id:"a",title:"发布",folder:"任务",version:"1",path:"发布",
  description:"",private:true,inherited:false,missing:[],fileNames:["workflow.yaml","workflow.json","附加/资料.md"],
  executionFiles:["workflow.json"]};
const old={...flow,id:"b",title:"旧流程",executionFiles:undefined};
const catalog=reactive({items:[flow,old],binding:"库",folders:[{type:"workflow",folder:"任务"}],
  current:()=>({binding:"库"}),lookup:()=>flow,refresh:vi.fn()});

async function setup(){
  catalog.binding="库";
  const router=createRouter({history:createMemoryHistory(),routes:[{path:"/",name:"abilities",component:{}}]});
  await router.push("/");
  const pinia=createPinia();
  setActivePinia(pinia);
  const app=createApp({}).use(router).use(pinia);
  ipc.read.mockResolvedValue({text:"{}"});
  ipc.write.mockResolvedValue({...flow,version:"2"});
  const store=app.runWithContext(()=>useAbilityStore());
  await nextTick();
  return store;
}
afterEach(()=>{vi.clearAllMocks();});

it("CAP-01 拖动限于同类型目录或同一能力内部，入口不能单独移动",async()=>{
  const store=await setup();
  const [skill,,workflow]=store.roots;
  const folder=workflow.children![0];
  const item=packageNode({...flow,directories:["附加"],description:"原说明",abilityInfo:{title:"上线",description:""}});
  const [subdir,entry]=item.children!;
  const file=subdir.children![0];
  expect(item.title).toBe("上线");
  expect(purpose(item.item!)).toBe("");
  expect(movable(workflow)).toBe(false);
  expect(movable(entry)).toBe(false);
  expect(canDrop(item,workflow)).toBe(true);
  expect(canDrop(item,folder)).toBe(false);
  expect(canDrop(item,skill)).toBe(false);
  expect(canDrop(item,subdir)).toBe(false);
  expect(canDrop(file,item)).toBe(true);
  expect(canDrop(file,subdir)).toBe(false);
  expect(canDrop(file,packageNode(old))).toBe(false);
  expect(canDrop(file,folder)).toBe(false);
  expect(canDrop(subdir,subdir)).toBe(false);
  expect(canDrop(entry,subdir)).toBe(false);
  const peer=packageNode(old);
  expect(canArrange(item,peer)).toBe(true);
  expect(canArrange(item,item)).toBe(false);
  expect(canArrange(item,subdir)).toBe(false);
  expect(canArrange(file,entry)).toBe(false);
  const restore=store.arrange(item,peer);
  expect(store.visible.map(row=>row.id)).toEqual(["b","a"]);
  expect(store.roots[2].children![0].children!.map(row=>row.item?.id)).toEqual(["b","a"]);
  restore();
  expect(store.visible.map(row=>row.id)).toEqual(["a","b"]);
  store.$dispose();
});

it("CAP-01 默认进入卡片，类型和目录筛选，退回列表保留搜索，换库清除草稿",async()=>{
  const store=await setup();
  expect(store.rows.map(r=>r.key)).toEqual(["a/workflow.json","a/附加/资料.md","b/workflow.yaml","b/workflow.json","b/附加/资料.md"]);
  expect(store.selected).toBeUndefined();
  expect(ipc.read).not.toHaveBeenCalled();
  await store.browse("workflow","任务");
  store.query="旧流程";
  expect(store.visible.map(row=>row.id)).toEqual(["b"]);
  expect(store.roots.map(newLabel)).toEqual(["新建 Skill","新建 Agent","新建工作流"]);
  expect(newLabel(store.roots[2].children![0].children![0])).toBe("新建文件");
  await store.open("a/附加/资料.md");
  expect(store.location).toBe("工作流 / 任务 / 发布 / 附加");
  await store.back();
  expect(store.key).toBe("");
  expect(store.query).toBe("旧流程");
  await store.files("b");
  expect(store.key).toBe("b/workflow.yaml");
  await store.files("a");
  store.edit("{");
  await store.flush();
  expect(store.bad).toContain("已保留草稿");
  expect(ipc.write).not.toHaveBeenCalled();
  await store.browse();
  await store.files("a");
  expect(store.text).toBe("{");
  expect(store.hasDrafts()).toBe(true);
  store.query="上次";
  catalog.binding="另一库";
  await nextTick();
  expect(store.query).toBe("");
  expect(store.hasDrafts()).toBe(false);
  store.$dispose();
});

it("CAP-01 保存冲突保留当前文件，重试后保留 JSON 大整数和嵌套结构",async()=>{
  const store=await setup();
  await store.files("a");
  expect(store.ready).toBe(true);
  store.edit('{"n":9007199254740993,"v":[{},[1]]}');
  store.format();
  ipc.write.mockRejectedValueOnce(new Error("版本已变化"));
  expect(await store.flush()).toBe(false);
  expect(store.issue).toContain("版本已变化");
  expect(store.dirty).toBe(true);
  expect(await store.flush()).toBe(true);
  expect(store.text).toContain('"n": 9007199254740993');
  expect(JSON.parse(store.text).v).toEqual([{},[1]]);
  expect(store.status).toBe("已保存");
  expect(store.dirty).toBe(false);
  await store.change(flow,{action:"create",path:"附加/资料.md"});
  expect(store.key).toBe("a/附加/资料.md");
  await store.change(flow,{action:"move",path:"附加/资料.md",to:"workflow.json"});
  expect(store.key).toBe("a/workflow.json");
  store.$dispose();
});
