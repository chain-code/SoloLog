import { expect, it, vi } from "vitest";
import type { FolderImpact } from "@sololog/core/contract";
import { createResourceFolder, popup, folderMenu, folderSections, followFolder, removalProblem } from "../../src/renderer/shell/folderActions.ts";

const { pick, create, refresh, expanded } = vi.hoisted(() => ({
  pick:vi.fn(), create:vi.fn(), refresh:vi.fn(), expanded:new Set<string>(),
}));
vi.mock("../../src/renderer/api/index.ts", () => ({ api:{
  menu:{ popup:{ mutate:pick } }, library:{createFolder:{mutate:create}},
} }));
vi.mock("../../src/renderer/stores/resources.ts", () => ({
  useResourcesStore: () => ({ binding:"库", reading:{expanded}, refresh }),
}));

it("WS-07 菜单关闭不执行，目录新建后展开各级", async () => {
  pick.mockRejectedValueOnce(new Error("已关闭"));
  expect(await popup(folderMenu(false))).toBeNull();
  await createResourceFolder("tool","甲/乙","丙");
  expect(create).toHaveBeenCalledWith({binding:"库",type:"tool",parent:"甲/乙",name:"丙"});
  expect([...expanded]).toEqual(["/甲","/甲/乙"]);
  expanded.clear();
  await createResourceFolder("tool","","丙");
  expect([...expanded]).toEqual([]);
  expect(refresh).toHaveBeenCalledTimes(2);
});

it("WS-07 目录共用四个动作，文库保留文章和属性入口", () => {
  const labels = (docs:boolean) => folderMenu(docs).filter(row => !row.separator).map(row => row.label);
  expect(labels(false)).toEqual(["新建子目录…","重命名…","移动到…","删除…"]);
  expect(labels(true)).toEqual(["新建文章…","新建子目录…","重命名…","移动到…","属性…","删除…"]);
});

it("WS-07 目录移动选择器保留空目录和子目录原路径，条目不是目标", () => {
  const [node] = folderSections([{ id:"/甲", title:"甲", children:[
    { id:"/甲/乙", title:"乙", children:[] },
    { id:"abc", title:"正文" },
  ] }]);
  expect(node).toEqual({ type:"section",key:"/甲",title:"甲",path:"甲",children:[
    { type:"section",key:"/甲/乙",title:"乙",path:"甲/乙",children:[] },
  ] });
});

it("WS-07 L-11 保留移到上级时跟随原相对层级，包括提升到根层", () => {
  expect(followFolder("甲/乙/文档.md","甲/乙","甲")).toBe("甲/文档.md");
  expect(followFolder("甲/乙/丙","甲","")).toBe("乙/丙");
  expect(followFolder("甲","甲","")).toBe("");
  expect(followFolder("甲","甲","乙/丙")).toBe("乙/丙");
  expect(followFolder("甲乙","甲","乙")).toBe("甲乙");
});

it("RES-09 目录两种删除保护分别判断，外部运行依赖只阻止整组删除", () => {
  const impact:FolderImpact={ version:"v",resources:1,folders:0,hasContent:true,items:[
    { title:"工具",links:[],installations:[],public:null,blocked:true },
  ]};
  expect(removalProblem(impact,"keep")).toBeFalsy();
  expect(removalProblem(impact,"delete")).toContain("运行依赖");
  impact.keepProblem="目标已有同名";
  impact.items[0]!.blocked=false;
  expect(removalProblem(impact,"keep")).toBe("目标已有同名");
  expect(removalProblem(impact,"delete")).toBeFalsy();
});
