import path from "node:path";
import { describe, expect, it } from "vitest";
import { rendererFile } from "../../src/main/staticFiles.ts";

describe("app:// 协议的界面文件", () => {
  const root = path.resolve("/app/out/renderer");

  it("路径对应到构建目录里的文件，根路径是 index.html", () => {
    expect(rendererFile(root, "/")).toBe(path.join(root, "index.html"));
    expect(rendererFile(root, "/assets/index-abc.js")).toBe(path.join(root, "assets", "index-abc.js"));
  });

  it("X-3 跑出构建目录的拒绝", () => {
    expect(rendererFile(root, "/../main/index.js")).toBeNull();
    expect(rendererFile(root, "/assets/../../../secret.txt")).toBeNull();
  });
});
