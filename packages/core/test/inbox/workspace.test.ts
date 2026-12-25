import { randomUUID } from "node:crypto";
import { promises as fs } from "node:fs";
import path from "node:path";
import { afterEach, expect, it, vi } from "vitest";
import { createCore, type Core } from "../../src/context.ts";
import { WorkspaceFiles } from "../../src/vault/workspace.ts";
import { silentLogger } from "../../src/logger.ts";
import type { DraftInput } from "../../src/contract/workspace.ts";
import { cleanupTempDirs, makeVault, tempDir, writeFiles } from "../helpers.ts";

const opened: Core[] = [];
afterEach(async () => {
  for (const core of opened.splice(0)) await core.close();
  await cleanupTempDirs();
});

async function open(root: string) {
  const core = await createCore({ mode: "test", logger: silentLogger, vaultPath: root, dataDir: await tempDir("workspace") });
  opened.push(core);
  return core;
}

function sample(type: "article" | "skill" = "article"): DraftInput {
  return {
    id: randomUUID(), type, title: "校验安装包", private: true, folder: "工具",
    body: type === "article" ? "## 先检查" : "",
    skill: { scenario: "发布前验证", inputs: "安装包", result: "校验结果", steps: ["检查文件"], example: "合格" },
  };
}

async function ready() {
  const root = await makeVault({ "docs/工具/_index.md": "---\ntitle: 工具\n---\n" });
  const core = await open(root);
  const api = core.workspace;
  const { binding } = await api.list();
  const state = await api.enable({ binding, confirmed: true });
  const skill = (id: string) => core.library.detail({ binding: state.binding, ref: { type: "skill", id } });
  return { root, core, api, binding: state.binding, skill, library: core.library };
}

it("WS-03 打开旧文库不落盘，不能绕过首次启用，误点新建没有空待办", async () => {
  const root = await makeVault({ "docs/收集箱/旧.md": "私有文章" });
  const { workspace } = await open(root);
  const { binding, drafts } = await workspace.list();
  expect(drafts).toEqual([]);
  await expect(workspace.save({ binding, draft: sample() })).rejects.toThrow();
  expect((await fs.readdir(root)).sort()).toEqual(["_index.md", "docs"]);
  await workspace.enable({ binding, confirmed: true });
  await expect(workspace.save({ binding, draft: { ...sample(), title: "", body: " " } })).rejects.toThrow();
  expect((await workspace.list()).drafts).toEqual([]);
  expect(await fs.readFile(path.join(root, "docs/收集箱/旧.md"), "utf8")).toBe("私有文章");
});

it("IN-01 首存仅附件有效，仅有来源或隐藏字段无效，已有正文可清空", async () => {
  const { api, binding } = await ready();
  const draft = { ...sample(), title: "", body: "" };
  const source = { path: "工具/未保存.md", version: "v" };
  await expect(api.save({ binding, draft: { ...draft, source } })).rejects.toThrow("空白待办");
  const attachment = { path: "assets/p.png", purpose: "", base64: "eA==" };
  const saved = await api.save({ binding, draft, attachment });
  expect(saved.files[0].path).toBe(attachment.path);
  const filled = await api.save({ binding, draft: { ...draft, body: "笔记" }, version: saved.version });
  await api.save({ binding, draft, version: filled.version });
  expect((await api.draft({ binding, id: draft.id })).body).toBe("");
});

it("IN-01 IN-03 无标题暂存、另一个客户端冲突、丢弃后迟到的保存不能复活", async () => {
  const { root, api, binding } = await ready();
  const draft = { ...sample(), title: "", private: false };
  const { id } = draft;
  const saved = await api.save({ binding, draft });
  const other = (await open(root)).workspace;
  const state = await other.list();
  expect(state.drafts.map(item => item.id)).toEqual([id]);
  expect(state.drafts[0]).toMatchObject({ updated: expect.any(Number), body: draft.body });
  expect((await other.draft({ binding: state.binding, id })).body).toBe(draft.body);
  await expect(api.archive({ binding, id, version: saved.version })).rejects.toThrow(/名称|标题/);
  const next = await other.save({ binding: state.binding, draft: { ...draft, title: "更新" }, version: saved.version });
  await expect(api.save({ binding, draft, version: saved.version })).rejects.toMatchObject({ code: "conflict" });
  await expect(api.discard({ binding, id, version: saved.version })).rejects.toThrow();
  await api.discard({ binding, id, version: next.version });
  expect(await fs.readdir(path.join(root, "docs/工具"))).toEqual(["_index.md"]);
  await expect(api.archive({ binding, id, version: next.version })).rejects.toMatchObject({ code: "conflict" });
  await expect(api.save({ binding, draft })).rejects.toThrow();
  await expect(api.save({ binding, draft, version: next.version })).rejects.toThrow();
  expect((await api.list()).drafts).toHaveLength(0);
});

it("IN-02 归档文章连同相对图片，重试只返回原目标，换机仍能定位", async () => {
  const { root, api, core, binding } = await ready();
  const draft = { ...sample(), body: "![图](assets/dot.png)" };
  const { id } = draft;
  const initial = await api.save({ binding, draft });
  await expect(api.archive({ binding, id, version: initial.version })).rejects.toThrow(/图|附件/);
  const attachment = { path: "assets/dot.png", purpose: "", base64: Buffer.from("dot").toString("base64") };
  const { version } = await api.save({ binding, draft, version: initial.version, attachment });
  const image = await api.image(binding, id, attachment.path);
  expect(await fs.readFile(image.file, "utf8")).toBe("dot");
  const result = await api.archive({ binding, id, version });
  expect(result.path).toBe("工具/校验安装包.md");
  const article = await core.vault.readDoc(result.path);
  expect(article.props.private).toBe(true);
  const target = article.body.match(/\((.+?)\)/)?.[1] ?? "";
  expect(await fs.readFile(path.join(root, "docs/工具", target), "utf8")).toBe("dot");
  expect((await api.list()).drafts).toEqual([]);
  await expect(api.image(binding, id, attachment.path)).rejects.toThrow();
  const copy = await tempDir("copy");
  await fs.cp(root, copy, { recursive: true });
  const second = (await open(copy)).workspace;
  const state = await second.list();
  expect(state.sourceId).toEqual((await api.list()).sourceId);
  expect(await second.archive({ id, version, binding: state.binding })).toEqual(result);
});

it("RES-08 PUB-01 归档 Skill 保留包层级与版本，文本可读，二进制不返回内容", async () => {
  const { api, binding, root, library, skill } = await ready();
  const draft = sample("skill");
  const { id } = draft;
  const file = (path: string, content: string) => ({ path, purpose: "配套", base64: Buffer.from(content).toString("base64") });
  const first = await api.save({ binding, draft, attachment: file("scripts/a.txt", "步骤") });
  const { version } = await api.save({ binding, draft, version: first.version, attachment: file("bin/x.exe", "\0x") });
  const result = await api.archive({ binding, id, version });
  expect(result.type).toBe("skill");
  const detail = await skill(result.id);
  expect(detail.private).toBe(true);
  expect(detail.files.map(item => item.path).sort()).toEqual(["SKILL.md", "bin/x.exe", "scripts/a.txt"]);
  const ref = { binding, ref: { type: "skill" as const, id: result.id }, version: detail.version };
  expect((await library.file({ ...ref, path: "scripts/a.txt" })).text).toBe("步骤");
  expect((await library.file({ ...ref, path: "bin/x.exe" })).text).toBeUndefined();
  await expect(library.file({ ...ref, path: "../draft.json" })).rejects.toThrow();
  const publicItem = await library.visibility({ ...ref, private: false });
  expect(publicItem.private).toBe(false);
  await fs.writeFile(path.join(root, "skills", result.id, "scripts/a.txt"), "变更");
  expect((await skill(result.id)).version).not.toBe(publicItem.version);
  await expect(library.visibility({ ...ref, version: publicItem.version, private: true })).rejects.toMatchObject({ code: "conflict" });
});

it("RES-08 预览不登记来源，保存后跟随原文改名和目录调整，外部替换不冒认", async () => {
  const { root, core, binding, api, skill } = await ready();
  const created = await core.vault.createDoc("工具", "来源");
  const doc = { path: created.path, ...await core.vault.saveDoc(created.path, "检查流程。\n\n1. 打开\n2. 关闭", created.version) };
  const input = { binding, path: doc.path, version: doc.version };
  await expect(api.extract({ ...input, version: "old" })).rejects.toMatchObject({ code: "conflict" });
  const preview = await api.extract(input);
  expect(preview.skill.steps).toEqual(["打开", "关闭"]);
  expect((await api.list()).drafts).toHaveLength(0);
  expect(await fs.readdir(path.join(root, ".solobase"))).toEqual(["format.json"]);
  const { id, version, source } = await api.save({ binding, draft: preview });
  expect(source?.id).toBeTruthy();
  const again = await api.save({ binding, draft: { ...preview, id: randomUUID() } });
  expect(again.source?.id).toBe(source?.id);
  await core.vault.renameDoc(doc.path, "改名");
  expect((await api.draft({ binding, id })).source?.path).toBe("工具/改名.md");
  await api.archive({ binding, id, version });
  await core.vault.renameSection("工具", "维护");
  const renamed = "维护/改名.md";
  await core.vault.saveDoc(renamed, "已更新", doc.version);
  expect((await skill(id)).draft?.source).toEqual({ ...source, path: renamed });
  await expect(api.save({ binding, draft: { ...preview, id: randomUUID(), source: { path: renamed, version: doc.version } } }))
    .rejects.toMatchObject({ code: "conflict" });
  await fs.writeFile(path.join(root, "docs", renamed), "同名外来文章");
  expect((await skill(id)).draft?.source?.path).toBe("");
  const changed = await core.vault.readDoc(renamed);
  const next = await api.extract({ binding, path: renamed, version: changed.version });
  await expect(api.save({ binding, draft: next })).rejects.toThrow(/身份/);
  await core.vault.renameDoc(renamed, "新文");
  expect((await skill(id)).draft?.source?.path).toBe("");
});

it("WS-03 切走再切回和原地更换资料源，都拒绝旧界面的暂存", async () => {
  const root = await makeVault();
  const other = await makeVault();
  const core = await createCore({ mode: "test", logger: silentLogger, dataDir: await tempDir("session") });
  opened.push(core);
  await core.settings.save({ vaultPath: root });
  const api = core.workspace;
  const { binding } = await api.list();
  await api.enable({ binding, confirmed: true });
  for (const vaultPath of [other, root]) {
    await core.settings.save({ vaultPath });
    await expect(api.save({ binding, draft: sample() })).rejects.toMatchObject({ code: "cancelled" });
  }
  const before = await api.list();
  await writeFiles(root, { ".solobase/format.json": JSON.stringify({ version: 1, sourceId: randomUUID() }) });
  await expect(api.save({ binding: before.binding, draft: sample() })).rejects.toMatchObject({ code: "cancelled" });
  expect((await api.list()).drafts).toEqual([]);
});

it("PUB-01 IN-02 自身公开不覆盖祖先，目标权限改变后先重新确认", async () => {
  const { api, library, skill, root, binding } = await ready();
  const draft = { ...sample("skill"), private: false, folder: "工具/测试" };
  const { id, version } = await api.save({ binding, draft });
  await writeFiles(root, { ".solobase/categories/skills/工具/_index.json": '{"private":true}' });
  await expect(api.archive({ binding, id, version })).rejects.toThrow(/目标/);
  expect((await api.draft({ binding, id })).inherited).toBe(true);
  const saved = await api.save({ binding, version, draft });
  await api.archive({ binding, id, version: saved.version });
  expect((await skill(id))).toMatchObject({ private: false, inherited: true });
  const duplicate = await api.save({ binding, draft: { ...draft, id: randomUUID() } });
  await expect(api.archive({ binding, id: duplicate.id, version: duplicate.version })).rejects.toThrow(/同名/);
  const other = await api.save({ binding, draft: { ...draft, folder: "其他", id: randomUUID() } });
  await api.archive({ binding, id: other.id, version: other.version });
  expect((await library.list({ binding })).filter(item => item.type === "skill").map(item => item.id).sort()).toEqual([id, other.id].sort());
});

it("IN-02 同名的不同原件、越界附件、缺件都不覆盖或丢稿", async () => {
  const { api, root, binding } = await ready();
  const draft = sample();
  const { id } = draft;
  const attachment = { path: "assets/图.png", purpose: "", base64: "dGVzdA==" };
  for (const name of ["../a.png", "assets/../a.png", "图.png", "assets/x.exe", "assets/CON.png"]) {
    await expect(api.save({ binding, draft, attachment: { ...attachment, path: name } })).rejects.toThrow();
  }
  const { version } = await api.save({ binding, draft, attachment });
  await expect(api.save({ binding, draft, version, attachment })).rejects.toThrow(/重复/);
  await writeFiles(root, { "docs/工具/assets/图.png": "别人" });
  await expect(api.archive({ binding, id, version })).rejects.toThrow(/已存在/);
  expect(await fs.readFile(path.join(root, "docs/工具/assets/图.png"), "utf8")).toBe("别人");
  await fs.unlink(path.join(root, "inbox", id, "files", attachment.path));
  await expect(api.archive({ binding, id, version })).rejects.toThrow(/缺失/);
  expect((await api.draft({ binding, id })).body).toBe(draft.body);
});

it("RES-08 整包核对包括未登记的新文件，不能按旧版本改公开", async () => {
  const { api, library, skill, root, binding } = await ready();
  const { id, version } = await api.save({ binding, draft: sample("skill") });
  await api.archive({ binding, id, version });
  const before = await skill(id);
  await writeFiles(root, { [`skills/${id}/extras/x.exe`]: "不执行" });
  await expect(library.visibility({ binding, ref: { type: "skill", id }, private: false, version: before.version })).rejects.toMatchObject({ code: "conflict" });
  expect(await library.list({ binding })).toContainEqual(expect.objectContaining({ id, version: "", description: expect.stringContaining("核对") }));
});

it("IN-01 本次添加的附件未完成首存，失败不能让同库其他待办失踪", async () => {
  const { api, root, binding } = await ready();
  const saved = await api.save({ binding, draft: sample() });
  const id = randomUUID();
  await writeFiles(root, { [`inbox/${id}/files/p.png`]: "中断" });
  const state = await api.list();
  expect(state.problem).toMatch(/待办/);
  expect(state.drafts.map(item => item.id)).toEqual([saved.id]);
});

it("IN-02 PUB-01 直接访问失去回执的技能也不能改公开", async () => {
  const { api, library, skill, root, binding } = await ready();
  const { id, version } = await api.save({ binding, draft: sample("skill") });
  await api.archive({ binding, id, version });
  const before = await skill(id);
  await fs.unlink(path.join(root, ".solobase/archive", id + ".json"));
  await expect(library.visibility({ binding, ref: { type: "skill", id }, version: before.version, private: false })).rejects.toMatchObject({ code: "conflict" });
  await expect(api.save({ binding, draft: { ...sample("skill"), id } })).rejects.toMatchObject({ code: "conflict" });
  const folder = path.join(root, ".solobase/claims", id);
  await fs.unlink(path.join(folder, (await fs.readdir(folder))[0]));
  await expect(skill(id)).rejects.toMatchObject({ code: "conflict" });
  expect(await library.list({ binding })).toContainEqual(expect.objectContaining({ id, version: "", private: true }));
});

it("WS-03 最近修改的待办排前，PUB-01 逐层读取私有标志", async () => {
  const { api, root, binding } = await ready();
  const first = await api.save({ binding, draft: { ...sample(), id: "11111111-1111-4111-a111-111111111111" } });
  expect(first.inherited).toBe(false);
  await writeFiles(root, { ".solobase/categories/skills/开发/交付/_index.json": '{"private":true}' });
  const next = await api.save({
    binding, draft: { ...sample("skill"), id: "22222222-2222-4222-a222-222222222222", folder: "开发/交付/打包" },
  });
  expect(next.inherited).toBe(true);
  expect((await api.list()).drafts.map(item => item.id)).toEqual([next.id, first.id]);
});

it("IN-02 缺失单项凭证只拦截相关条目，无法核对重名时不写入另一份 Skill", async () => {
  const { api, skill, root, binding } = await ready();
  const saved = await api.save({ binding, draft: sample("skill") });
  const { id, version } = saved;
  await api.archive({ binding, id, version });
  const claims = path.join(root, ".solobase/claims", id);
  const original = path.join(claims, (await fs.readdir(claims))[0]);
  const another = path.join(claims, randomUUID() + ".json");
  await fs.copyFile(original, another);
  await expect(skill(id)).rejects.toMatchObject({ code: "conflict" });
  await fs.unlink(another);
  await fs.unlink(original);
  await expect(api.archive({ binding, id, version })).rejects.toMatchObject({ code: "conflict" });
  const next = await api.save({ binding, draft: sample("skill") });
  await expect(api.archive({ binding, id: next.id, version: next.version })).rejects.toMatchObject({ code: "conflict" });
  expect((await api.list()).drafts.map(item => item.id)).toEqual([next.id]);
});

it("RES-08 应用内删除来源后，原路径即使重建同一份内容也不能接回旧身份", async () => {
  const root = await makeVault({ "docs/文章/原文.md": "待整理\n\n1. 校对", "docs/文章/其他.md": "无关" });
  const bin = await tempDir("trash");
  const core = await createCore({
    mode: "test", logger: silentLogger, vaultPath: root, dataDir: await tempDir("delete"),
    platform: { trash: file => fs.rename(file, path.join(bin, path.basename(file))) },
  });
  opened.push(core);
  const { workspace, vault } = core;
  const { binding } = await workspace.list();
  await workspace.enable({ binding, confirmed: true });
  const original = await vault.readDoc("文章/原文.md");
  const draft = await workspace.extract({ binding, path: original.path, version: original.version });
  const saved = await workspace.save({ binding, draft });
  const key = { binding, id: saved.id };
  await vault.renameDoc("文章/其他.md", "无关");
  expect((await workspace.draft(key)).source?.path).toBe(original.path);
  await vault.trashDoc(original.path);
  await fs.copyFile(path.join(bin, "原文.md"), path.join(root, "docs", original.path));
  expect((await workspace.draft(key)).source?.path).toBe("");
  await vault.renameDoc("文章/无关.md", "新标题");
  expect((await workspace.draft(key)).source?.id).toBe(saved.source?.id);
});

it("IN-01 附件暂存准备期间外部改写版本，不得用最新字节覆盖外部输入", async () => {
  const {root,api,binding} = await ready();
  const draft = sample("skill");
  const saved = await api.save({binding,draft});
  const key = "inbox/" + draft.id + "/draft.json";
  const file = path.join(root,key);
  const read = WorkspaceFiles.prototype.bytes;
  let reads = 0;
  const spy = vi.spyOn(WorkspaceFiles.prototype,"bytes").mockImplementation(async function(this:WorkspaceFiles,name) {
    if (name === key && ++reads === 2) {
      const current = JSON.parse(await fs.readFile(file,"utf8"));
      current.input.title = "另一个客户端";
      await fs.writeFile(file,JSON.stringify(current));
    }
    return read.call(this,name);
  });
  const attachment = { path:"说明.txt",purpose:"附录",base64:"YQ==" };
  try {
    await expect(api.save({binding,draft,version:saved.version,attachment})).rejects.toMatchObject({code:"conflict"});
  } finally { spy.mockRestore(); }
  const current = await api.draft({binding,id:draft.id});
  expect(current).toMatchObject({title:"另一个客户端",files:[]});
  const retried = await api.save({binding,draft,version:current.version,attachment});
  expect(retried.files[0].path).toBe("说明.txt");
});
