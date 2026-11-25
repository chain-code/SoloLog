import type { Doc } from "@sololog/core/contract";
import { createPinia, setActivePinia } from "pinia";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { useDocStore } from "../../src/renderer/stores/doc.ts";

/** 主进程的命令换成假的：读文章按路径给一篇，保存记下存的是哪篇、带的哪个版本号 */
const mocks = vi.hoisted(() => ({
  read: vi.fn(),
  save: vi.fn(),
}));

vi.mock("../../src/renderer/api/index.ts", () => ({
  api: {
    doc: { read: { query: mocks.read }, save: { mutate: mocks.save } },
    state: { opened: { mutate: async () => undefined } },
  },
  messageOf: (_error: unknown, fallback = "操作失败") => fallback,
  errorCode: () => undefined,
}));

function docOf(path: string): Doc {
  return { path, kind: "article", title: path, body: `${path} 的正文`, version: `${path}-v0`, props: {} } as unknown as Doc;
}

/** 一次慢的改属性：调 release 才写完 */
function slowProps() {
  let release: (version: string) => void = () => undefined;
  const task = () =>
    new Promise<{ version: string }>((resolve) => {
      release = (version) => resolve({ version });
    });
  return { task, release: (version: string) => release(version) };
}

beforeEach(() => {
  setActivePinia(createPinia());
  mocks.read.mockReset().mockImplementation(async ({ path }: { path: string }) => docOf(path));
  mocks.save.mockReset().mockImplementation(async () => ({ version: "saved" }));
});

describe("E-3、E-7 当前文章的保存和改属性排成一队（docs/architecture.md 3.3 节）", () => {
  it("E-7 改属性还没写完就点保存：保存排在后面，用改属性写完后的版本号", async () => {
    const docs = useDocStore();
    await docs.open("a.md");
    docs.setDraft("改过的正文");
    const props = slowProps();
    const writing = docs.writeProps("a.md", props.task, { title: "新标题" }, "新标题");
    const saving = docs.save();
    await Promise.resolve();
    props.release("a-v1");
    await writing;
    expect(await saving).toBe(true);
    expect(mocks.save).toHaveBeenCalledWith({ path: "a.md", body: "改过的正文", version: "a-v1" });
    expect(docs.doc?.title).toBe("新标题");
  });

  it("E-3 保存排在一次慢的改属性后面、这期间换了文章：不会存到新打开的那篇上", async () => {
    const docs = useDocStore();
    await docs.open("a.md");
    docs.setDraft("改过的 a");
    const props = slowProps();
    const writing = docs.writeProps("a.md", props.task, {});
    const saving = docs.save();
    await docs.open("b.md");
    props.release("a-v1");
    await writing;
    expect(await saving).toBe(false);
    expect(mocks.save).not.toHaveBeenCalled();
    // 改属性写完时文章已经换了：新打开的那篇不受影响
    expect(docs.doc).toMatchObject({ path: "b.md", version: "b.md-v0" });
  });
});
