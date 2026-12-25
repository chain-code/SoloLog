import type { TreeNode } from "@sololog/core/contract";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { ref } from "vue";
import { askName, confirmExposure } from "../../src/renderer/components/confirm.ts";
import { type LibraryDialogs, useArticleActions, useLibraryActions } from "../../src/renderer/shell/useLibraryActions.ts";

const { confirm, prompt, move, pick, tree, focus, loadTree, flush } = vi.hoisted(() => ({
  confirm: vi.fn(), prompt: vi.fn(), move: vi.fn(), pick: vi.fn(), tree: [] as TreeNode[],
  focus: vi.fn(), loadTree: vi.fn(), flush: vi.fn(),
}));

vi.mock("element-plus", () => ({ ElMessageBox: { confirm, prompt } }));
const { trash, openDoc, expand, newArticle, newFolder, success } = vi.hoisted(() => ({
  trash:vi.fn(), openDoc:vi.fn(), expand:vi.fn(), newArticle:vi.fn(), newFolder:vi.fn(), success:vi.fn(),
}));
const { renameArticle, renameFolder } = vi.hoisted(() => ({ renameArticle: vi.fn(), renameFolder: vi.fn() }));
const { menu, impact, remove, choose, replaceDoc, error } = vi.hoisted(() => ({
  menu: vi.fn(), impact: vi.fn(), remove: vi.fn(), choose: vi.fn(), replaceDoc: vi.fn(), error:vi.fn(),
}));
vi.mock("../../src/renderer/stores/workspace.ts", () => ({ useWorkspaceStore: () => ({ list:{binding:"bound"} }) }));
vi.mock("../../src/renderer/api/index.ts", () => ({
  api: {
    doc: { rename: { mutate: renameArticle }, move: { mutate: move }, trash:{ mutate:trash }, create:{mutate:newArticle} },
    menu: {popup:{mutate:menu}},
    section: { rename: { mutate: renameFolder }, impact:{query:impact}, remove:{mutate:remove}, move: { mutate: move }, create:{mutate:newFolder} },
  }, messageOf: String,
}));
vi.mock("../../src/renderer/shell/navigation.ts", () => ({
  useNavigation: () => ({ currentPath: { value: "锁/子/正文.md" }, replaceDoc, openDoc }),
}));
vi.mock("../../src/renderer/stores/vault.ts", () => ({ useVaultStore: () => ({ tree, loadTree, expand }) }));
vi.mock("../../src/renderer/stores/doc.ts", () => ({ useDocStore: () => ({ flushBeforeLeave: flush, reset: vi.fn() }) }));
vi.mock("../../src/renderer/stores/ui.ts", () => ({ useUiStore: () => ({ success, error }) }));

const article: TreeNode = { type: "article", key: "a", title: "正文", path: "锁/子/正文.md" };
const section: TreeNode = { type: "section", key: "s", title: "子", path: "锁/子", children: [article] };
const target: TreeNode = { type: "section", key: "b", title: "目标", path: "目标" };
const root: TreeNode = { type: "section", key: "r", title: "锁", path: "锁", private: true, children: [section] };
const dialogs = { move: ref({ pick }), removal:ref({choose}), sectionProps: ref(null) } as unknown as LibraryDialogs;

beforeEach(() => {
  vi.resetAllMocks();
  vi.stubGlobal("document", { querySelector: () => ({ contains: () => true, querySelector: () => ({ focus }) }) });
  tree.splice(0, tree.length, root, target);
  pick.mockResolvedValue("目标");
  flush.mockResolvedValue(true);
  move.mockResolvedValue({ path: "目标/正文.md" });
});

afterEach(() => vi.unstubAllGlobals());

it("WS-07 从标题选择嵌套目录后逐层展开，建目录不切文档，建文章打开真实返回路径", async () => {
  const actions = useLibraryActions(dialogs);
  prompt.mockResolvedValue({ value:"标题" });
  newFolder.mockResolvedValue({ path:"锁/子/标题" });
  menu.mockResolvedValue("newSection");
  await actions.contextMenu(section);
  expect(newFolder).toHaveBeenCalledExactlyOnceWith({ parent:"锁/子",name:"标题" });
  expect(expand).toHaveBeenCalledWith(["section:锁","section:锁/子"]);
  expect(openDoc).not.toHaveBeenCalled();
  expect(success).toHaveBeenLastCalledWith("目录创建成功");
  await actions.contextMenu(null);
  expect(newFolder).toHaveBeenLastCalledWith({ parent:"",name:"标题" });
  expect(expand).toHaveBeenCalledOnce();
  newArticle.mockResolvedValue({ path:"锁/子/标题-2.md" });
  menu.mockResolvedValue("newDoc");
  prompt.mockRejectedValueOnce("cancel");
  await actions.contextMenu(section);
  expect(newArticle).not.toHaveBeenCalled();
  await actions.contextMenu(section);
  expect(newArticle).toHaveBeenCalledExactlyOnceWith({ section:"锁/子",name:"标题" });
  expect(openDoc).toHaveBeenCalledExactlyOnceWith("锁/子/标题-2.md");
  expect(loadTree).toHaveBeenCalledTimes(3);
  expect(loadTree).toHaveBeenLastCalledWith(true);
  expect(success).toHaveBeenLastCalledWith("文章创建成功");
});

it("AI-02 沿用文章删除确认，取消、保存失败或确认时版本已变化不能删除", async () => {
  const actions = useArticleActions();
  const verify = vi.fn().mockRejectedValueOnce(new Error("版本已变化"));
  confirm.mockRejectedValueOnce("cancel");
  await actions.trashDoc(article,verify);
  flush.mockResolvedValueOnce(false);
  await actions.trashDoc(article,verify);
  expect(verify).not.toHaveBeenCalled();
  await actions.trashDoc(article,verify);
  expect(verify).toHaveBeenCalledOnce();
  expect(trash).not.toHaveBeenCalled();
  await actions.trashDoc(article,verify);
  expect(trash).toHaveBeenCalledExactlyOnceWith({path:article.path});
  await actions.trashDoc({...article,path:"other.md"});
  expect(trash).toHaveBeenLastCalledWith({path:"other.md"});
});

it("PUB-01 从私有范围移出前列出新增公开范围；取消恢复原树并保留焦点保护", async () => {
  const actions = useLibraryActions(dialogs);
  confirm.mockRejectedValueOnce("cancel");
  await actions.moveDoc(article, target);
  expect(confirm).toHaveBeenCalledWith(expect.stringContaining("锁/子/正文.md"), "确认公开范围", expect.objectContaining({ confirmButtonText: "确认公开" }));
  expect(move).not.toHaveBeenCalled();
  expect(focus).toHaveBeenCalled();
  expect(loadTree).toHaveBeenCalledWith(true);
  menu.mockResolvedValue("move");
  await actions.contextMenu(article);
  expect(move).toHaveBeenCalledWith({ path: article.path, section: "目标" });
});

it("PUB-01 移动目录也要确认，仍受祖先限制时不询问", async () => {
  const actions = useLibraryActions(dialogs);
  confirm.mockRejectedValueOnce("cancel");
  menu.mockResolvedValue("move");
  await actions.contextMenu(section);
  expect(move).not.toHaveBeenCalled();
  await actions.contextMenu(section);
  expect(move).toHaveBeenCalledWith({ path: section.path, parent: "目标" });
  confirm.mockClear();
  expect(await confirmExposure(tree, section, "锁")).toBe(true);
  expect(await confirmExposure(tree, target)).toBe(true);
  expect(confirm).not.toHaveBeenCalled();
  pick.mockResolvedValueOnce(null);
  await actions.contextMenu(article);
  expect(move).toHaveBeenCalledTimes(1);
  flush.mockResolvedValue(false);
  await actions.contextMenu(article);
  await actions.contextMenu(section);
  expect(move).toHaveBeenCalledTimes(1);
});

it("L-7 名称确认保留原校验和取消", async () => {
  prompt.mockResolvedValueOnce({ value: " 新名称 " }).mockRejectedValueOnce("cancel");
  expect(await askName("名称", "文章")).toBe("新名称");
  const check = prompt.mock.calls[0][2].inputValidator;
  expect(check("目录")).toBe(true);
  expect(check("")).toBe("文件名无效");
  expect(await askName("名称", "文章")).toBeNull();
});

it("L-11 WS-07 文库保留删除先保存并核对版本，跟随当前文章", async () => {
  const actions = useLibraryActions(dialogs);
  menu.mockResolvedValue("trash");
  impact.mockResolvedValue({ version:"token" });
  remove.mockResolvedValue({folder:"锁"});
  choose.mockResolvedValue("keep");
  flush.mockResolvedValueOnce(false);
  await actions.contextMenu(section);
  expect(impact).not.toHaveBeenCalled();
  expect(menu).toHaveBeenCalledWith({items:expect.arrayContaining([{id:"props",label:"属性…"}])});
  choose.mockResolvedValueOnce(null);
  await actions.contextMenu(section);
  expect(remove).not.toHaveBeenCalled();
  remove.mockRejectedValueOnce(new Error("版本不一致"));
  await actions.contextMenu(section);
  expect(error).toHaveBeenCalledOnce();
  expect(replaceDoc).not.toHaveBeenCalled();
  await actions.contextMenu(section);
  expect(remove).toHaveBeenLastCalledWith({ binding:"bound",path:"锁/子", version:"token", action:"keep", confirmed:true });
  expect(replaceDoc).toHaveBeenCalledWith("锁/正文.md");
  expect(expand).toHaveBeenCalledWith(["section:锁"]);
  loadTree.mockClear();
  choose.mockResolvedValueOnce("delete");
  await actions.contextMenu(section);
  expect(openDoc).toHaveBeenCalledWith("");
  expect(loadTree).toHaveBeenCalledBefore(openDoc);
  expect(loadTree).toHaveBeenCalledExactlyOnceWith(true);
});

it("L-11 根目录和已卸载的确认框不触发删除",async () => {
  menu.mockResolvedValue("trash");
  await useLibraryActions(dialogs).contextMenu({...section,path:undefined});
  expect(impact).not.toHaveBeenCalled();
  impact.mockResolvedValue({version:"token"});
  await useLibraryActions({...dialogs,removal:ref(null)}).contextMenu(section);
  expect(error).not.toHaveBeenCalled();
  expect(remove).not.toHaveBeenCalled();
});

it("L-8 L-11 文章和父目录改名只跟随当前文章，取消或保存失败不改路径", async () => {
  const actions = useLibraryActions(dialogs);
  menu.mockResolvedValue("rename");
  prompt.mockResolvedValue({ value: "改名" }).mockRejectedValueOnce("cancel");
  await actions.contextMenu(article);
  expect(renameArticle).not.toHaveBeenCalled();
  flush.mockResolvedValueOnce(false);
  await actions.contextMenu(section);
  expect(renameFolder).not.toHaveBeenCalled();
  expect(replaceDoc).not.toHaveBeenCalled();

  renameArticle.mockResolvedValue({ path: "锁/子/改名.md" });
  await actions.contextMenu(article);
  expect(renameArticle).toHaveBeenCalledExactlyOnceWith({ path: article.path, name: "改名" });
  expect(replaceDoc).toHaveBeenCalledWith("锁/子/改名.md");
  renameFolder.mockResolvedValue({ path: "锁/改名" });
  await actions.contextMenu(section);
  expect(renameFolder).toHaveBeenCalledExactlyOnceWith({ path: section.path, name: "改名" });
  expect(replaceDoc).toHaveBeenLastCalledWith("锁/改名/正文.md");
  await actions.contextMenu(target);
  expect(replaceDoc).toHaveBeenCalledTimes(2);
});

it("L-9 移动到原位置只恢复目录树，移动其他文章不切换当前文章", async () => {
  const actions = useLibraryActions(dialogs);
  move.mockResolvedValueOnce({ path: article.path });
  await actions.moveDoc(article, section);
  expect(loadTree).toHaveBeenCalledOnce();
  expect(success).not.toHaveBeenCalled();
  await actions.moveDoc({ ...article, path: "其他.md" }, target);
  expect(move).toHaveBeenLastCalledWith({ path: "其他.md", section: target.path });
  expect(replaceDoc).not.toHaveBeenCalled();
});
