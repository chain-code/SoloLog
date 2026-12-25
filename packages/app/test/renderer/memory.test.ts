import { createPinia, setActivePinia } from "pinia";
import { beforeEach, expect, it, vi } from "vitest";
import { memoryTime,useMemoryStore } from "../../src/renderer/stores/memory.ts";

const memory=vi.hoisted(()=>({
  deploy:{mutate:vi.fn()},inspect:{query:vi.fn()},onEvent:{subscribe:vi.fn()},
}));
const ui=vi.hoisted(()=>({error:vi.fn(),success:vi.fn()}));
vi.mock("../../src/renderer/api/index.ts",()=>({api:{memory},messageOf:(e:Error)=>e.message}));
vi.mock("../../src/renderer/stores/ui.ts",()=>({useUiStore:()=>ui}));
const plan={name:"local-demo",api:8800,console:9900,automatic:true,model:"llama3"};

beforeEach(()=>{
  setActivePinia(createPinia());
  vi.resetAllMocks();
  memory.inspect.query.mockResolvedValue({state:"ready",instance:"test",progress:{busy:false,stage:""}});
});

it("MEM-08 从保存草稿开始防重，关闭设置重开仍能看到部署，完成后重新检测",async()=>{
  const store=useMemoryStore();
  const start=store.deploy(plan);
  expect(store.deployment?.pending).toBe(true);
  const reopened=useMemoryStore();
  expect(reopened.deployment?.plan).toEqual(plan);
  await reopened.deploy(plan);
  await start;
  expect(memory.deploy.mutate).toHaveBeenCalledExactlyOnceWith(plan);
  expect(memory.inspect.query).toHaveBeenCalledOnce();
  expect(reopened.deployment).toBeUndefined();
  expect(store.ready).toBe(true);
  expect(store.instance).toBe("test");
});

it("MEM-08 草稿保存失败不提交，部署失败保留表单和错误，重试成功清除错误",async()=>{
  const store=useMemoryStore();
  store.dirty=true;
  store.register(async()=>false);
  await store.deploy(plan);
  expect(memory.deploy.mutate).not.toHaveBeenCalled();
  expect(store.deployment?.pending).toBe(false);
  store.dirty=false;
  memory.deploy.mutate.mockRejectedValueOnce(new Error("Docker 不可用"));
  await store.deploy(plan);
  expect(store.deployment).toEqual({plan,pending:false,error:"Docker 不可用"});
  expect(ui.error).toHaveBeenCalledWith("Docker 不可用");
  await store.deploy({...plan,name:"retry"});
  expect(memory.deploy.mutate).toHaveBeenLastCalledWith({...plan,name:"retry"});
  expect(store.deployment).toBeUndefined();
});


it("MEM-08 切换配置前确认放弃草稿，离开后释放拦截，正确显示测试时间",async()=>{
  const store=useMemoryStore();
  expect(await store.leaveModel()).toBe(true);
  store.guardModel(async()=>false);
  expect(store.modelOpen).toBe(true);
  expect(await store.leaveModel()).toBe(false);
  store.guardModel();
  expect(store.modelOpen).toBe(false);
  expect(await store.leaveModel()).toBe(true);
  expect(memoryTime("")).toBe("—");
  expect(memoryTime("无")).toBe("—");
  expect(memoryTime("2026-12-24T00:01:00Z")).toContain(":01");
});
