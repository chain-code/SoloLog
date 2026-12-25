import { compareReadingTitles, type DraftInput, type TreeNode } from "@sololog/core/contract";
import { createPinia, setActivePinia } from "pinia";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { draftLabel, draftOrigin, useWorkspaceStore, newDraft } from "../../src/renderer/stores/workspace.ts";
import { folders, privateParent, exposedItems, skillTree, resourceBranch, firstResource } from "../../src/renderer/stores/treeUtils.ts";

const { save, list, discard, archive, draft, enable, confirmDanger } = vi.hoisted(() => ({
  save: vi.fn(), list: vi.fn(), discard: vi.fn(), archive: vi.fn(),
  draft: vi.fn(), enable: vi.fn(), confirmDanger: vi.fn(),
}));
vi.mock("../../src/renderer/api/index.ts", () => ({
  api: { workspace: {
    save: { mutate: save }, list: { query: list }, discard: { mutate: discard }, archive: { mutate: archive },
    draft: { query: draft }, enable: { mutate: enable },
  } },
  messageOf: (error: Error) => error.message,
  errorField: (error: { field?: string }) => error.field,
}));
vi.mock("../../src/renderer/components/confirm.ts", () => ({ confirmDanger }));

afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

beforeEach(() => {
  setActivePinia(createPinia());
  vi.resetAllMocks();
  list.mockResolvedValue({ sourceId: "source", binding: "first", drafts: [] });
  save.mockImplementation(({ draft }: { draft: DraftInput }) => ({
    ...draft, files: [], updated:save.mock.calls.length, version: "v" + save.mock.calls.length,
  }));
});

async function start() {
  const store = useWorkspaceStore();
  await store.refresh();
  store.start(newDraft("skill"));
  return store;
}

describe("WS-03 IN-01 IN-02 IN-03 待办", () => {
  it("IN-01 筛选保留同一更新时间的顺序，保存后不替换正在编辑的表单", async () => {
    const store = await start();
    const rows = ["甲", "乙"].map(title => ({ ...newDraft("article"), title, updated: 5, version: "initial" }));
    store.list.drafts = rows;
    store.filter = "article";
    expect(store.filtered.map(item => item.title)).toEqual(["甲", "乙"]);
    const form = store.form!;
    form.title = "丙";
    await store.flush();
    expect(store.form).toBe(form);
    expect(store.filtered.map(item => item.title)).toEqual(["甲", "乙"]);
  });

  it("IN-01 未填写 Skill 字段时不因隐藏的正文自动创建待办", async () => {
    const store = await start();
    store.form!.body = "不在表单中";
    await store.flush();
    expect(save).not.toHaveBeenCalled();
  });

  it("IN-01 单条暂存使用落盘回执更新标题、顺序和版本，不重读整个列表", async () => {
    const store = await start();
    list.mockClear();
    store.form!.title = "甲";
    await store.flush();
    store.form!.title = "乙";
    await store.flush();
    expect(list).not.toHaveBeenCalled();
    expect(store.list.drafts).toMatchObject([{ title:"乙",version:"v2",updated:2 }]);
    expect(store.list.drafts[0]).not.toHaveProperty("files");
  });
  it("WS-03 只以来源类别显示项目、客户端、执行和手工内容", () => {
    expect(draftOrigin({kind:"mcp"})).toBe("MCP 投递");
    expect(draftOrigin({kind:"project"})).toBe("项目提炼");
    expect(draftOrigin({kind:"run"})).toBe("运行结果");
    expect(draftOrigin({answer:true})).toBe("AI 对话");
    expect(draftOrigin({source:{path:"私人路径",version:"v1"}})).toBe("文章提炼");
    expect(draftOrigin({})).toBe("手工新建");
  });
  it("IN-01 可放弃仅本次失败的附件操作，保留正文", async () => {
    const store = await start();
    store.form!.title = "未丢失的正文";
    await store.flush();
    save.mockRejectedValueOnce(new Error("临时失败"));
    expect(await store.removeFile("附录.txt")).toBe(false);
    expect(store.failedFile).toBe("附录.txt");
    await store.cancelFile();
    expect(store.failedFile).toBeUndefined();
    expect(save.mock.calls.at(-1)![0].removeFile).toBeUndefined();
    expect(store.form!.title).toBe("未丢失的正文");
  });
  it("IN-01 重试上传和移除会重放失败的附件操作，不会只保存正文", async () => {
    const store = await start();
    store.form!.title = "附录";
    await store.flush();
    vi.stubGlobal("FileReader", class {
      result = "data:text/plain;base64,YQ==";
      onload!: () => void;
      readAsDataURL() { this.onload(); }
    });
    const attachment = { base64:"YQ==",path:"说明.txt",purpose:"原件" };
    save.mockRejectedValueOnce(new Error("占用"));
    expect(await store.upload(new File(["a"], attachment.path), attachment.path, attachment.purpose)).toBe(false);
    expect(store.status).toBe("占用");
    store.form!.title = "附录二";
    expect(await store.flush()).toBe(true);
    expect(save.mock.calls.at(-1)![0]).toMatchObject({ attachment, version:"v1", draft:{ title:"附录二" } });
    save.mockRejectedValueOnce(new Error("临时失败")).mockRejectedValueOnce(new Error("重试失败"));
    expect(await store.removeFile(attachment.path)).toBe(false);
    await store.archive();
    expect(archive).not.toHaveBeenCalled();
    expect(await store.flush()).toBe(true);
    expect(save.mock.calls.at(-1)![0]).toMatchObject({ removeFile:attachment.path,version:"v3" });
    expect(store.status).toBe("已自动暂存");
  });
  it("IN-01 文件本身读取失败也必须重试或明确放弃", async () => {
    const store = await start();
    store.form!.title = "尚待原件";
    await store.flush();
    vi.stubGlobal("FileReader",class {
      onerror!:()=>void;
      readAsDataURL(){this.onerror();}
    });
    expect(await store.upload(new File(["a"],"a"),"测试.exe","原件")).toBe(false);
    expect(store.failedFile).toBe("测试.exe");
    await store.archive();
    expect(archive).not.toHaveBeenCalled();
    expect(store.status).toContain("重新选择");
    await store.cancelFile();
    expect(store.status).toBe("已自动暂存");
  });
  it("首次启用须停用旧交付，取消、问题库、失败均不落待办，已启用时不重复提示", async () => {
    const store = useWorkspaceStore();
    const legacy = { binding: "first", drafts: [] };
    expect(await store.enable()).toBe(true);
    expect(confirmDanger).not.toHaveBeenCalled();
    list.mockResolvedValueOnce({ ...legacy, problem: "不支持" });
    expect(await store.enable()).toBe(false);
    expect(confirmDanger).not.toHaveBeenCalled();
    list.mockResolvedValue(legacy);
    expect(await store.enable()).toBe(false);
    expect(confirmDanger).toHaveBeenCalledWith(expect.stringContaining("所有设备"), expect.any(String), "确认并启用");
    expect(enable).not.toHaveBeenCalled();
    confirmDanger.mockResolvedValue(true);
    enable.mockRejectedValueOnce(new Error("占用")).mockResolvedValue({ ...legacy, sourceId: "registered" });
    expect(await store.enable()).toBe(false);
    expect(store.list.problem).toBe("占用");
    expect(await store.enable()).toBe(true);
    expect(enable).toHaveBeenCalledWith({ binding: "first", confirmed: true });
    expect(store.list.sourceId).toBe("registered");
    expect(save).not.toHaveBeenCalled();
    list.mockRejectedValueOnce(new Error("内容仓库不可读"));
    await store.refresh();
    expect(store.list.problem).toBe("内容仓库不可读");
  });
  it("当前项切换时忽略旧加载结果，接收内容后自动暂存，返回时不重写", async () => {
    const store = await start();
    const input = { ...newDraft("article"), body: "文章" };
    expect(draftLabel(input)).toBe("未命名文章");
    expect(draftLabel(store.form!)).toBe("未命名 Skill");
    expect(draftLabel({ ...input, title: " a " })).toBe("a");
    expect(store.status).toBe("输入后自动暂存");
    expect(await store.archive()).toBeUndefined();
    expect(store.status).toBe("先填写待办内容");
    expect(await store.discard()).toBe(true);
    expect(discard).not.toHaveBeenCalled();
    expect(await store.discard()).toBe(false);
    vi.useFakeTimers();
    store.start(input);
    await vi.advanceTimersByTimeAsync(501);
    expect(save).toHaveBeenCalledTimes(1);
    expect(store.dirty).toBe(false);
    const other = { ...input, id: crypto.randomUUID(), title: "另一条" };
    draft.mockResolvedValueOnce({ ...input, version: "old", files: [] }).mockResolvedValueOnce({ ...other, version: "next", files: [] });
    await Promise.all([store.open(input.id), store.open(other.id)]);
    expect(store.form).toEqual(other);
    expect(store.version).toBe("next");
    draft.mockResolvedValue({ ...input, version: "current", files: [] });
    await store.open(input.id);
    expect(store.form).toEqual(input);
    expect(store.version).toBe("current");
    await vi.advanceTimersByTimeAsync(501);
    expect(save).toHaveBeenCalledTimes(1);
    await store.open();
    expect(store.version).toBeUndefined();
    draft.mockRejectedValueOnce(new Error("已删除"));
    await store.open(input.id);
    expect(store.problem).toBe("已删除");
    expect(store.form).toBeNull();
  });
  it("删除待办附件核对上一个版本，保存后推进版本", async () => {
    const store = await start();
    const input = newDraft("tool");
    draft.mockResolvedValue({ ...input, files: [{ path: "b.txt" }], version: "v0" });
    await store.open(input.id);
    expect(await store.removeFile("b.txt")).toBe(true);
    expect(save.mock.calls[0][0]).toMatchObject({ version: "v0", removeFile: "b.txt" });
    expect(store.files).toEqual([]);
    expect(store.version).toBe("v1");
  });
  it("外部更新只重新读取无修改的当前项，正在输入时保留本机内容并按原版本尝试保存", async () => {
    const store = await start();
    const input = { ...newDraft("article"), body: "外部" };
    const current = { ...input, version: "v1", files: [] };
    draft.mockResolvedValueOnce({ ...current, body: "原文", version: "v0" }).mockResolvedValue(current);
    await store.open(input.id);
    list.mockResolvedValue({ sourceId: "source", binding: "first", drafts: [current] });
    await store.reloadExternal();
    expect(store.form!.body).toBe("外部");
    store.form!.body = "本机输入";
    list.mockResolvedValue({ sourceId: "source", binding: "first", drafts: [] });
    await store.reloadExternal();
    expect(store.form!.body).toBe("本机输入");
    expect(await store.flush()).toBe(true);
    expect(save.mock.calls[0][0]).toMatchObject({ version: "v1", draft: { body: "本机输入" } });
  });
  it("清单和附件串行，关闭与丢弃均等待写入，保存失败后选择留下保留输入", async () => {
    const store = await start();
    vi.stubGlobal("FileReader", class {
      result = "data:text/plain;base64,YQ==";
      onload!: () => void;
      onerror!: () => void;
      readAsDataURL(file: File) { if (file.size) this.onload(); else this.onerror(); }
    });
    const file = new File(["a"], "a.txt");
    const first = store.upload(file, file.name, "说明");
    const second = store.upload(file, "b.txt", "参考");
    expect(await store.flushBeforeLeave()).toBe(true);
    expect(await first).toBe(true);
    expect(await second).toBe(true);
    expect(save.mock.calls[0][0].attachment).toEqual({ base64: "YQ==", path: file.name, purpose: "说明" });
    expect(save.mock.calls[1][0]).toMatchObject({ version: "v1", attachment: { path: "b.txt" } });
    expect(await store.upload(new File([], "x"), "x", "")).toBe(false);
    expect(store.problem).toContain("读取附件失败");
    expect(await store.cancelFile()).toBe(true);
    store.form!.title = "未写入";
    save.mockRejectedValueOnce(new Error("只读"));
    confirmDanger.mockResolvedValue(false);
    expect(await store.flushBeforeLeave()).toBe(false);
    expect(store.form!.title).toBe("未写入");
    expect(store.dirty).toBe(true);
    const removing = store.discard();
    expect(await store.flushBeforeLeave()).toBe(false);
    expect(await removing).toBe(true);
    expect(discard).toHaveBeenCalledWith(expect.objectContaining({ version: "v5" }));
  });
  it("只有目标、可见性或空白不落盘，只有一个步骤也应暂存，私有是默认意向", async () => {
    const store = await start();
    expect(store.form!.private).toBe(true);
    store.form!.private = false;
    store.form!.folder = "文章";
    store.form!.title = "  ";
    expect(await store.flush()).toBe(true);
    expect(save).not.toHaveBeenCalled();
    store.form!.skill.steps[0] = "执行";
    expect(await store.flush()).toBe(true);
    expect(save).toHaveBeenCalledWith(expect.objectContaining({ binding: "first", draft: store.form }));
    expect(store.status).toBe("已自动暂存");
    expect(store.files).toEqual([]);
  });
  it("暂存中又输入，按版本依次提交并以最终版本归档，重复点击不重复提交", async () => {
    const store = await start();
    let release!: () => void;
    const waiting = new Promise<void>(resolve => { release = resolve; });
    save.mockImplementationOnce(async ({ draft }) => {
      await waiting;
      return { ...draft, files: [], version: "first" };
    });
    store.form!.title = "甲";
    const saving = store.flush();
    await vi.waitFor(() => expect(save).toHaveBeenCalledTimes(1));
    expect(store.status).toBe("保存中…");
    store.form!.title = "乙";
    release();
    await saving;
    archive.mockResolvedValue({ type: "skill", id: "target", path: "skills/target/" });
    const [result] = await Promise.all([store.archive(), store.archive()]);
    expect(result?.id).toBe("target");
    expect(save.mock.calls[0]?.[0].draft.title).toBe("甲");
    expect(save.mock.calls[1]?.[0]).toMatchObject({ draft: { title: "乙" }, version: "first" });
    expect(archive).toHaveBeenCalledTimes(1);
    expect(archive).toHaveBeenCalledWith(expect.objectContaining({ version: "v2" }));
    expect(store.form).toBeNull();
  });
  it("私有分类的限制由服务端计算，不送回输入；未归档稿件的最后一个字也会在离开前保存", async () => {
    const store = await start();
    const input = newDraft("skill");
    draft.mockResolvedValue({ ...input, version: "v", files: [], inherited: true });
    await store.open(input.id);
    expect(store.inherited).toBe(true);
    store.form!.folder = "公共";
    store.form!.skill.example = "最后一字";
    expect(await store.flushBeforeLeave()).toBe(true);
    expect(store.inherited).toBe(false);
    expect(save.mock.calls[0][0].draft).toEqual({ ...input, folder: "公共", skill: { ...input.skill, example: "最后一字" } });
    store.reset();
    expect(store.inherited).toBe(false);
  });
  it("保存、归档冲突不丢输入，失败可重试，丢弃后不再触发暂存", async () => {
    const store = await start();
    store.form!.title = "保留";
    save.mockRejectedValueOnce(new Error("冲突"));
    expect(await store.archive()).toBeUndefined();
    expect(store.problem).toContain("冲突");
    expect(archive).not.toHaveBeenCalled();
    archive.mockRejectedValueOnce(Object.assign(new Error("目标已存在"), { field: "title" }));
    expect(await store.archive()).toBeUndefined();
    expect(store.form!.title).toBe("保留");
    expect(store.problem).toContain("目标已存在");
    expect(store.problemField).toBe("title");
    expect(await store.discard()).toBe(true);
    expect(discard).toHaveBeenCalledWith(expect.objectContaining({ version: "v2" }));
    expect(store.form).toBeNull();
    await store.flush();
    expect(save).toHaveBeenCalledTimes(2);
  });
});

describe("PUB-01 WS-07 目录可见范围", () => {
  it("WS-07 各库目录优先，标题顺序与文库一致", () => {
    expect(compareReadingTitles("一","阿")).toBeLessThan(0);
    expect(compareReadingTitles("阿","一")).toBeGreaterThan(0);
    expect(compareReadingTitles("A","a")).toBe(0);
    const skill = {id:"1",title:"阿",folder:"",private:false,inherited:false,version:"a"};
    const items = skillTree([skill, {...skill,id:"2",folder:"插图"}, {...skill,id:"3",title:"一"}, {...skill,id:"4",folder:"其他"}]);
    expect(items.map(x => x.title)).toEqual(["其他","插图","一","阿"]);
    expect(resourceBranch(items,"其他").map(x=>x.id)).toEqual(["4"]);
    expect(resourceBranch(items,"插图").map(x=>x.id)).toEqual(["2"]);
    expect(resourceBranch(items,"其他/未知")).toEqual([]);
    const root = {...skill,id:"2",title:"B"};
    const first = {...skill,id:"3",title:"A",folder:"开发/一类"};
    expect(firstResource([skill,root,first,{...root,id:"4",version:"",folder:"a"}])).toEqual(first);
    expect(firstResource([skill,root,{...first,version:""}])).toEqual(root);
    expect(firstResource([{...skill,version:""}])).toBeUndefined();
  });
  const parent: TreeNode = {
    key: "x", type: "section", title: "家", path: "x", indexPath: "x/_index.md", private: true,
    children: [
      { key: "a", type: "article", title: "文章", path: "x/a.md" },
      { key: "b", type: "article", title: "私有", path: "x/b.md", private: true },
      { key: "z", type: "section", title: "子", path: "x/z", private: true,
        children: [{ key: "c", type: "article", title: "文章", path: "x/z/c.md" }] },
    ],
  };
  it("限制只来自祖先，解除目录限制时排除仍私有的子树，移动仅列新增公开", () => {
    expect(folders([parent])).toEqual([{ path: "x", label: "家" }, { path: "x/z", label: "家 / 子" }]);
    expect(privateParent([parent], "x")).toBe(false);
    expect(privateParent([parent], "x/a.md")).toBe(true);
    expect(privateParent([parent], "x/y/z/a.md")).toBe(true);
    expect(privateParent([parent], "xx/a.md")).toBe(false);
    expect(exposedItems([parent], parent)).toEqual(["x/_index.md", "x/a.md"]);
    expect(exposedItems([parent], parent.children![0]!, "y")).toEqual(["x/a.md"]);
    expect(exposedItems([parent], parent.children![0]!, "x/z")).toEqual([]);
    expect(exposedItems([parent], parent.children![2]!)).toEqual([]);
    expect(exposedItems([parent], parent, "y")).toEqual([]);
    expect(exposedItems([parent], { ...parent, private: false }, "y")).toEqual([]);
    expect(exposedItems([parent], parent.children![1]!, "y")).toEqual([]);
  });
  it("同名技能按分类多级展开，根层技能不额外分组", () => {
    const skill = {id: "1", title: "发布", folder: "工具/构建", private: true, inherited: false, version: "a"};
    const items = skillTree([skill, { ...skill, id: "2", folder: "" }, { ...skill, id: "3", private: false, inherited: true }]);
    expect(items.map(x => x.title)).toEqual(["工具", "发布"]);
    expect(items[0]?.children?.[0]?.children?.[0]?.id).toBe("1");
    expect(items[0]?.children?.[0]?.id).toBe("/工具/构建");
    expect(items[0]?.children?.[0]?.children?.[1]).toMatchObject({ id: "3", private: true });
    expect(items[1]?.id).toBe("2");
  });
});
