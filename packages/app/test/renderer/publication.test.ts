import { LIBRARIES, type PublishReview } from "@sololog/core/contract";
import { createPinia } from "pinia";
import { beforeEach, expect, it, vi } from "vitest";
import { usePublication } from "../../src/renderer/features/jobs/usePublication.ts";
import { useJobsStore } from "../../src/renderer/stores/jobs.ts";

const ipc = vi.hoisted(() => ({
  review: { mutate: vi.fn() }, start: { mutate: vi.fn() }, counts: { query: vi.fn() }, confirm: vi.fn(), saveResource: vi.fn(),
  workspace: { flush: vi.fn() }, docs: { saveNow: vi.fn(), dirty: false, status: "saved" }, resources: { editing: false },
}));
vi.mock("../../src/renderer/api/index.ts", () => ({ api: { publish: ipc, jobs: ipc } }));
vi.mock("../../src/renderer/components/confirm.ts", () => ({ confirmDanger: ipc.confirm }));
vi.mock("../../src/renderer/stores/workspace.ts", () => ({ useWorkspaceStore: () => ipc.workspace }));
vi.mock("../../src/renderer/stores/doc.ts", () => ({ useDocStore: () => ipc.docs }));
vi.mock("../../src/renderer/stores/resources.ts", () => ({ useResourcesStore: () => ipc.resources }));

const all = LIBRARIES.map(row => row.key);
const plan: PublishReview = {
  ticket: "review", binding: "root", selected: ["skills"], target: "local", branch: "main", command: "hugo",
  theme: "Hextra", appearance: false, fullReview: false, items: [], reused: [], withdrawn: [], stale: [], previous: [],
  notice: "", counts: [{ library: "skills", visible: 1, excluded: 2, reasons: ["私有"] }],
};
const approval = { ticket: "review", binding: "root", confirmed: true };
const create = () => usePublication("root", ipc.saveResource);

beforeEach(() => {
  vi.resetAllMocks();
  ipc.workspace.flush.mockResolvedValue(true);
  ipc.docs.status = "saved";
  ipc.docs.dirty = false;
  ipc.resources.editing = false;
  ipc.counts.query.mockResolvedValue([]);
  ipc.review.mutate.mockResolvedValue(plan);
});

it("PUB-02 六栏默认选中，核对以保存后的数量为准，开始时只确认本批一次", async () => {
  const scope = create();
  await scope.load();
  expect(ipc.counts.query).toHaveBeenCalledWith({ binding: "root" });
  expect(scope.selected).toEqual(all);
  expect(scope.counts).toEqual([]);
  expect(scope.label).toBe("开始发布");
  scope.selected = ["skills"];
  ipc.resources.editing = true;
  ipc.saveResource.mockImplementation(() => { ipc.resources.editing = false; });
  expect(await scope.advance(true)).toBeUndefined();
  expect(ipc.saveResource).toHaveBeenCalledBefore(ipc.review.mutate);
  expect(ipc.docs.saveNow).toHaveBeenCalledBefore(ipc.review.mutate);
  expect(ipc.workspace.flush).toHaveBeenCalledBefore(ipc.review.mutate);
  expect(ipc.review.mutate).toHaveBeenCalledWith({ binding: "root", selected: ["skills"] });
  expect(scope.counts).toEqual(plan.counts);
  expect(scope.review).toEqual(plan);
  expect(scope.label).toBe("开始发布");
  expect(await scope.advance()).toStrictEqual(approval);
  expect(ipc.confirm).not.toHaveBeenCalled();
  expect(scope.review).toBeNull();
  expect(ipc.docs.saveNow).toHaveBeenCalledTimes(2);
  expect(ipc.saveResource).toHaveBeenCalledOnce();
});

it("PUB-02 收集箱未保存、正式资料未保存、正文冲突或仍有修改都阻断核对", async () => {
  const scope = create();
  ipc.workspace.flush.mockResolvedValueOnce(false);
  await expect(scope.advance()).rejects.toThrow("收集箱");
  ipc.resources.editing = true;
  await expect(scope.advance()).rejects.toThrow("正式资料");
  ipc.resources.editing = false;
  ipc.docs.status = "conflict";
  await expect(scope.advance()).rejects.toThrow("冲突");
  ipc.docs.status = "saved";
  ipc.docs.dirty = true;
  await expect(scope.advance()).rejects.toThrow("保存");
  expect(ipc.review.mutate).not.toHaveBeenCalled();
  expect(ipc.confirm).not.toHaveBeenCalled();
});

it("PUB-02 J-1 发布走现有任务，关闭面板后收到回执仍在后台继续", async () => {
  const jobs = useJobsStore(createPinia());
  jobs.openPanel("publish");
  const first = { kind: "publish", id: "a", status: "failed", startedAt: 1 };
  ipc.start.mutate.mockResolvedValueOnce(first).mockResolvedValueOnce({ ...first, id: "b", status: "running", startedAt: 2 });
  const publication = { ...approval, confirmed: true as const };
  await jobs.start("publish", undefined, publication);
  expect(ipc.start.mutate).toHaveBeenCalledWith({ kind: "publish", publication, review: undefined });
  expect(jobs.panel).toEqual({ kind: "publish", jobId: "a" });
  expect(jobs.indicator?.text).toBe("异常");
  const next = jobs.start("publish", undefined, publication);
  jobs.panel = null;
  await next;
  expect(jobs.panel).toBeNull();
  expect(jobs.jobs.b?.status).toBe("running");
  expect(jobs.indicator?.text).toBe("发布中");
});

it("PUB-02 换栏目或关闭丢弃旧审阅，迟到的核对或二次确认不能复用", async () => {
  const scope = create();
  ipc.review.mutate.mockImplementationOnce(() => {
    scope.adjust();
    return plan;
  });
  await scope.advance();
  expect(scope.review).toBeNull();
  await scope.advance();
  scope.adjust();
  expect(scope.label).toBe("开始发布");
  await scope.advance();
  ipc.docs.saveNow.mockImplementationOnce(() => scope.adjust());
  expect(await scope.advance()).toBeUndefined();
  expect(scope.review).toBeNull();
});

it("PUB-02 无基线时必须显式切换至全站更新，六栏与上版文件均可核对", async () => {
  const scope = create();
  scope.selected = ["skills"];
  const previous = ["docs/a/index.html"];
  ipc.review.mutate.mockResolvedValueOnce({ ...plan, fullReview: true, ticket: "", previous })
    .mockResolvedValueOnce({ ...plan, selected: all, previous });
  await scope.advance();
  expect(scope.label).toBe("切换至全站更新");
  expect(scope.selected).toEqual(["skills"]);
  expect(await scope.advance()).toBeUndefined();
  expect(scope.selected).toEqual(all);
  expect(ipc.review.mutate).toHaveBeenLastCalledWith({ binding: "root", selected: all, fullReview: true });
  expect(scope.label).toBe("开始发布");
  expect(scope.review?.previous).toEqual(previous);
  expect(await scope.advance()).toStrictEqual(approval);
});

it("PUB-02 重新核对时基线仍需重审就继续阻断，调整栏目后不能自动重审", async () => {
  const scope = create();
  ipc.review.mutate.mockResolvedValue({ ...plan, fullReview: true, ticket: "" });
  await scope.advance();
  await scope.advance();
  expect(scope.label).toBe("切换至全站更新");
  scope.adjust();
  scope.selected = ["docs"];
  await scope.advance();
  expect(ipc.review.mutate).toHaveBeenLastCalledWith({ binding: "root", selected: ["docs"] });
});

it("PUB-02 清理残留再次列明路径和 Git 历史，可取消，仅确认后送回原清单", async () => {
  const scope = create();
  const stale = ["旧页/index.html", "search.json"];
  ipc.review.mutate.mockResolvedValue({ ...plan, stale });
  await scope.advance();
  expect(scope.label).toBe("删除旧文件后重新发布");
  ipc.confirm.mockResolvedValueOnce(false);
  expect(await scope.advance()).toBeUndefined();
  const prompt = ipc.confirm.mock.calls[0]?.[0];
  expect(prompt).toContain(stale.join("\n"));
  expect(prompt).toContain("Git 历史");
  expect(scope.review?.stale).toEqual(stale);
  ipc.confirm.mockResolvedValueOnce(true);
  expect(await scope.advance()).toStrictEqual({ ...approval, clean: stale });
  expect(scope.review).toBeNull();
});

it("PUB-02 确认清理期间面板已关闭、重新保存时发现冲突均要重新核对", async () => {
  const scope = create();
  ipc.review.mutate.mockResolvedValue({ ...plan, stale: ["old.html"] });
  ipc.confirm.mockImplementationOnce(() => {
    scope.adjust();
    return true;
  });
  await scope.advance();
  expect(await scope.advance()).toBeUndefined();
  await scope.advance();
  ipc.docs.status = "conflict";
  await expect(scope.advance()).rejects.toThrow("冲突");
  expect(scope.review).toBeNull();
});

it("PUB-02 不需要逐项审阅，单击开始发布会自动核对并使用本次票据",async()=>{
  const scope=create();
  scope.selected=["skills"];
  expect(await scope.advance()).toStrictEqual(approval);
  expect(ipc.review.mutate).toHaveBeenCalledWith({binding:"root",selected:["skills"]});
  expect(ipc.confirm).not.toHaveBeenCalled();
  expect(scope.review).toBeNull();
});

it("PUB-02 反复检查公开范围不会触发发布，下一次点击开始发布仍可使用当前结果",async()=>{
  const scope=create();
  expect(await scope.advance(true)).toBeUndefined();
  expect(await scope.advance(true)).toBeUndefined();
  expect(await scope.advance()).toStrictEqual(approval);
});
