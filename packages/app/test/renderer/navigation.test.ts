import { createPinia, setActivePinia } from "pinia";
import { afterEach, expect, it, vi } from "vitest";
import { createApp } from "vue";
import { router } from "../../src/renderer/router.ts";
import { useNavigation } from "../../src/renderer/shell/navigation.ts";
import { useVaultStore } from "../../src/renderer/stores/vault.ts";

vi.mock("vue-router", async (original) => {
  const vueRouter = await original<typeof import("vue-router")>();
  return { ...vueRouter, createWebHashHistory: vueRouter.createMemoryHistory };
});

const api = vi.hoisted(() => ({ tree: vi.fn(), reread: vi.fn() }));
vi.mock("../../src/renderer/api/index.ts", () => ({
  api: { vault: { tree: { query: api.tree }, reread: { mutate: api.reread } } },
  messageOf: (error: Error) => error.message,
}));

afterEach(() => vi.unstubAllGlobals());

it("WS-02 R-9 shell 旧文章地址与锚点、六库入口和资料首页分开", async () => {
  const app = createApp({}).use(router);
  const nav = app.runWithContext(useNavigation);
  vi.stubGlobal("window", { history: { state: { back: null, forward: null } } });
  await nav.openDoc("资料/正文.md", "第 1 节");
  expect(nav.library.value?.key).toBe("docs");
  expect(nav.currentPath.value).toBe("资料/正文.md");
  expect(nav.currentAnchor.value).toBe("第 1 节");
  expect(nav.canGoBack.value).toBe(false);
  expect(nav.canGoForward.value).toBe(false);
  await nav.setAnchor("第 2 节");
  expect(router.currentRoute.value.query).toEqual({ doc: "资料/正文.md", anchor: "第 2 节" });
  await nav.openPage("about");
  expect(nav.inAbout.value).toBe(true);
  await nav.openResource({type:"bookmark",id:"reading"});
  expect(nav.inAbout.value).toBe(false);
  expect(nav.library.value?.key).toBe("bookmarks");
  expect(router.currentRoute.value.query).toEqual({bookmark:"reading"});
  await nav.openPage("bookmarks");
  expect(router.currentRoute.value.query).toEqual({});
  await nav.openProject("local");
  expect(nav.projectId.value).toBe("local");
  expect(nav.inProjects.value).toBe(true);
  await nav.openPage("home");
  expect(nav.projectId.value).toBe("");
  expect(nav.inProjects.value).toBe(false);
  expect(nav.library.value).toBeUndefined();
  for (const key of ["docs", "bookmarks", "tools", "skills", "agents", "workflows"] as const) {
    await nav.openPage(key);
    expect(nav.library.value?.key).toBe(key);
    expect([nav.currentPath.value, nav.currentAnchor.value]).toEqual(["", ""]);
  }
  await nav.replaceDoc("");
  expect(router.currentRoute.value.fullPath).toBe("/");
  await nav.openDraft("d");
  expect(nav.inInbox.value).toBe(true);
  expect(router.currentRoute.value.fullPath).toBe("/inbox?draft=d");
  await nav.openResource({ type: "skill", id: "s" });
  expect(nav.inInbox.value).toBe(false);
  expect(router.currentRoute.value.fullPath).toBe("/skills?skill=s");
  await nav.openResource({ type:"workflow", id:"f" });
  expect(router.currentRoute.value.fullPath).toBe("/workflows?workflow=f");
  await nav.openResource({ type:"article", id:"article-id", path:"a.md" });
  expect(router.currentRoute.value.fullPath).toBe("/?doc=a.md");
  nav.back();
  await vi.waitFor(() => expect(router.currentRoute.value.fullPath).toBe("/workflows?workflow=f"));
  nav.forward();
  await vi.waitFor(() => expect(router.currentRoute.value.fullPath).toBe("/?doc=a.md"));
});

it("WS-06 local 重新加载知识库和重新读取全库各走自己的入口，重读失败保留原树并说明原因", async () => {
  setActivePinia(createPinia());
  const vault = useVaultStore();
  api.tree.mockResolvedValueOnce([]);
  expect(await vault.loadTree(true)).toBe(true);
  expect(api.tree).toHaveBeenCalledWith({ refresh: true });
  expect(api.reread).not.toHaveBeenCalled();
  const tree = [{ key: "article:a.md", type: "article", path: "a.md", title: "新文章" }];
  api.reread.mockResolvedValueOnce(tree);
  expect(await vault.loadTree("all")).toBe(true);
  expect(vault.articles[0]?.title).toBe("新文章");
  api.reread.mockRejectedValueOnce(new Error("目录不可访问"));
  expect(await vault.loadTree("all")).toBe(false);
  expect(vault.tree).toEqual(tree);
  expect(vault.treeError).toBe("目录不可访问");
});
