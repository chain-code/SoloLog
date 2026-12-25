import { type AiChange, defaultSettings, type ResourceDetail, type Settings } from "@sololog/core/contract";
import { createPinia, setActivePinia } from "pinia";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { useAssistantStore } from "../../src/renderer/stores/assistant.ts";
import { useVaultStore } from "../../src/renderer/stores/vault.ts";
import { useDocStore } from "../../src/renderer/stores/doc.ts";
import { useResourcesStore } from "../../src/renderer/stores/resources.ts";
import { useAssistantMaterials } from "../../src/renderer/stores/assistantMaterials.ts";
import { newDraft, useWorkspaceStore } from "../../src/renderer/stores/workspace.ts";

const ask = vi.hoisted(() => vi.fn());
const applyEdit = vi.hoisted(() => vi.fn());
const undo = vi.hoisted(() => vi.fn());
const read = vi.hoisted(() => vi.fn());
vi.mock("../../src/renderer/api/index.ts", () => ({
  messageOf: (error:Error) => error.message,
  errorCode: (error:unknown) => error instanceof Error && error.message === "忙" ? "busy" : undefined,
  api: {
    library:{ list:{ query: async () => [] } },
    doc:{ read:{ query:read } },
    ai: {
      applyEdit:{ mutate:applyEdit },
      undo:{ mutate:undo },
      ask: { mutate: ask },
      stop: { mutate: async () => undefined },
      conversation: { query: async ({ id }: { id: string }) => ({ id, turns: [] }) },
      conversations: { query: async () => [] },
      deleteConversation: { mutate: async () => undefined },
      status: { query: async () => ({ tool: "claude", tools: [] }) },
    },
  },
}));
vi.mock("../../src/renderer/components/confirm.ts", () => ({ confirmDanger: vi.fn() }));

const ai = { tool: "claude", model: "claude-opus-5-5", effort: "medium" } as const;
function configure(preferences: Settings["ai"]) {
  useVaultStore().view = { settings: { ...defaultSettings(), ai: preferences }, vault: { ok: true, path: "文库", problems: [] } };
}

beforeEach(() => {
  setActivePinia(createPinia());
  configure(ai);
  ask.mockReset().mockResolvedValue({ conversationId: "甲", streamId: "一" });
});

describe("AI-03 右侧助手", () => {
  it("AI-03 按当前客户端和模型提供档位，清单刷新后只清除已失效的临时选择", async () => {
    const assistant = useAssistantStore();
    const tool = { path: "test", version: "1", outsidePath: false };
    const status = (efforts: string[]) => ({
      tool: "claude" as const,
      tools: [
        { ...tool, tool: "codex" as const, models: [{ id: ai.model, efforts: ["low"] }] },
        { ...tool, tool: "claude" as const, models: [{ id: "other", efforts: [] }, { id: ai.model, efforts }] },
      ],
    });
    expect(assistant.levels).toEqual([]);
    assistant.status = status(["medium", "xhigh", "future"]);
    expect(assistant.levels).toEqual(["medium", "xhigh", "future"]);
    await assistant.open("甲");
    assistant.effort = "future";
    await assistant.open("乙");
    assistant.effort = "xhigh";
    assistant.status = status(["medium", "xhigh"]);
    expect(assistant.effort).toBe("xhigh");
    await assistant.open("甲");
    expect(assistant.effort).toBe("");
    await assistant.ask("继续");
    expect(ask).toHaveBeenCalledWith({ question: "继续", mode: "ask", conversationId: "甲" });
    expect(useVaultStore().view?.settings.ai).toEqual(ai);
    assistant.status = null;
    expect(assistant.levels).toEqual([]);
    useVaultStore().view = null;
    expect(assistant.levels).toEqual([]);
  });

  it("AI-01 重名不默认选择当前资料。手动编辑引用当前输入，修改必须先退出编辑", async () => {
    const catalog = useResourcesStore();
    const choices = useAssistantMaterials();
    const current:ResourceDetail = {
      type:"skill",id:"s",version:"a",title:"同名",folder:"",path:"s",description:"",
      private:true,inherited:false,files:[],dependencies:[],fileNames:[],missing:[],
    };
    catalog.binding = "一";
    catalog.items = [current,{ ...current,id:"t" }];
    catalog.accept(current);
    expect((await choices.prepare("《同名》",false))?.refs).toEqual([]);
    choices.includeCurrent = true;
    catalog.editing = true;
    await expect(choices.prepare("",false)).rejects.toThrow("尚未就绪");
    catalog.editPreview = "未保存输入";
    expect((await choices.prepare("",false))?.refs).toEqual([{ type:"skill",id:"s",version:"a",preview:"未保存输入" }]);
    choices.target = { type:"skill",id:"s",version:"a",field:"result",title:"同名" };
    await expect(choices.prepare("修改",false)).rejects.toThrow("手动编辑");
    catalog.editing = false;
    const result = await choices.prepare("修改",false);
    expect(result?.target).toEqual({ type:"skill",id:"s",version:"a",field:"result" });
    expect(result?.refs[0]).not.toHaveProperty("preview");
  });

  it("AI-01 点名正式资料不带同名草稿。勾选后先等自动暂存，切换时取消发送", async () => {
    const inbox = useWorkspaceStore();
    const choices = useAssistantMaterials();
    inbox.form = { ...newDraft("article"),title:"同名" };
    const flush = vi.spyOn(inbox,"flush").mockResolvedValue(false);
    expect((await choices.prepare("《同名》",false))?.refs).toEqual([]);
    expect(flush).not.toHaveBeenCalled();
    choices.includeCurrent = true;
    await expect(choices.prepare("查看待办",false)).rejects.toThrow("暂存失败");
    flush.mockResolvedValue(true);
    inbox.version = "新";
    const result = await choices.prepare("查看待办",false);
    expect(result?.refs).toEqual([{type:"draft",id:inbox.form.id,version:"新"}]);
    const sending = choices.prepare("查看待办",false);
    inbox.form = null;
    await expect(sending).rejects.toThrow("切换");
  });

  it("AI-02 不覆盖本地输入。已保存后刷新失败仍能按回执撤销，切库失效",async () => {
    const catalog = useResourcesStore();
    catalog.binding = "一";
    const choices = useAssistantMaterials();
    const doc = { path:"a.md",title:"文档",body:"原文",kind:"article" as const,version:"a",special:false,props:{ private:true,flat:false,collapse:false } };
    const docs = useDocStore();
    docs.replaceFromDisk(doc);
    const edit:AiChange = { type:"article",id:"path:a.md",version:"a",token:"改",original:"原文",proposed:"改文",path:"a.md",field:"body",title:"文档" };
    docs.setDraft("手写");
    await choices.commit("1",edit);
    expect(choices.outcomes.get("1")?.status).toContain("手动编辑");
    expect(applyEdit).not.toHaveBeenCalled();
    docs.replaceFromDisk(doc);
    const saved = { ...edit,token:"撤销",version:"b" };
    applyEdit.mockResolvedValueOnce(saved);
    read.mockRejectedValueOnce(new Error("刷新失败"));
    await choices.commit("1",edit);
    expect(choices.outcomes.get("1")).toMatchObject({ undo:true,status:expect.stringContaining("已保存") });
    expect(applyEdit).toHaveBeenCalledWith({token:"改"});
    docs.setDraft("手动编辑");
    await choices.commit("1",saved,true);
    expect(undo).not.toHaveBeenCalled();
    expect(choices.outcomes.get("1")).toMatchObject({ undo:true,error:true });
    docs.replaceFromDisk({...doc,version:"b",body:"改文"});
    undo.mockRejectedValueOnce(new Error("忙"));
    await choices.commit("1",saved,true);
    expect(choices.outcomes.get("1")).toMatchObject({ undo:true,error:true });
    undo.mockRejectedValueOnce(new Error("版本已变化"));
    await choices.commit("stale",saved,true);
    expect(choices.outcomes.get("stale")).toMatchObject({ undo:false,error:true });
    read.mockResolvedValueOnce({...doc,version:"c"});
    undo.mockResolvedValueOnce({ ...edit,version:"c" });
    await choices.commit("1",saved,true);
    expect(undo).toHaveBeenCalledWith({token:"撤销"});
    expect(choices.outcomes.get("1")).toMatchObject({ undo:false,status:"已撤销修改" });
    expect(docs.doc?.version).toBe("c");
    catalog.binding = "二";
    expect(choices.outcomes.size).toBe(0);
    docs.close();
  });

  it("AI-01 不引用不带当前页面。两份资料按发送时的版本固定，清空选择不影响本轮", async () => {
    const catalog = useResourcesStore();
    const docs = useDocStore();
    const assistant = useAssistantStore();
    docs.replaceFromDisk({ path:"p.md",title:"当前私有文章",body:"私有",kind:"article",version:"A",special:false,props:{ private:true,flat:false,collapse:false } });
    const choices = useAssistantMaterials();
    catalog.binding = crypto.randomUUID();
    await assistant.ask("普通问题");
    expect(ask).toHaveBeenLastCalledWith({ question:"普通问题",mode:"ask" });
    await assistant.switchVault();
    choices.includeCurrent = true;
    choices.picked = [{ type:"skill",id:"skill",title:"第二份",version:"B" }];
    await assistant.ask("读这两份");
    expect(ask).toHaveBeenLastCalledWith({ question:"读这两份",mode:"ask", materials:{
      binding:catalog.binding,refs:[{ type:"article",id:"path:p.md",version:"A" },{type:"skill",id:"skill",version:"B"}],
    } });
    docs.close();
    expect(choices.picked).toEqual([]);
    expect(choices.includeCurrent).toBe(false);
  });

  it("AI-01 保存失败不发旧内容，保留输入。新对话清空引用和目标", async () => {
    const catalog = useResourcesStore();
    const docs = useDocStore();
    const assistant = useAssistantStore();
    catalog.binding = crypto.randomUUID();
    docs.replaceFromDisk({ path:"a.md",title:"标题",body:"原文",kind:"article",version:"v0",special:false,props:{ private:true,flat:false,collapse:false } });
    const choices = useAssistantMaterials();
    choices.includeCurrent = true;
    choices.target = { type:"article",id:"path:a.md",version:"v0",field:"body", title:"标题" };
    docs.setDraft("我的修改");
    docs.status = "conflict";
    expect(await assistant.ask("保留这个问题")).toBe(false);
    expect(assistant.pending?.question).toBe("保留这个问题");
    expect(ask).not.toHaveBeenCalled();
    assistant.newConversation();
    expect(choices.includeCurrent).toBe(false);
    expect(choices.target).toBeUndefined();
    docs.close();
  });
  it("不同对话各自保留临时强度，跟随默认时不传档位，删除与切库清掉相应临时值", async () => {
    const assistant = useAssistantStore();
    await assistant.open("甲");
    assistant.effort = "high";
    await assistant.open("乙");
    expect(assistant.effort).toBe("");
    assistant.effort = "low";
    await assistant.open("甲");
    expect(assistant.effort).toBe("high");
    configure({ ...ai });
    expect(assistant.effort).toBe("high");
    await assistant.remove("甲");
    expect(assistant.effort).toBe("");
    await assistant.open("甲");
    expect(assistant.effort).toBe("");
    await assistant.open("乙");
    expect(assistant.effort).toBe("low");
    await assistant.switchVault();
    await assistant.open("乙");
    expect(assistant.effort).toBe("");
    assistant.effort = "high";
    assistant.effort = "";
    await assistant.ask("问");
    expect(ask).toHaveBeenCalledWith({ question: "问", mode: "ask", conversationId: "乙" });
  });

  it("新对话首轮固定选择，拿到对话编号后仍保留该档位，不回写偏好", async () => {
    const assistant = useAssistantStore();
    assistant.effort = "low";
    assistant.newConversation();
    expect(assistant.effort).toBe("");
    assistant.effort = "high";
    const sending = assistant.ask("问");
    assistant.effort = "low";
    await sending;
    expect(ask).toHaveBeenCalledWith({ question: "问", mode: "ask", effort: "high" });
    expect(assistant.effort).toBe("low");
    expect(useVaultStore().view?.settings.ai).toEqual(ai);
  });

  it.each([{ tool: "codex" }, { tool: "claude" }, { ...ai, effort: "low" }] as const)("变更设置 %o 清除所有临时选择", async (next) => {
    const assistant = useAssistantStore();
    await assistant.open("甲");
    assistant.effort = "low";
    await assistant.open("乙");
    assistant.effort = "high";
    configure(next);
    expect(assistant.effort).toBe("");
    await assistant.open("甲");
    expect(assistant.effort).toBe("");
  });
});
