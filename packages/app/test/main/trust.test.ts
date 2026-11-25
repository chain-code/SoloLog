import { describe, expect, it } from "vitest";
import { isAllowedExternalUrl } from "../../src/main/externalUrl.ts";
import { isTrustedUrl } from "../../src/main/trust.ts";

describe("X-3 发送方校验", () => {
  it("X-3 只接受界面的入口页 app://sololog/index.html", () => {
    expect(isTrustedUrl("app://sololog/index.html")).toBe(true);
    expect(isTrustedUrl("app://sololog/index.html#/?doc=a.md")).toBe(true);
    expect(isTrustedUrl("app://other/index.html")).toBe(false);
    expect(isTrustedUrl("https://sololog/index.html")).toBe(false);
    expect(isTrustedUrl("file:///C:/index.html")).toBe(false);
    expect(isTrustedUrl(undefined)).toBe(false);
    expect(isTrustedUrl("不是地址")).toBe(false);
  });

  it("X-3 内容资源（仓库里的 SVG 等）不是入口页：拿不到命令，窗口也不会导航过去", () => {
    expect(isTrustedUrl("app://sololog/vault/docs/x.svg")).toBe(false);
    expect(isTrustedUrl("app://sololog/assets/index.js")).toBe(false);
    expect(isTrustedUrl("app://sololog/")).toBe(false);
  });

  it("X-3 开发模式另接受开发服务器上的入口页", () => {
    const dev = "http://127.0.0.1:5173";
    expect(isTrustedUrl("http://127.0.0.1:5173/", dev)).toBe(true);
    expect(isTrustedUrl("http://127.0.0.1:5173/index.html#/?doc=a.md", dev)).toBe(true);
    expect(isTrustedUrl("http://127.0.0.1:5173/vault/docs/x.svg", dev)).toBe(false);
    expect(isTrustedUrl("http://127.0.0.1:5174/", dev)).toBe(false);
    expect(isTrustedUrl("http://127.0.0.1:5173/")).toBe(false);
  });
});

describe("R-5 外部链接", () => {
  it("R-5 只允许 http、https、mailto", () => {
    expect(isAllowedExternalUrl("https://chain-code.github.io/")).toBe(true);
    expect(isAllowedExternalUrl("http://example.com")).toBe(true);
    expect(isAllowedExternalUrl("mailto:someone@example.com")).toBe(true);
    for (const url of ["file:///C:/Windows", "javascript:alert(1)", "app://sololog/x", "ms-settings:", "相对/路径"]) {
      expect(isAllowedExternalUrl(url), url).toBe(false);
    }
  });
});
