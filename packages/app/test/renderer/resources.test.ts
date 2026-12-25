import { createPinia, setActivePinia } from "pinia";
import { beforeEach, expect, it, vi } from "vitest";
import { newDraft, useWorkspaceStore } from "../../src/renderer/stores/workspace.ts";
import { draftSchema, hasDraftContent, type ResourceDetail } from "@sololog/core/contract";
import {
  editableFiles,
  moveStep,
  resourceKey,
  resourceLabel,
  resourceRef,
  resourceType,
  libraryKey,
  stepInput,
  inFolder,
} from "../../src/renderer/stores/resourceUtils.ts";
import { useResourcesStore } from "../../src/renderer/stores/resources.ts";
import { focusInvalidField } from "../../src/renderer/components/focusInvalidField.ts";
import { libraryNodes, resourceChoices, skillTree } from "../../src/renderer/stores/treeUtils.ts";

const { list, save, detail } = vi.hoisted(() => ({ list: vi.fn(), save: vi.fn(), detail: vi.fn() }));
vi.mock("../../src/renderer/api/index.ts", () => ({
  api: {
    library: { list: { query: list }, detail: { query: detail }, folders: { query:async () => [{ type:"tool",folder:"设计/图表",private:true }] } },
    workspace: {
      list: { query: async () => ({ binding: "active", drafts: [] }) },
      save: { mutate: save },
    },
  },
  messageOf: (error: Error) => error.message,
}));
vi.mock("../../src/renderer/components/confirm.ts", () => ({ confirmDanger: vi.fn() }));

it("WS-07 收藏目录定位本级与后代，前缀重合的旁支不混入", () => {
  expect(inFolder("开发", "")).toBe(true);
  expect(inFolder("开发", "开发")).toBe(true);
  expect(inFolder("开发/工具", "开发")).toBe(true);
  expect(inFolder("开发者", "开发")).toBe(false);
});

it("RES-08 在资料库提示损坏原件，可继续查看其他资料，恢复后提示消失", async () => {
  const store = useResourcesStore();
  const item = { type: "skill", id: "one", version: "v" };
  list.mockResolvedValueOnce([item, { type: "skill", id: "broken", version: "", description: "资料损坏，请核对原件" }]);
  await store.refresh("vault");
  expect(store.damage).toContain("broken");
  expect(store.lookup({ type: "skill", id: "one" })?.version).toBe("v");
  list.mockResolvedValueOnce([item]);
  await store.refresh("vault");
  expect(store.damage).toBe("");
});

it("WS-07 目录树能单独展开空目录，不把它当成正式条目", async () => {
  const store = useResourcesStore();
  list.mockResolvedValueOnce([]);
  await store.refresh("vault");
  expect(store.folders).toEqual([{ type:"tool",folder:"设计/图表",private:true }]);
  expect(skillTree([],store.folders)).toEqual([{ title:"设计",id:"/设计",children:[
    {title:"图表",id:"/设计/图表",private:true,children:[]},
  ] }]);
  const first = { title:"手绘", id:"doc", private:false, inherited:false, version:"1", folder:"设计/图表/模板" };
  expect(resourceChoices(skillTree([first],store.folders))).toEqual([
    { path:"设计", label:"设计" },
    { path:"设计/图表", label:"设计 / 图表" },
    { path:"设计/图表/模板", label:"设计 / 图表 / 模板" },
  ]);
  await store.refresh("");
  expect(store.folders).toEqual([]);
});

it("WS-07 独立页移出文库目录，保留其他特殊目录及其原子文章", () => {
  const section = (path:string) => ({key:path,type:"section" as const,path,title:path,indexPath:path+"/_index.md",special:true});
  const article = { key:"a",type:"article" as const,title:"保留文章",path:"about/保留.md" };
  const normal = section("其他");
  expect(libraryNodes([section("about"),section("开源项目收藏"),normal,article])).toEqual([normal,article]);
  const [parent] = libraryNodes([{ ...section("about"),children:[article] }]);
  expect(parent?.special).toBeFalsy();
  expect(parent?.indexPath).toBeUndefined();
  expect(parent?.children).toEqual([article]);
});

it("WS-07 按历史位置恢复目录、选定页签、文件、排序和滚动，支路重用或切库清空", async () => {
  const store = useResourcesStore();
  expect(store.visit(1,"skills?a",0)).toBe(0);
  expect(store.reading.order).toBe("saved");
  store.reading.tab = 1;
  store.reading.file = "说明.txt";
  store.reading.focusedFolder = "我的目录";
  store.reading.expanded.add("/我的目录");
  expect(store.visit(2,"tools?b",345)).toBe(0);
  expect(store.reading.tab).toBe(0);
  expect(store.reading.file).toBe("");
  expect(store.reading.focusedFolder).toBeNull();
  store.reading.order = "name";
  expect(store.visit(1,"skills?a",7)).toBe(345);
  expect(store.reading.tab).toBe(1);
  expect(store.reading.file).toBe("说明.txt");
  expect(store.reading.focusedFolder).toBe("我的目录");
  expect(store.reading.expanded.has("/我的目录")).toBe(true);
  expect(store.visit(2,"tools?b",345)).toBe(7);
  expect(store.reading.order).toBe("name");
  expect(store.visit(2,"tools?c",0)).toBe(0);
  expect(store.reading.order).toBe("saved");
  list.mockResolvedValueOnce([]);
  await store.refresh("another");
  expect(store.visit(1,"skills?a",0)).toBe(0);
  expect(store.reading.tab).toBe(0);
});

it("保存缺项定位同组第一个空值，非法值定位原字段，失效表单不跳焦点", async () => {
  const field = (value: string, key: string) => ({
    value, dataset: { field:key }, matches:() => true, focus: vi.fn(), scrollIntoView: vi.fn(),
  });
  const name = field("名称", "title");
  const action = field("已完成动作", "steps.0");
  const output = field("  ", "steps.0");
  const wrapper = { dataset:output.dataset, matches:() => false, querySelectorAll:() => [output] };
  const root = { querySelectorAll:() => [name, action, wrapper] } as unknown as HTMLElement;
  await focusInvalidField(root, "steps.0");
  expect(output.focus).toHaveBeenCalledOnce();
  expect(output.scrollIntoView).toHaveBeenCalledWith({ block: "center" });
  expect(output.focus).toHaveBeenCalledWith({ preventScroll: true });
  expect(action.focus).not.toHaveBeenCalled();
  expect(name.focus).not.toHaveBeenCalled();
  await focusInvalidField(root, "title");
  await focusInvalidField(root, "missing");
  await focusInvalidField(root, undefined);
  await focusInvalidField(undefined, "title");
  expect(name.focus).toHaveBeenCalledOnce();
  expect(output.focus).toHaveBeenCalledOnce();
});

beforeEach(() => {
  setActivePinia(createPinia());
  vi.resetAllMocks();
  save.mockImplementation(({ draft }) => ({ ...draft, version: "current", files: [] }));
});

it("RES-01 RES-04 RES-05 五类待办只在输入后写入，网址不要求附件", async () => {
  const store = useWorkspaceStore();
  await store.refresh();
  const draftTypes = draftSchema.shape.type.options;
  expect(draftTypes).toEqual(["article", "tool", "skill", "agent", "workflow"]);
  for (const type of draftTypes) {
    const item = newDraft(type);
    expect(item.private).toBe(true);
    store.start(item);
    await store.flush();
    expect(save).not.toHaveBeenCalled();
  }
  store.start(newDraft("tool"));
  store.form!.tool!.url = "https://example.com";
  await store.flush();
  expect(save.mock.calls[0][0]).toMatchObject({ draft: { tool: { kind: "url", url: "https://example.com" } } });
  expect(save.mock.calls[0][0].attachment).toBeUndefined();
  store.start(newDraft("agent"));
  store.form!.agent!.permissions.push("read");
  await store.flush();
  store.start(newDraft("workflow"));
  store.form!.workflow!.steps[0]!.executor = { type: "agent", id: "a" };
  await store.flush();
  expect(save).toHaveBeenCalledTimes(3);
});

it("RES-05 步骤重排保留执行者、动作和输出，重新计算上下游输入", () => {
  const first = { executor: { type: "tool" as const, id: "1" }, action: "处理", output: "草稿" };
  const second = { executor: null, action: "确认", output: "确认件" };
  const flow = { input: "报告", goal: "复核", steps: [first, second] };
  expect(stepInput(flow, 0)).toBe("报告");
  expect(stepInput(flow, 1)).toBe("草稿");
  moveStep(flow, 1, -1);
  expect(flow.steps).toEqual([second, first]);
  expect(stepInput(flow, 0)).toBe("报告");
  expect(stepInput(flow, 1)).toBe("确认件");
  moveStep(flow, 0, -1);
  moveStep(flow, 1, 1);
  expect(flow.steps).toEqual([second, first]);
  moveStep(flow, 0, 1);
  expect(flow.steps).toEqual([first, second]);
});

it("RES-09 只能替换配套文件，自动生成的原生定义由表单编辑，网址没有组成文件", () => {
  const files = ["tool.yaml","SKILL.md","agent.yaml","instructions.md","workflow.yaml","assets/图.png"].map(path => ({
    path, purpose: "说明", size: 1, digest: "a",
  }));
  const [tool,skill,agent,instructions,workflow,image] = files;
  expect(editableFiles("tool", [tool!,image!])).toEqual([image]);
  expect(editableFiles("skill", [skill!,image!])).toEqual([image]);
  expect(editableFiles("agent", [agent!,instructions!,image!])).toEqual([image]);
  expect(editableFiles("workflow", [workflow!,image!])).toEqual([image]);
  expect(editableFiles("article", [image!])).toEqual([image]);
  expect(editableFiles("tool", [tool!])).toEqual([]);
});

it("IN-01 缺标题时保留任何已填写的角色或步骤，只有空白不算内容", () => {
  const agent = newDraft("agent");
  for (const key of ["role", "instructions", "example"] as const) {
    agent.agent![key] = " ";
    expect(hasDraftContent(agent)).toBe(false);
    agent.agent![key] = "填写";
    expect(hasDraftContent(agent)).toBe(true);
    agent.agent![key] = "";
  }
  agent.agent!.dependencies.push({ type: "skill", id:"s" });
  expect(hasDraftContent(agent)).toBe(true);
  const item = newDraft("workflow");
  const flow = item.workflow!;
  for (const key of ["goal","input"] as const) {
    flow[key] = "输入";
    expect(hasDraftContent(item)).toBe(true);
    flow[key] = "";
  }
  for (const key of ["action","output"] as const) {
    flow.steps[0]![key] = "内容";
    expect(hasDraftContent(item)).toBe(true);
    flow.steps[0]![key] = "";
  }
  expect(hasDraftContent(item)).toBe(false);
});

it("RES-09 LINK-01 编辑中不受外部事件覆盖，读当前项失效时保持提示", async () => {
  const store = useResourcesStore();
  const item: ResourceDetail = {
    type:"tool", id:"t", title:"绘图", version:"v1", path:"工具/绘图", folder:"工具", private:true,
    inherited:false, files:[], missing:[], description:"画图", dependencies:[], fileNames:[],
  };
  const updated = { ...item, version:"v2", title:"绘图更新" };
  list.mockResolvedValue([updated]);
  detail.mockResolvedValue(updated);
  await store.refresh("active");
  expect(resourceLabel(item)).toBe("工具 / 工具 / 绘图");
  expect(resourceRef(item)).toEqual({ type:"tool", id:"t" });
  expect(store.current(item)).toEqual({ binding:"active", ref:resourceRef(item), version:"v1" });
  store.accept(item);
  store.editing = true;
  await store.reloadExternal();
  expect(store.detail).toEqual(item);
  store.editing = false;
  await store.reloadExternal();
  expect(store.detail).toEqual(updated);
  expect(detail).toHaveBeenCalledWith({ binding:"active", ref:resourceRef(item) });
  // 同版本文件仍要重核完整性，期间不能卸载已经打开的使用工具窗口。
  const file = { ...updated, draft: { ...newDraft("tool"), tool: { ...newDraft("tool").tool!, kind:"file" as const } } };
  store.accept(file);
  detail.mockImplementationOnce(async () => {
    expect(store.detail?.id).toBe(file.id);
    return { ...file, damaged:true };
  });
  await store.reloadExternal();
  expect(store.detail?.damaged).toBe(true);
  detail.mockRejectedValueOnce(new Error("失效"));
  await store.open(item);
  expect(store.detail).toBeNull();
  expect(store.readProblem).toBe("失效");
  await store.open();
  expect(store.readProblem).toBe("");
  await store.refresh("");
  expect(store.items).toEqual([]);
});

it("FIND-01 LINK-01 六库同名按类型和身份定位，换仓后旧响应不回填", async () => {
  for (const key of ["docs", "bookmarks", "tools", "skills", "agents", "workflows"] as const) {
    expect(libraryKey(resourceType(key))).toBe(key);
  }
  const store = useResourcesStore();
  const item = { type: "agent" as const, id: "a", title: "旧库" };
  const other = { ...item, type: "skill" as const };
  expect(resourceKey(item)).not.toBe(resourceKey(other));
  list.mockResolvedValueOnce([item, other]);
  await store.refresh("active");
  expect(store.lookup(item)?.type).toBe("agent");
  let release!: (items: unknown[]) => void;
  list.mockReturnValueOnce(new Promise(resolve => { release = resolve; }));
  const pending = store.refresh("active");
  list.mockResolvedValueOnce([]);
  await store.refresh("second");
  release([item]);
  await pending;
  expect(store.items).toEqual([]);
  expect(store.lookup(item)).toBeUndefined();
  list.mockRejectedValueOnce(new Error("刷新失败"));
  await store.refresh("second");
  expect(store.problem).toBe("刷新失败");
});

it("RES-01 回执只更新当前卡片，保留后续输入，延迟列表不得退回旧版", async () => {
  const store = useResourcesStore();
  const first: ResourceDetail = { id:"a",type:"tool",title:"图表",description:"旧",path:"a",folder:"",
    private:true,inherited:false,version:"1",missing:[],fileNames:[],files:[],dependencies:[] };
  list.mockResolvedValueOnce([first]);
  await store.refresh("bound");
  store.accept(first);
  store.editing = true;
  let resolve!: (rows:ResourceDetail[]) => void;
  list.mockReturnValueOnce(new Promise<ResourceDetail[]>(done => { resolve = done; }));
  const pending = store.refresh();
  const next = { ...first,description:"新",version:"2",note:"仅详情" };
  expect(store.applyCard("bound",first,next,false)).toBe(true);
  expect(store.editing).toBe(true);
  expect(store.detail).toEqual(next);
  resolve([first,{ ...first,id:"b" }]);
  await pending;
  expect(store.items).toHaveLength(2);
  expect(store.items[0]).toMatchObject({ description:"新",version:"2" });
  expect(store.items[0]).not.toHaveProperty("note");
  expect(store.applyCard("old",next,first,true)).toBe(false);
  expect(store.detail).toEqual(next);
});

it("RES-07 保存期间列表已经读到外部更新时不退回回执版本", async () => {
  const store = useResourcesStore();
  const item: ResourceDetail = { id:"a",type:"bookmark",title:"读物",description:"旧",path:"a",folder:"",
    private:true,inherited:false,version:"1",missing:[],fileNames:[],files:[],dependencies:[] };
  list.mockResolvedValueOnce([item]);
  await store.refresh("bound");
  store.accept(item);
  list.mockResolvedValueOnce([{ ...item,version:"3",description:"外改" }]);
  const pending = store.reloadExternal();
  const latest = { ...item,version:"3",description:"外改" };
  detail.mockResolvedValueOnce(latest);
  expect(store.applyCard("bound",item,{ ...item,version:"2" },true)).toBe(true);
  await pending;
  expect(store.items[0]).toMatchObject(latest);
  expect(store.detail).toEqual(latest);
});

it("K-3 同一路径换源后重新绑定，旧卡片和编辑状态不能带到新库", async () => {
  const store = useResourcesStore();
  list.mockResolvedValueOnce([]);
  await store.refresh("old");
  store.editing = true;
  list.mockResolvedValueOnce([]);
  await store.reloadExternal("new");
  expect(list).toHaveBeenLastCalledWith({binding:"new"});
  expect(store.binding).toBe("new");
  expect(store.editing).toBe(false);
});
