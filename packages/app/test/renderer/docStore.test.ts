import type { Doc } from "@sololog/core/contract";
import { createPinia, setActivePinia } from "pinia";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { AUTOSAVE_MS, LEAVE_MESSAGE, SAVED_MS, useDocStore } from "../../src/renderer/stores/doc.ts";
import { useUiStore } from "../../src/renderer/stores/ui.ts";

/** 主进程的命令换成假的：读文章按路径给一篇，保存记下存的是哪篇、带的哪个版本号；确认框换成假的 */
const mocks = vi.hoisted(() => ({
  read: vi.fn(),
  save: vi.fn(),
  confirm: vi.fn(),
}));

vi.mock("../../src/renderer/api/index.ts", () => ({
  api: {
    doc: { read: { query: mocks.read }, save: { mutate: mocks.save } },
    state: { opened: { mutate: async () => undefined } },
  },
  messageOf: (error: unknown, fallback = "操作失败") => (error instanceof Error ? error.message : fallback),
  errorCode: (error: unknown) => (error as { code?: string } | undefined)?.code,
}));

vi.mock("../../src/renderer/components/confirm.ts", () => ({ confirmDanger: mocks.confirm }));

function docOf(path: string, version = `${path}-v0`): Doc {
  return { path, kind: "article", title: path, body: `${path} 的正文`, version, props: {} } as unknown as Doc;
}

/** 一次慢的写：调 release 才写完 */
function slow<T>() {
  let release: (value: T) => void = () => undefined;
  let fail: (error: unknown) => void = () => undefined;
  const task = () =>
    new Promise<T>((resolve, reject) => {
      release = resolve;
      fail = reject;
    });
  return { task, release: (value: T) => release(value), fail: (error: unknown) => fail(error) };
}

/** 版本号对不上（E-6） */
const CONFLICT = Object.assign(new Error("版本号对不上"), { code: "conflict" });

beforeEach(() => {
  setActivePinia(createPinia());
  mocks.read.mockReset().mockImplementation(async ({ path }: { path: string }) => docOf(path));
  let count = 0;
  mocks.save.mockReset().mockImplementation(async () => ({ version: `saved-${++count}` }));
  mocks.confirm.mockReset().mockResolvedValue(false);
});

afterEach(() => {
  vi.useRealTimers();
});

it("WS-02 离开文库后迟到的读取结果不能复活旧文章", async () => {
  const docs = useDocStore();
  const pending = slow<Doc>();
  mocks.read.mockReturnValueOnce(pending.task);
  const loading = docs.open("a.md");
  docs.close();
  expect(docs.loading).toBe(false);
  pending.release(docOf("a.md"));
  expect(await loading).toBe(false);
  expect(docs.doc).toBeNull();
});

describe("E-3、E-7 当前文章的保存和改属性排成一队（docs/architecture.md 3.3 节）", () => {
  it("E-7 改属性还没写完就按 Ctrl+S：保存排在后面，用改属性写完后的版本号", async () => {
    const docs = useDocStore();
    await docs.open("a.md");
    docs.setDraft("改过的正文");
    const props = slow<{ version: string }>();
    const writing = docs.writeProps("a.md", props.task, { title: "新标题" }, "新标题");
    const saving = docs.save();
    await Promise.resolve();
    props.release({ version: "a-v1" });
    await writing;
    await saving;
    expect(mocks.save).toHaveBeenCalledWith({ path: "a.md", body: "改过的正文", version: "a-v1" });
    expect(docs.doc?.title).toBe("新标题");
    expect(docs.status).toBe("saved");
  });

  it("E-3 保存排在一次慢的改属性后面、这期间换了文章：不会存到新打开的那篇上", async () => {
    const docs = useDocStore();
    await docs.open("a.md");
    docs.setDraft("改过的 a");
    const props = slow<{ version: string }>();
    const writing = docs.writeProps("a.md", props.task, {});
    const saving = docs.save();
    await docs.open("b.md");
    props.release({ version: "a-v1" });
    await writing;
    await saving;
    expect(mocks.save).not.toHaveBeenCalled();
    // 改属性写完时文章已经换了：新打开的那篇不受影响
    expect(docs.doc).toMatchObject({ path: "b.md", version: "b.md-v0" });
    expect(docs.status).toBe("idle");
  });
});

describe("E-3 自动保存（docs/architecture.md 3.8 节）", () => {
  it("E-3 停手 1 秒存；写完显示「已保存」，2 秒后回到平时（不显示）", async () => {
    vi.useFakeTimers();
    const docs = useDocStore();
    await docs.open("a.md");
    expect(docs.status).toBe("idle");
    docs.setDraft("第一版");
    expect(docs.status).toBe("pending");
    await vi.advanceTimersByTimeAsync(AUTOSAVE_MS / 2);
    docs.setDraft("第二版");
    await vi.advanceTimersByTimeAsync(AUTOSAVE_MS - 1);
    expect(mocks.save).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    expect(mocks.save).toHaveBeenCalledTimes(1);
    expect(mocks.save).toHaveBeenCalledWith({ path: "a.md", body: "第二版", version: "a.md-v0" });
    expect(docs.status).toBe("saved");
    expect(docs.doc).toMatchObject({ body: "第二版", version: "saved-1" });
    await vi.advanceTimersByTimeAsync(SAVED_MS);
    expect(docs.status).toBe("idle");
  });

  it("E-3 正在写时又改了：等这次写完再存一次，不并发写同一篇，后一次用前一次写完的版本号", async () => {
    vi.useFakeTimers();
    const docs = useDocStore();
    await docs.open("a.md");
    let active = 0;
    let most = 0;
    const first = slow<{ version: string }>();
    mocks.save.mockImplementationOnce(async () => {
      active += 1;
      most = Math.max(most, active);
      const result = await first.task();
      active -= 1;
      return result;
    });
    docs.setDraft("第一版");
    await vi.advanceTimersByTimeAsync(AUTOSAVE_MS);
    expect(docs.status).toBe("saving");
    docs.setDraft("第二版");
    expect(docs.status).toBe("saving");
    // 停手 1 秒到了，第一次还没写完：不开第二次
    await vi.advanceTimersByTimeAsync(AUTOSAVE_MS);
    expect(mocks.save).toHaveBeenCalledTimes(1);
    first.release({ version: "v1" });
    await vi.advanceTimersByTimeAsync(0);
    expect(mocks.save).toHaveBeenCalledTimes(2);
    expect(mocks.save).toHaveBeenLastCalledWith({ path: "a.md", body: "第二版", version: "v1" });
    expect(most).toBe(1);
    expect(docs.status).toBe("saved");
  });

  it("E-3 改了又改回去：不写文件", async () => {
    vi.useFakeTimers();
    const docs = useDocStore();
    await docs.open("a.md");
    docs.setDraft("改了一下");
    docs.setDraft("a.md 的正文");
    expect(docs.status).toBe("idle");
    await vi.advanceTimersByTimeAsync(AUTOSAVE_MS * 3);
    expect(mocks.save).not.toHaveBeenCalled();
  });

  it("E-3 保存失败：状态 failed，消息写明原因、带「重试」；重试存好了消息收掉", async () => {
    const docs = useDocStore();
    const ui = useUiStore();
    await docs.open("a.md");
    mocks.save.mockRejectedValueOnce(new Error("文件被占用"));
    docs.setDraft("改过的正文");
    await docs.save();
    expect(docs.status).toBe("failed");
    expect(ui.message).toMatchObject({ tone: "error", text: "文件被占用", action: { label: "重试" } });
    expect(docs.draft).toBe("改过的正文");
    ui.message?.action?.run();
    await vi.waitFor(() => expect(docs.status).toBe("saved"));
    expect(mocks.save).toHaveBeenCalledTimes(2);
    expect(ui.message).toBeNull();
  });

  it("E-3 保存失败以后正文再变：停手 1 秒再试", async () => {
    vi.useFakeTimers();
    const docs = useDocStore();
    await docs.open("a.md");
    mocks.save.mockRejectedValueOnce(new Error("没有权限"));
    docs.setDraft("第一版");
    await vi.advanceTimersByTimeAsync(AUTOSAVE_MS);
    expect(docs.status).toBe("failed");
    docs.setDraft("第二版");
    expect(docs.status).toBe("pending");
    await vi.advanceTimersByTimeAsync(AUTOSAVE_MS);
    expect(mocks.save).toHaveBeenLastCalledWith({ path: "a.md", body: "第二版", version: "a.md-v0" });
    expect(docs.status).toBe("saved");
  });
});

describe("E-6 保存冲突", () => {
  it("E-6 版本号对不上：进 conflict、打开冲突窗口；不选就关掉时不再自动存，点「有冲突」再打开；覆盖用文件里现在的版本号", async () => {
    vi.useFakeTimers();
    const docs = useDocStore();
    await docs.open("a.md");
    mocks.read.mockImplementation(async ({ path }: { path: string }) => ({ ...docOf(path, "theirs"), body: "外面改的", title: "外面的标题" }));
    mocks.save.mockRejectedValueOnce(CONFLICT);
    docs.setDraft("我的版本");
    await vi.advanceTimersByTimeAsync(AUTOSAVE_MS);
    expect(docs.status).toBe("conflict");
    expect(docs.conflictOpen).toBe(true);
    expect(docs.conflict).toMatchObject({ body: "外面改的", version: "theirs" });

    // 不选就关掉：留在冲突里，接着改也不存
    docs.conflictOpen = false;
    docs.setDraft("我的版本，又改了");
    await vi.advanceTimersByTimeAsync(AUTOSAVE_MS * 3);
    expect(mocks.save).toHaveBeenCalledTimes(1);
    expect(docs.status).toBe("conflict");
    // Ctrl+S、工具栏的「有冲突」：重新打开冲突窗口
    await docs.save();
    expect(docs.conflictOpen).toBe(true);
    expect(mocks.save).toHaveBeenCalledTimes(1);

    await docs.overwriteWithMine();
    expect(mocks.save).toHaveBeenLastCalledWith({ path: "a.md", body: "我的版本，又改了", version: "theirs" });
    expect(docs.status).toBe("saved");
    expect(docs.conflict).toBeNull();
    expect(docs.conflictOpen).toBe(false);
    // front matter 用文件里现在的
    expect(docs.doc?.title).toBe("外面的标题");
  });

  it("E-6 放弃我的修改：载入文件里现在的内容，回到平时", async () => {
    const docs = useDocStore();
    await docs.open("a.md");
    mocks.read.mockImplementation(async ({ path }: { path: string }) => ({ ...docOf(path, "theirs"), body: "外面改的" }));
    mocks.save.mockRejectedValueOnce(CONFLICT);
    docs.setDraft("我的版本");
    await docs.save();
    expect(docs.status).toBe("conflict");
    docs.discardMine();
    expect(docs.status).toBe("idle");
    expect(docs.draft).toBe("外面改的");
    expect(docs.doc?.version).toBe("theirs");
    expect(docs.conflictOpen).toBe(false);
  });

  it("K-3 外面改了正在看的文章、这边还有没存的修改：进 conflict，不再自动存", async () => {
    vi.useFakeTimers();
    const docs = useDocStore();
    await docs.open("a.md");
    docs.setDraft("没存的修改");
    docs.markConflict(docOf("a.md", "theirs"));
    expect(docs.status).toBe("conflict");
    expect(docs.conflictOpen).toBe(true);
    await vi.advanceTimersByTimeAsync(AUTOSAVE_MS * 3);
    expect(mocks.save).not.toHaveBeenCalled();
  });
});

describe("E-4 离开前先存好（通用规则 3）", () => {
  it("E-4 停手等存的马上存，存好了才放行，不问", async () => {
    const docs = useDocStore();
    await docs.open("a.md");
    docs.setDraft("还没存");
    expect(await docs.flushBeforeLeave()).toBe(true);
    expect(mocks.save).toHaveBeenCalledWith({ path: "a.md", body: "还没存", version: "a.md-v0" });
    expect(mocks.confirm).not.toHaveBeenCalled();
  });

  it("E-4 正在写的等它写完才放行", async () => {
    const docs = useDocStore();
    await docs.open("a.md");
    const writing = slow<{ version: string }>();
    mocks.save.mockImplementationOnce(writing.task);
    docs.setDraft("正在写");
    const saving = docs.save();
    let left = false;
    const leaving = docs.flushBeforeLeave().then((value) => {
      left = value;
    });
    await Promise.resolve();
    await Promise.resolve();
    expect(left).toBe(false);
    writing.release({ version: "v1" });
    await Promise.all([saving, leaving]);
    expect(left).toBe(true);
    expect(mocks.save).toHaveBeenCalledTimes(1);
    expect(mocks.confirm).not.toHaveBeenCalled();
  });

  it("E-4 写的时候又打了字：接着存完才放行，不丢后打的字", async () => {
    const docs = useDocStore();
    await docs.open("a.md");
    const writing = slow<{ version: string }>();
    mocks.save.mockImplementationOnce(writing.task);
    docs.setDraft("先打的");
    const leaving = docs.flushBeforeLeave();
    await Promise.resolve();
    docs.setDraft("先打的，后打的");
    writing.release({ version: "v1" });
    expect(await leaving).toBe(true);
    expect(mocks.save).toHaveBeenCalledTimes(2);
    expect(mocks.save).toHaveBeenLastCalledWith({ path: "a.md", body: "先打的，后打的", version: "v1" });
    expect(docs.dirty).toBe(false);
    expect(mocks.confirm).not.toHaveBeenCalled();
  });

  it("C-1 换了内容仓库（close）：旧仓库的文章不再能存，等着的自动保存也不存", async () => {
    vi.useFakeTimers();
    const docs = useDocStore();
    await docs.open("a.md");
    docs.setDraft("等着自动保存的");
    docs.close();
    expect(docs.doc).toBeNull();
    docs.setDraft("关掉以后编辑器最后发来的");
    await vi.advanceTimersByTimeAsync(AUTOSAVE_MS * 2);
    expect(mocks.save).not.toHaveBeenCalled();
    expect(docs.status).toBe("idle");
  });

  it("E-6 覆盖没写进去（文件被占用）：还在冲突里，窗口开着、写明原因，可以再点一次", async () => {
    const docs = useDocStore();
    await docs.open("a.md");
    docs.setDraft("我的版本");
    docs.markConflict(docOf("a.md", "theirs"));
    mocks.save.mockRejectedValueOnce(Object.assign(new Error("仓库正忙"), { code: "busy" }));
    await docs.overwriteWithMine();
    expect(docs.status).toBe("conflict");
    expect(docs.conflictOpen).toBe(true);
    expect(docs.conflictError).toBe("仓库正忙");
    await docs.overwriteWithMine();
    expect(mocks.save).toHaveBeenLastCalledWith({ path: "a.md", body: "我的版本", version: "theirs" });
    expect(docs.status).toBe("saved");
    expect(docs.conflictOpen).toBe(false);
    expect(docs.conflictError).toBe("");
  });

  it("E-6、K-3 冲突没处理时文件在外面被删了：不再是冲突，接着自动保存、重新创建它", async () => {
    vi.useFakeTimers();
    const docs = useDocStore();
    const ui = useUiStore();
    await docs.open("a.md");
    docs.setDraft("我的版本");
    docs.markConflict(docOf("a.md", "theirs"));
    docs.conflictOpen = false;
    mocks.read.mockRejectedValueOnce(Object.assign(new Error("找不到"), { code: "not_found" }));
    await docs.save();
    expect(ui.message?.text).toBe("这篇文章的文件已经不在了，接着保存会重新创建它");
    expect(docs.status).toBe("pending");
    await vi.advanceTimersByTimeAsync(AUTOSAVE_MS);
    expect(mocks.save).toHaveBeenCalledWith({ path: "a.md", body: "我的版本", version: "a.md-v0" });
    expect(docs.status).toBe("saved");
  });

  it("E-3、E-4 改回了原样：保存失败的消息收掉；冲突里改回原样的，离开时没有要丢的，不问", async () => {
    const docs = useDocStore();
    const ui = useUiStore();
    await docs.open("a.md");
    mocks.save.mockRejectedValueOnce(new Error("文件被占用"));
    docs.setDraft("存不进去");
    await docs.save();
    expect(ui.message?.text).toBe("文件被占用");
    docs.setDraft("a.md 的正文");
    expect(ui.message).toBeNull();
    expect(docs.status).toBe("idle");
    docs.setDraft("又改了");
    docs.markConflict(docOf("a.md", "theirs"));
    docs.setDraft("a.md 的正文");
    expect(await docs.flushBeforeLeave()).toBe(true);
    expect(mocks.confirm).not.toHaveBeenCalled();
  });

  it("E-4 没改过：直接放行", async () => {
    const docs = useDocStore();
    await docs.open("a.md");
    expect(await docs.flushBeforeLeave()).toBe(true);
    expect(mocks.save).not.toHaveBeenCalled();
    expect(mocks.confirm).not.toHaveBeenCalled();
  });

  it("E-4 存不进去（保存失败）时才问；选取消就不离开，修改还在", async () => {
    const docs = useDocStore();
    await docs.open("a.md");
    mocks.save.mockRejectedValue(new Error("文件被占用"));
    docs.setDraft("存不进去");
    expect(await docs.flushBeforeLeave()).toBe(false);
    expect(mocks.confirm).toHaveBeenCalledWith(LEAVE_MESSAGE, expect.any(String), "继续");
    expect(docs.draft).toBe("存不进去");
    mocks.confirm.mockResolvedValue(true);
    expect(await docs.flushBeforeLeave()).toBe(true);
  });

  it("E-4 冲突还没处理时才问；不再写文件", async () => {
    const docs = useDocStore();
    await docs.open("a.md");
    docs.setDraft("没存的修改");
    docs.markConflict(docOf("a.md", "theirs"));
    expect(await docs.flushBeforeLeave()).toBe(false);
    expect(mocks.confirm).toHaveBeenCalledTimes(1);
    expect(mocks.save).not.toHaveBeenCalled();
  });

  it("E-4 问过以后操作做成了（reset）：丢掉没存进去的修改，再离开不再问", async () => {
    const docs = useDocStore();
    await docs.open("a.md");
    mocks.save.mockRejectedValue(new Error("文件被占用"));
    docs.setDraft("存不进去");
    mocks.confirm.mockResolvedValue(true);
    expect(await docs.flushBeforeLeave()).toBe(true);
    docs.reset();
    expect(docs.status).toBe("idle");
    expect(docs.draft).toBe("a.md 的正文");
    expect(await docs.flushBeforeLeave()).toBe(true);
    expect(mocks.confirm).toHaveBeenCalledTimes(1);
  });
});
