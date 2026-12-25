import { createPinia, setActivePinia } from "pinia";
import { beforeEach, expect, it, vi } from "vitest";
import { installIntent, choices, useInstallStore } from "../../src/renderer/stores/install.ts";

const install = vi.hoisted(() => ({
  plan:{mutate:vi.fn()},confirm:{mutate:vi.fn()},cancel:{mutate:vi.fn()},list:{query:vi.fn()},
}));
vi.mock("../../src/renderer/api/index.ts",()=>({api:{install},messageOf:(error:Error)=>error.message}));
beforeEach(()=>{
  setActivePinia(createPinia());
  vi.resetAllMocks();
  install.cancel.mutate.mockResolvedValue(undefined);
});

it("PROJ-04 预览或确认失败不能复用票据，清单失败可以重新读取",async()=>{
  const store = useInstallStore();
  install.plan.mutate.mockRejectedValueOnce(new Error("资源失效")).mockResolvedValue(plan);
  await store.start({...scope,item:skill});
  expect(store.problem).toBe("资源失效");
  expect(store.loading).toBe(false);
  await store.start({...scope,item:skill});
  install.confirm.mutate.mockRejectedValue(new Error("文件冲突"));
  await store.confirm();
  expect(store.problem).toBe("文件冲突");
  expect(store.canConfirm).toBe(false);
  install.list.query.mockRejectedValueOnce(new Error("项目不存在")).mockResolvedValue([plan]);
  await store.start(scope,true);
  expect(store.listError).toBe("项目不存在");
  await store.refresh("a","p");
  expect(store.listError).toBe("");
  expect(store.rows).toHaveLength(1);
  await store.refresh("","p");
  expect(store.rows).toEqual([]);
  expect(install.list.query).toHaveBeenCalledTimes(2);
});

it("PROJ-04 选择项目或资源之前不生成计划，关窗时拒收旧结果",async()=>{
  const store = useInstallStore();
  await store.start({...scope,projectId:"",item:skill});
  await store.start(scope);
  expect(install.plan.mutate).not.toHaveBeenCalled();
  install.plan.mutate.mockResolvedValue(plan);
  await store.start({...scope,item:skill});
  install.confirm.mutate.mockResolvedValue(plan);
  const pending = store.confirm();
  await store.start({...scope,item:skill});
  store.close();
  await pending;
  expect(store.result).toBeUndefined();
  expect(install.plan.mutate).toHaveBeenCalledTimes(1);
});
const skill = {type:"skill" as const,id:"s",title:"核对安装包",folder:"开发",version:"v1"};
const scope = {binding:"a",projectId:"p",client:"claude" as const};
const plan = {...scope,ref:skill,title:skill.title,ticket:"abc",blocked:[],already:false};

it("PROJ-04 对话识别安装意图，提炼要求仍走原对话，不能把名称里的安装删掉",()=>{
  expect(installIntent("给这个项目安装核对安装包 Skill")).toEqual({type:"skill",query:skill.title});
  expect(installIntent("请在本项目启用「部署」工作流")).toEqual({type:"workflow",query:"部署"});
  expect(installIntent("安装 Agent 复核员")).toEqual({type:"agent",query:"复核员"});
  expect(installIntent("把排障 Skill 安装到这个项目")).toEqual({type:"skill",query:"排障"});
  expect(installIntent("分析安装包，提炼一个 Skill")).toBeUndefined();
  expect(installIntent("说明怎么安装 Agent")).toBeUndefined();
  expect(installIntent("安装已有资源")).toEqual({query:""});
});

it("PROJ-04 不自动选中重名或损坏的资源，过滤非安装类型",()=>{
  const other = {...skill,id:"b",folder:"测试"};
  const all = [skill,other,{...skill,id:"c",version:""},{...skill,type:"tool" as const}];
  expect(choices(all,{query:"安装包"})).toEqual([skill,other]);
  expect(choices(all,{type:"agent",query:""})).toEqual([]);
  expect(choices(all,{query:"测试"})).toEqual([other]);
});

it("PROJ-04 更换客户端或关闭窗口让旧计划失效，迟到的回复不能覆盖新计划",async()=>{
  const store = useInstallStore();
  let finish!: (value:unknown)=>void;
  install.plan.mutate.mockReturnValueOnce(new Promise(resolve=>{finish=resolve})).mockResolvedValueOnce(plan);
  const first = store.start({...scope,item:skill});
  await store.start({...scope,client:"codex",item:skill});
  finish({...plan,ticket:"old"});
  await first;
  expect(install.cancel.mutate).toHaveBeenCalledWith({ticket:"old"});
  expect(store.plan?.ticket).toBe("abc");
  store.close();
  expect(install.cancel.mutate).toHaveBeenCalledWith({ticket:"abc"});
  await store.confirm();
  expect(install.confirm.mutate).not.toHaveBeenCalled();
});

it("PROJ-04 依赖受阻或已经安装不能确认，确认一次后展示用法并刷新清单", async()=>{
  const store = useInstallStore();
  for (const patch of [{blocked:["缺少检查表"]},{already:true}]) {
    install.plan.mutate.mockResolvedValue({...plan,...patch});
    await store.start({...scope,item:skill});
    await store.confirm();
  }
  expect(install.confirm.mutate).not.toHaveBeenCalled();
  const receipt = {...plan,usage:"说出检查请求"};
  install.plan.mutate.mockResolvedValue(plan);
  install.confirm.mutate.mockResolvedValue(receipt);
  install.list.query.mockResolvedValue([receipt]);
  await store.start({...scope,item:skill});
  await Promise.all([store.confirm(),store.confirm()]);
  expect(install.confirm.mutate).toHaveBeenCalledExactlyOnceWith({ticket:"abc",confirmed:true});
  expect(store.result?.usage).toBe("说出检查请求");
  expect(store.rows).toHaveLength(1);
});

it("PROJ-06 重新检查只刷新同一目标的文件状态，不会重复安装或采纳迟到的结果",async()=>{
  const store=useInstallStore();
  expect(await store.recheck()).toBeUndefined();
  install.plan.mutate.mockResolvedValue(plan);
  install.confirm.mutate.mockResolvedValue({...plan,files:"installed"});
  install.list.query.mockResolvedValue([plan]);
  await store.start({...scope,item:skill});
  await store.confirm();
  install.list.query.mockResolvedValueOnce([{...plan,files:"missing"}]);
  await store.recheck();
  expect(store.result?.files).toBe("missing");
  install.list.query.mockResolvedValueOnce([]);
  await expect(store.recheck()).rejects.toThrow("没有找到安装记录");
  const pending=store.recheck();
  store.close();
  await pending;
  expect(store.result).toBeUndefined();
  expect(install.plan.mutate).toHaveBeenCalledTimes(1);
  expect(install.confirm.mutate).toHaveBeenCalledTimes(1);
});
