import { type TreeNode, ABOUT_PATH, LEGACY_BOOKMARKS_PATH } from "@sololog/core/contract";
import { effectScope, nextTick, reactive } from "vue";
import { expect, test, vi } from "vitest";
import { useLibraryPages, openResourceLink } from "../../src/renderer/shell/useLibraryPages.ts";

const { read, create, error, external } = vi.hoisted(() => ({
  read: vi.fn(), create: vi.fn(), error: vi.fn(), external: vi.fn(),
}));
const vault = reactive({ tree: [] as TreeNode[], loadTree: vi.fn(), treeError: "重读失败" });
const docs = reactive({ doc: null as null | { kind:string; path:string } });
vi.mock("../../src/renderer/stores/doc.ts", () => ({ useDocStore: () => docs }));
vi.mock("../../src/renderer/stores/ui.ts", () => ({ useUiStore: () => ({ error }) }));
vi.mock("../../src/renderer/stores/vault.ts", () => ({ useVaultStore: () => vault }));
vi.mock("../../src/renderer/api/index.ts", () => ({
  api: { doc: { read: { query: read } }, section: { create: { mutate: create } }, shell: { openExternal: {mutate:external} } },
  messageOf: (e: Error) => e.message,
}));

function section(key: string, indexPath: string): TreeNode {
  return { type: "section", key, path:key, title:key, indexPath };
}
test("RES-06 首篇与最近文章，独立页不依赖旧 special 标记", async () => {
  const scope = effectScope();
  const pages = scope.run(useLibraryPages)!;
  expect(pages.destination("")).toBeUndefined();
  expect(pages.destination(ABOUT_PATH)).toEqual({name:"about"});
  expect(pages.destination(LEGACY_BOOKMARKS_PATH)).toEqual({name:"bookmarks"});
  expect(pages.destination("a.md")).toBeUndefined();
  expect(pages.hasAbout.value).toBe(false);
  vault.loadTree.mockImplementationOnce(() => {
    vault.tree = [section("about",ABOUT_PATH), ...["a.md", "b.md"].map(key => ({type:"article" as const, path:key, title:key, key}))];
    return true;
  });
  await pages.startAbout();
  expect(create).toHaveBeenCalledWith({parent:"", name:"about"});
  expect(pages.hasAbout.value).toBe(true);
  expect(vault.loadTree).toHaveBeenCalledWith(true);
  expect(error).not.toHaveBeenCalled();
  expect(pages.destination("")).toEqual({ name:"docs", query: {doc:"a.md"} });
  docs.doc = {kind:"article", path:"b.md"};
  await nextTick();
  expect(pages.preferred()).toBe("b.md");
  docs.doc = {kind:"section", path:ABOUT_PATH};
  await nextTick();
  expect(pages.preferred()).toBe("b.md");
  docs.doc = null;
  await nextTick();
  expect(pages.preferred()).toBe("b.md");
  vault.tree = vault.tree.slice(0,2);
  expect(pages.preferred()).toBe("a.md");
  vault.loadTree.mockResolvedValueOnce(false);
  await pages.startAbout();
  expect(error).toHaveBeenCalledWith("重读失败");
  create.mockRejectedValueOnce(new Error("目录重名"));
  await pages.startAbout();
  expect(error).toHaveBeenCalledWith("目录重名");
  scope.stop();
});

test("RES-07 阅读链接从正式收藏读，切换时不再读取或投影旧页", async () => {
  const scope = effectScope();
  vault.tree = [section("开源项目收藏",LEGACY_BOOKMARKS_PATH)];
  const pages = scope.run(useLibraryPages)!;
  await nextTick();
  expect(pages.destination(LEGACY_BOOKMARKS_PATH)).toEqual({name:"bookmarks"});
  vault.tree = [];
  await nextTick();
  expect(read).not.toHaveBeenCalled();
  expect(external).not.toHaveBeenCalled();
  scope.stop();
});

test("RES-07 仅点击外链才由系统打开，失败时提示", async () => {
  const url = "https://example.org/read";
  external.mockRejectedValueOnce(new Error("打开失败"));
  await openResourceLink(url);
  expect(external).toHaveBeenCalledWith({url});
  expect(error).toHaveBeenCalledWith("打开失败");
});
