import { mkdtempSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { expect, type Page, test } from "@playwright/test";
import { type FakeOss, startFakeOss } from "./fakeOss.ts";
import { launch, makeDataDir, makeFixtureVault, readVaultFile, removeDir } from "./launch.ts";
import { articleTitle, openSettings, saveStatus, treeItem } from "./ui.ts";

const cleanup: string[] = [];
const servers: FakeOss[] = [];

test.afterAll(async () => {
  cleanup.forEach(removeDir);
  await Promise.all(servers.map((server) => server.close()));
});

const SECRET = "very-secret-value";
const OTHER = "docs/示例 demo/other.md";
/** 1×1 的 PNG */
const PNG = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==";
/** 传上去的对象名：存储路径加上传时的本地时间 */
const OBJECT_NAME = /^img\/\d{14}(-\d+)?\.png$/;

/**
 * 启动应用，图床指到假 OSS（SOLOLOG_OSS_ENDPOINT）。configured 为假时设置里没配图床；
 * picgo 是 PicGo 的配置文件的内容（SOLOLOG_PICGO_CONFIG），不给就没有这个文件
 */
async function start(options: { configured?: boolean; picgo?: unknown } = {}) {
  const oss = await startFakeOss();
  servers.push(oss);
  const vault = makeFixtureVault();
  const imageHost = { provider: "aliyun-oss", accessKeyId: "test-id", bucket: "test-bucket", region: "oss-cn-hangzhou", path: "img", domain: oss.endpoint };
  const dataDir = makeDataDir(vault, options.configured === false ? {} : { imageHost });
  const picgoDir = mkdtempSync(path.join(os.tmpdir(), "sololog-e2e-picgo-"));
  const picgoFile = path.join(picgoDir, "data.json");
  if (options.picgo !== undefined) {
    writeFileSync(picgoFile, JSON.stringify(options.picgo));
  }
  cleanup.push(vault, dataDir, picgoDir);
  const launched = await launch(dataDir, { SOLOLOG_OSS_ENDPOINT: oss.endpoint, SOLOLOG_PICGO_CONFIG: picgoFile });
  return { vault, dataDir, oss, ...launched };
}

/** 打开设置的「图床」页 */
async function openImagePane(window: Page) {
  const dialog = await openSettings(window);
  await dialog.getByRole("menuitem", { name: "图床" }).click();
  return dialog;
}

/** 在「图床」页存好密钥（马上生效），再关掉设置窗口 */
async function saveSecret(window: Page): Promise<void> {
  const dialog = await openImagePane(window);
  await dialog.locator(".secret-input input").fill(SECRET);
  await dialog.getByRole("button", { name: "保存密钥" }).click();
  await expect(dialog.locator(".secret-state")).toHaveText("已填");
  await dialog.getByRole("button", { name: "取消" }).click();
  await expect(dialog).toBeHidden();
}

/** 打开一篇文章，在正文末尾粘贴一张图 */
async function pasteImage(window: Page, name = "截图.png", title = "另一篇文章"): Promise<void> {
  await treeItem(window, title).click();
  await expect(articleTitle(window)).toHaveText(title);
  await window.locator(".reader .ProseMirror").click();
  await window.keyboard.press("Control+End");
  await window.locator(".reader .ProseMirror").evaluate(
    (element, { base64, fileName }) => {
      const png = Uint8Array.from(atob(base64), (char) => char.charCodeAt(0));
      const transfer = new DataTransfer();
      transfer.items.add(new File([png], fileName, { type: "image/png" }));
      element.dispatchEvent(new ClipboardEvent("paste", { clipboardData: transfer, bubbles: true, cancelable: true }));
    },
    { base64: PNG, fileName: name },
  );
}

const placeholder = (window: Page) => window.locator(".reader .md-image-placeholder");
const message = (window: Page) => window.locator(".message-bar");
const uploads = (oss: FakeOss) => oss.requests.filter((request) => request.method === "PUT");

test("E-10 粘贴图片：先有占位「正在上传到图床…」，传完换成图床的网址并自动保存；不存进仓库；密钥不发出去", async () => {
  const { app, window, vault, oss, errors } = await start();
  try {
    await saveSecret(window);
    oss.hold();
    await pasteImage(window);
    await expect(placeholder(window)).toContainText("截图.png");
    expect(await placeholder(window).evaluate((element) => getComputedStyle(element, "::after").content)).toContain("正在上传到图床…");
    await expect.poll(() => uploads(oss).length).toBe(1);
    // 占位不在正文里：这时文件没有变
    expect(readVaultFile(vault, OTHER)).not.toContain("截图");
    oss.release();
    await expect(placeholder(window)).toHaveCount(0);

    const [name] = [...oss.objects.keys()];
    expect(name).toMatch(OBJECT_NAME);
    expect(oss.objects.get(name ?? "")?.body.toString("base64")).toBe(PNG);
    expect(oss.objects.get(name ?? "")?.type).toBe("image/png");
    await expect.poll(() => readVaultFile(vault, OTHER)).toContain(`![截图](${oss.endpoint}/${name})`);
    await expect(saveStatus(window)).toHaveText("已保存");
    const image = window.locator(`.reader img[src="${oss.endpoint}/${name}"]`);
    await expect.poll(() => image.evaluate((element: HTMLImageElement) => element.naturalWidth)).toBeGreaterThan(0);
    // 不往仓库里存图片
    expect(readdirSync(path.join(vault, "docs", "示例 demo", "assets"))).toEqual(["dot.png"]);
    // X-5：请求里只有 AccessKey ID 和签名
    expect(String(uploads(oss)[0]?.headers.authorization)).toMatch(/^OSS test-id:/);
    expect(JSON.stringify(oss.requests)).not.toContain(SECRET);
    expect(errors).toEqual([]);
  } finally {
    await app.close();
  }
});

test("E-10 私有文章的图片也一样传；同一秒传好几张不会互相覆盖", async () => {
  const { app, window, vault, oss } = await start();
  try {
    await saveSecret(window);
    await pasteImage(window, "a.png", "私有笔记");
    await pasteImage(window, "b.png", "私有笔记");
    await expect.poll(() => oss.objects.size).toBe(2);
    expect([...oss.objects.keys()].every((name) => OBJECT_NAME.test(name))).toBe(true);
    for (const alt of ["a", "b"]) {
      await expect.poll(() => readVaultFile(vault, "docs/secret.md")).toMatch(new RegExp(`!\\[${alt}\\]\\(http://127\\.0\\.0\\.1:\\d+/img/\\d{14}(-\\d+)?\\.png\\)`));
    }
    expect(readVaultFile(vault, "docs/secret.md")).toContain("draft: true");
  } finally {
    await app.close();
  }
});

test("E-10 传不上去：去掉占位，正文上方说明原因，带「重试」；图片不插进正文；重试传同一张", async () => {
  const { app, window, vault, oss } = await start();
  try {
    await saveSecret(window);
    const before = readVaultFile(vault, OTHER);
    oss.fail("PUT", "AccessDenied");
    await pasteImage(window);
    await expect(message(window)).toContainText("没有权限");
    await expect(placeholder(window)).toHaveCount(0);
    expect(readVaultFile(vault, OTHER)).toBe(before);

    oss.fail("PUT", null);
    await message(window).getByRole("button", { name: "重试" }).click();
    await expect.poll(() => readVaultFile(vault, OTHER)).toMatch(/!\[截图\]\(http:\/\/127\.0\.0\.1:\d+\/img\/\d{14}\.png\)/);
    expect([...oss.objects.values()].map((object) => object.body.toString("base64"))).toEqual([PNG]);
    await expect(message(window)).toHaveCount(0);
  } finally {
    await app.close();
  }
});

test("E-10 几张都没传上去：一起重试；超过 20MB 的不传，说明原因", async () => {
  const { app, window, vault, oss } = await start();
  try {
    await saveSecret(window);
    oss.fail("PUT", "AccessDenied");
    await pasteImage(window, "a.png");
    await expect(message(window)).toContainText("没有权限");
    await pasteImage(window, "b.png");
    await expect(message(window)).toContainText("2 张图片没传上去");
    oss.fail("PUT", null);
    await message(window).getByRole("button", { name: "重试" }).click();
    for (const alt of ["a", "b"]) {
      await expect.poll(() => readVaultFile(vault, OTHER)).toMatch(new RegExp(`!\\[${alt}\\]\\(http://127`));
    }
    expect(oss.objects.size).toBe(2);
    const before = uploads(oss).length;
    await window.locator(".reader .ProseMirror").evaluate((element) => {
      const transfer = new DataTransfer();
      transfer.items.add(new File([new Uint8Array(20 * 1024 * 1024 + 1)], "大图.png", { type: "image/png" }));
      element.dispatchEvent(new ClipboardEvent("paste", { clipboardData: transfer, bubbles: true, cancelable: true }));
    });
    await expect(message(window)).toContainText("图片不能超过 20MB");
    await expect(placeholder(window)).toHaveCount(0);
    expect(uploads(oss)).toHaveLength(before);
  } finally {
    await app.close();
  }
});

test("E-10 还没配图床：不上传，提示「还没配图床」，「打开设置」直接到「图床」页", async () => {
  const { app, window, vault, oss } = await start({ configured: false });
  try {
    const before = readVaultFile(vault, OTHER);
    await pasteImage(window);
    await expect(message(window)).toContainText("还没配图床");
    await expect(placeholder(window)).toHaveCount(0);
    expect(oss.requests).toEqual([]);
    expect(readVaultFile(vault, OTHER)).toBe(before);
    await message(window).getByRole("button", { name: "打开设置" }).click();
    const dialog = window.getByRole("dialog", { name: "设置" });
    await expect(dialog.getByLabel("AccessKey ID")).toBeVisible();
  } finally {
    await app.close();
  }
});

test("C-3 设置的「图床」页：密钥点「保存密钥」马上加密存好、不回显、可以清除；实时显示网址的样子；「测试」传一个小文件再删掉", async () => {
  const { app, window, dataDir, oss, errors } = await start({ configured: false });
  try {
    const dialog = await openImagePane(window);
    await expect(dialog.locator(".secret-state")).toHaveText("没填");
    await dialog.getByLabel("AccessKey ID").fill("test-id");
    await dialog.getByLabel("Bucket", { exact: true }).fill("test-bucket");
    await dialog.getByLabel("存储路径").fill("/blog");
    await expect(dialog.locator(".preview")).toHaveText(/^https:\/\/test-bucket\.oss-cn-hangzhou\.aliyuncs\.com\/blog\/\d{14}\.png$/);
    await dialog.getByLabel("自定义域名").fill("img.example.com");
    await expect(dialog.locator(".preview")).toHaveText(/^https:\/\/img\.example\.com\/blog\/\d{14}\.png$/);
    await dialog.getByLabel("存储路径").fill("/图 #1");
    await expect(dialog.locator(".preview")).toHaveText(/^https:\/\/img\.example\.com\/%E5%9B%BE%20%231\/\d{14}\.png$/);
    await dialog.getByLabel("存储路径").fill("/blog");

    // 没有密钥时「测试」说明原因，不发请求
    await dialog.getByRole("button", { name: "测试", exact: true }).click();
    await expect(dialog.locator(".result.bad")).toHaveText("还没配图床：没填 AccessKey Secret");
    expect(oss.requests).toEqual([]);

    const input = dialog.locator(".secret-input input");
    await input.fill(SECRET);
    await dialog.getByRole("button", { name: "保存密钥" }).click();
    await expect(dialog.locator(".secret-state")).toHaveText("已填");
    await expect(input).toHaveValue("");
    const secrets = readFileSync(path.join(dataDir, "secrets.json"), "utf8");
    expect(secrets).toContain("imageHost.accessKeySecret");
    expect(secrets).not.toContain(SECRET);

    // 「测试」用表单里的值（还没保存）和存好的密钥
    await dialog.getByRole("button", { name: "测试", exact: true }).click();
    await expect(dialog.locator(".result.ok")).toHaveText("能用：传了一个测试文件，又删掉了");
    expect(oss.requests.map(({ method }) => method)).toEqual(["PUT", "DELETE"]);
    expect(oss.requests[0]?.name).toMatch(/^blog\/sololog-test-[0-9a-f]{8}\.txt$/);
    expect(oss.objects.size).toBe(0);
    oss.fail("DELETE", "AccessDenied");
    await dialog.getByRole("button", { name: "测试", exact: true }).click();
    await expect(dialog.locator(".result.bad")).toContainText("能上传，但删不掉测试文件，请在 OSS 控制台删掉 blog/sololog-test-");
    oss.fail("PUT", "InvalidAccessKeyId");
    await dialog.getByRole("button", { name: "测试", exact: true }).click();
    await expect(dialog.locator(".result.bad")).toContainText("密钥不对");
    expect(JSON.stringify(oss.requests)).not.toContain(SECRET);

    // 其余项跟着「保存」走；密钥不在设置文件里
    await dialog.getByRole("button", { name: "保存", exact: true }).click();
    await expect(message(window)).toContainText("设置已保存");
    const settings = readFileSync(path.join(dataDir, "settings.json"), "utf8");
    expect(JSON.parse(settings).imageHost).toEqual({
      provider: "aliyun-oss",
      accessKeyId: "test-id",
      bucket: "test-bucket",
      region: "oss-cn-hangzhou",
      path: "/blog",
      domain: "img.example.com",
    });
    expect(settings).not.toContain(SECRET);

    // 清除马上生效
    const again = await openImagePane(window);
    await again.getByRole("button", { name: "清除" }).click();
    await expect(again.locator(".secret-state")).toHaveText("没填");
    expect(readFileSync(path.join(dataDir, "secrets.json"), "utf8")).not.toContain("imageHost.accessKeySecret");
    expect(errors).toEqual([]);
  } finally {
    await app.close();
  }
});

test("C-3 从 PicGo 导入：密钥直接存好（界面里没有），其余项填进表单，点「保存」才生效", async () => {
  const aliyun = { accessKeyId: "picgo-id", accessKeySecret: "picgo-secret-value", bucket: "picgo-bucket", area: "oss-cn-shanghai", path: "pics/", customUrl: "" };
  const { app, window, dataDir } = await start({ configured: false, picgo: { picBed: { current: "aliyun", aliyun } } });
  try {
    const dialog = await openImagePane(window);
    await dialog.getByRole("button", { name: "从 PicGo 导入" }).click();
    await expect(dialog.locator(".result.ok")).toContainText("已从 PicGo 导入");
    await expect(dialog.locator(".secret-state")).toHaveText("已填");
    await expect(dialog.getByLabel("AccessKey ID")).toHaveValue("picgo-id");
    await expect(dialog.getByLabel("Bucket", { exact: true })).toHaveValue("picgo-bucket");
    await expect(dialog.getByLabel("地域")).toHaveValue("oss-cn-shanghai");
    await expect(dialog.getByLabel("存储路径")).toHaveValue("pics/");
    const shown = await window.evaluate(() => document.documentElement.outerHTML + [...document.querySelectorAll("input")].map((input) => input.value).join("\n"));
    expect(shown).not.toContain("picgo-secret-value");
    // 还没点「保存」：设置没变
    expect(JSON.parse(readFileSync(path.join(dataDir, "settings.json"), "utf8")).imageHost?.bucket ?? "").toBe("");
    await dialog.getByRole("button", { name: "保存", exact: true }).click();
    await expect(message(window)).toContainText("设置已保存");
    expect(JSON.parse(readFileSync(path.join(dataDir, "settings.json"), "utf8")).imageHost).toMatchObject({ accessKeyId: "picgo-id", bucket: "picgo-bucket" });
    expect(readFileSync(path.join(dataDir, "settings.json"), "utf8") + readFileSync(path.join(dataDir, "secrets.json"), "utf8")).not.toContain("picgo-secret-value");
  } finally {
    await app.close();
  }
});

test("C-3 从 PicGo 导入：没装 PicGo、没配阿里云时说明原因", async () => {
  const missing = await start({ configured: false });
  try {
    const dialog = await openImagePane(missing.window);
    await dialog.getByRole("button", { name: "从 PicGo 导入" }).click();
    await expect(dialog.locator(".result.bad")).toContainText("是不是没装 PicGo");
  } finally {
    await missing.app.close();
  }
  const other = await start({ configured: false, picgo: { picBed: { current: "smms" } } });
  try {
    const dialog = await openImagePane(other.window);
    await dialog.getByRole("button", { name: "从 PicGo 导入" }).click();
    await expect(dialog.locator(".result.bad")).toHaveText("PicGo 里没配阿里云 OSS");
  } finally {
    await other.app.close();
  }
});
