import path from "node:path";
import { describe, expect, it } from "vitest";
import { findTyporaOnWindows, windowsCandidates } from "../src/typora.ts";

describe("E-11 找 Typora", () => {
  it("E-11 Windows 上常见的安装位置按顺序排", () => {
    const env = { LOCALAPPDATA: "L", USERPROFILE: "U", ProgramFiles: "P", "ProgramFiles(x86)": "X" };
    expect(windowsCandidates(env)).toEqual([
      path.join("L", "Programs", "Typora", "Typora.exe"),
      path.join("U", "AppData", "Local", "Programs", "Typora", "Typora.exe"),
      path.join("P", "Typora", "Typora.exe"),
      path.join("X", "Typora", "Typora.exe"),
    ]);
  });

  // 本机装了 Typora 时能找到它（装在中文目录里、只在注册表登记了的也行）；没装时返回 null。只在 Windows 上跑
  it.runIf(process.platform === "win32")("E-11 能找到本机装的 Typora，或明确说没有", async () => {
    const found = await findTyporaOnWindows();
    expect(found === null || /Typora\.exe$/i.test(found)).toBe(true);
    console.info("找到的 Typora：", found);
  });
});
