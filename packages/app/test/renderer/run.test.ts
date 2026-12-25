import type { ResourceDetail, RunSource, RunView } from "@sololog/core/contract";
import { expect, it, vi, beforeEach } from "vitest";
import { useRun } from "../../src/renderer/components/runs/useRun.ts";
import { newDraft } from "../../src/renderer/stores/workspace.ts";

const ipc = vi.hoisted(() => ({
  pending: { query: vi.fn() }, prepare: { mutate: vi.fn() }, step: { mutate: vi.fn() },
  cancel: { mutate: vi.fn() }, resolve: { mutate: vi.fn() }, reveal: { mutate: vi.fn() },
  review: { mutate: vi.fn() }, append: { mutate: vi.fn() }, save: { mutate: vi.fn() },
  onEvent: { subscribe: vi.fn() },
}));
vi.mock("../../src/renderer/api/index.ts", () => ({
  api: { runs: ipc }, messageOf: (error: Error) => error.message,
}));
vi.mock("../../src/renderer/components/confirm.ts", () => ({ confirmDanger: vi.fn() }));

const source: RunSource = { id: "a", type: "agent", title: "核对", version: "1" };
const doc: RunSource = { id: "b", type: "article", title: "记录", version: "3" };
const file: ResourceDetail = { ...source, draft: newDraft("agent"), folder: "", description: "", path: "agents/a", private: false,
  inherited: false, files: [], fileNames: [], missing: [], dependencies: [] };
const step = { executor: source, action: "检查", expected: "摘要", permissions: [] };
const plan: RunView = {
  token: "session", source, references: [doc], input: "复核文稿", dependencies: [], effects: [], blocked: [],
  steps: [step], files: [], index: 0, state: "ready",
};
const session = { binding: "vault", token: "session" };
const done = { ...plan, index: 1, state: "done", result: "结论" };
const unsubscribe = vi.fn();

beforeEach(() => {
  vi.resetAllMocks();
  ipc.onEvent.subscribe.mockReturnValue({ unsubscribe });
  ipc.prepare.mutate.mockResolvedValue(plan);
  ipc.pending.query.mockResolvedValue(null);
});

it("RUN-05 Agent 示例可修改，未预览关闭仍保留本轮问题", async () => {
  const draft = newDraft("agent");
  draft.agent!.example = "请复核材料";
  const run = useRun("vault", { ...file, draft });
  await run.open();
  expect(run.input).toBe("请复核材料");
  run.input = "补一份摘要";
  await run.close();
  await run.open();
  expect(run.input).toBe("补一份摘要");
  expect(draft.agent!.example).toBe("请复核材料");
  expect(ipc.cancel.mutate).not.toHaveBeenCalled();
});

it("RUN-01 RUN-04 预览只引用指定文章，取消保留输入且不请求执行", async () => {
  const run = useRun("vault", file);
  expect(run.visible).toBe(false);
  expect(run.running).toBe(false);
  await run.open();
  expect(ipc.pending.query).toHaveBeenCalledWith({ binding: "vault", ref: { id: "a", type: "agent" } });
  expect(run.visible).toBe(true);
  run.input = plan.input;
  run.reference = doc;
  await run.prepare();
  expect(ipc.prepare.mutate).toHaveBeenCalledWith({
    binding: "vault", ref: { id: "a", type: "agent" }, version: "1", input: plan.input, references: [{ type: "article", id: "b" }],
  });
  expect(run.view).toEqual(plan);
  expect(run.text).toBe(plan.input);
  await run.close();
  expect(ipc.cancel.mutate).toHaveBeenCalledWith(session);
  expect(run.visible).toBe(false);
  await run.open();
  expect(run.input).toBe(plan.input);
  expect(run.reference).toMatchObject({ id: "b" });
  expect(run.view).toBeNull();
  expect(ipc.step.mutate).not.toHaveBeenCalled();
});

it("RUN-03 文件从预览定位，网址未确认前不开外链，切换输入后不沿用旧凭证", async () => {
  const run = useRun("vault", { ...file, type: "tool", draft: newDraft("tool") });
  await run.open();
  expect(ipc.prepare.mutate).toHaveBeenCalledWith(expect.objectContaining({ references: [], input: "" }));
  await run.reveal("bin/app.exe");
  expect(ipc.reveal.mutate).toHaveBeenCalledWith({ ...session, path: "bin/app.exe" });
  expect(ipc.step.mutate).not.toHaveBeenCalled();
  await run.adjust();
  expect(run.view).toBeNull();
  expect(run.visible).toBe(true);
});

it("RUN-06 交接值只随本次发给下一步，重复点击不并发，进度在步骤结束后退订", async () => {
  const run = useRun("vault", file);
  await run.open();
  await run.prepare();
  let finish!: (view: RunView) => void;
  ipc.step.mutate.mockImplementation(() => new Promise<RunView>(resolve => { finish = resolve; }));
  const first = run.advance();
  expect(run.busy).toBe(true);
  await run.advance();
  expect(ipc.step.mutate).toHaveBeenCalledTimes(1);
  expect(ipc.step.mutate).toHaveBeenCalledWith({ ...session, confirmed: true, input: plan.input, step: 0 });
  expect(ipc.onEvent.subscribe.mock.calls[0]?.[0]).toEqual({ token: "session" });
  ipc.onEvent.subscribe.mock.calls[0]?.[1].onData({ token: "session", index: 0, message: "整理中" });
  expect(run.progress).toBe("整理中");
  finish({ ...plan, index: 1, steps: [{ ...step, output: "初稿" }, { ...step, executor: null }] });
  await first;
  expect(unsubscribe).toHaveBeenCalledOnce();
  expect(run.progress).toBe("");
  expect(run.busy).toBe(false);
  expect(run.text).toBe("初稿");
  run.text = "本人修订";
  ipc.step.mutate.mockResolvedValue(done);
  await run.advance();
  expect(ipc.step.mutate).toHaveBeenLastCalledWith({ ...session, confirmed: true, input: "本人修订", step: 1 });
  expect(run.view?.result).toBe("结论");
});

it("RUN-06 中断后不重放，未知结果核对生效才传递输出，已执行的步骤关闭后保留", async () => {
  const prior = { ...plan, index: 1, state: "unknown", unknown: "step", steps: [step, step] };
  ipc.pending.query.mockResolvedValue(prior);
  ipc.resolve.mutate.mockResolvedValue(done);
  const run = useRun("vault", file);
  await run.open();
  expect(run.input).toBe(plan.input);
  expect(run.reference).toMatchObject({ id: "b" });
  expect(run.text).toBe("");
  await run.close();
  expect(ipc.cancel.mutate).not.toHaveBeenCalled();
  await run.open();
  run.text = "实际输出";
  await run.resolve(true);
  expect(ipc.resolve.mutate).toHaveBeenCalledWith({ ...session, step: 1, confirmed: true, applied: true, output: "实际输出" });
  expect(run.view?.state).toBe("done");
  expect(ipc.step.mutate).not.toHaveBeenCalled();
  await run.close();
  expect(ipc.cancel.mutate).toHaveBeenCalledWith(session);
});

it("RUN-06 核实未生效不擅自重试，失败时保留修订的交接内容", async () => {
  ipc.pending.query.mockResolvedValue({ ...plan, state: "unknown", unknown: "step" });
  ipc.resolve.mutate.mockResolvedValue({ ...plan, state: "failed", error: "失败", steps: [{ ...step, input: "修订" }] });
  const run = useRun("vault", file);
  await run.open();
  run.text = "未核定";
  await run.resolve(false);
  expect(ipc.resolve.mutate).toHaveBeenCalledWith({ ...session, step: 0, confirmed: true, applied: false, output: "" });
  expect(run.text).toBe("修订");
  expect(ipc.step.mutate).not.toHaveBeenCalled();
});

it("RUN-02 RUN-05 追加前核对目标内容，目标变化清除旧确认但保留结果，存入后记录待办", async () => {
  ipc.pending.query.mockResolvedValue({ ...done });
  const run = useRun("vault", file);
  await run.open();
  const review = { target: doc, text: "追加的正文", ticket: "ticket" };
  ipc.review.mutate.mockResolvedValue(review);
  await run.review(doc);
  expect(ipc.review.mutate).toHaveBeenCalledWith({ ...session, ref: { type: "article", id: "b" } });
  expect(run.appendix).toEqual(review);
  expect(ipc.append.mutate).not.toHaveBeenCalled();
  ipc.append.mutate.mockRejectedValueOnce(new Error("目标版本变化"));
  await run.append();
  expect(run.error).toBe("目标版本变化");
  expect(run.appendix).toBeNull();
  expect(run.view?.result).toBe("结论");
  await run.review(doc);
  expect(run.error).toBe("");
  await run.append();
  expect(ipc.append.mutate).toHaveBeenCalledWith({ ...session, confirmed: true, ticket: "ticket" });
  expect(run.view?.appended).toBe(true);
  ipc.save.mutate.mockResolvedValue({ id: "draft" });
  await run.save();
  expect(ipc.save.mutate).toHaveBeenCalledWith(session);
  expect(run.view?.saved).toBe("draft");
});

it("RUN-01 取消进行中的模型步骤等待回执，重启后未执行的新输入不误当成已生效", async () => {
  const run = useRun("vault", file);
  await run.prepare();
  let fail!: (error: Error) => void;
  ipc.step.mutate.mockImplementation(() => new Promise((_resolve, reject) => { fail = reject; }));
  const pending = run.advance();
  expect(run.running).toBe(true);
  await run.stop();
  expect(run.running).toBe(false);
  expect(ipc.cancel.mutate).toHaveBeenCalledWith(session);
  fail(new Error("已中止"));
  await pending;
  expect(run.error).toBe("已中止");
  expect(run.running).toBe(false);
  expect(run.view).toBeNull();
  expect(run.input).toBe(plan.input);
});

it("RUN-02 结果未知必须经核实，回执未清前不自动再投", async () => {
  ipc.pending.query.mockResolvedValueOnce(done).mockResolvedValueOnce({ ...done, state: "unknown", unknown: "save" });
  ipc.save.mutate.mockRejectedValue(new Error("连接中断"));
  const run = useRun("vault", file);
  await run.open();
  await run.save();
  expect(run.view?.unknown).toBe("save");
  await run.close();
  expect(ipc.cancel.mutate).not.toHaveBeenCalled();
  expect(ipc.save.mutate).toHaveBeenCalledOnce();
});

it("RUN-01 网址已交给浏览器后不能当作未执行，等实际回执", async () => {
  const run = useRun("vault", file);
  await run.prepare();
  let finish!: (view: RunView) => void;
  ipc.step.mutate.mockImplementation(() => new Promise<RunView>(resolve => { finish = resolve; }));
  const pending = run.advance();
  ipc.cancel.mutate.mockRejectedValue(new Error("请先核实"));
  await run.stop();
  expect(run.error).toBe("请先核实");
  expect(run.busy).toBe(true);
  finish({ ...plan, state: "unknown", unknown: "step" });
  await pending;
  expect(run.view?.state).toBe("unknown");
  await run.close();
  expect(ipc.cancel.mutate).toHaveBeenCalledOnce();
});

it("RUN-06 关闭步骤不重复执行，下次仍能中止本轮再改输入", async () => {
  const run = useRun("vault", file);
  ipc.pending.query.mockResolvedValue({ ...plan, index: 1, steps: [{ ...step, output: "草稿" }, step] });
  await run.open();
  expect(run.text).toBe("草稿");
  await run.close();
  expect(ipc.cancel.mutate).not.toHaveBeenCalled();
  await run.open();
  await run.adjust();
  expect(ipc.cancel.mutate).toHaveBeenCalledWith(session);
  expect(run.view).toBeNull();
  expect(run.input).toBe(plan.input);
});

it("RUN-02 无引用的结果投递失败且未取到回执，仍可查看原结果", async () => {
  const run = useRun("vault", file);
  ipc.pending.query.mockResolvedValueOnce({ ...done, references: [] });
  await run.open();
  expect(run.reference).toBeNull();
  ipc.save.mutate.mockRejectedValue(new Error("保存失败"));
  await run.save();
  expect(run.error).toBe("保存失败");
  expect(run.view?.result).toBe("结论");
  expect(run.view?.saved).toBeUndefined();
});
