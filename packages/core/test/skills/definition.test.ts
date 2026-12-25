import { expect, it } from "vitest";
import { SKILL_FIELDS, SKILL_TABS } from "../../src/contract/skillFields.ts";
import { extractSkill, parseSkill, skillEntry } from "../../src/library/catalog/skill.ts";

const fields = {
  scenario: "提交前核对：选中以下检查项。",
  inputs: "原始记录\n本次产物",
  result: "核验报告",
  steps: ["核对 [清单](refs/check.md)。\n保留记录。", "比较校验值"],
  example: "```text\n## 示例\n结果一致\n```",
};
const files = ["refs/check.md"];

it("RES-08 skill 两端的字段、页签顺序与可复读的技能入口", () => {
  expect(SKILL_FIELDS.map(field => field.title)).toEqual(["适用场景", "需要提供", "预期结果", "操作步骤", "输出示例"]);
  expect(SKILL_TABS).toEqual(["使用说明", "组成文件", "关联资源"]);
  const title = "核对: 版本 #1";
  const entry = skillEntry(title, fields, files);
  expect(entry).toContain('name: "核对: 版本 #1"');
  expect(entry).not.toContain("## 适用场景");
  expect(entry).toContain("## 操作步骤\n\n1. 核对 [清单](refs/check.md)。\n   保留记录。\n2. 比较校验值");
  expect(parseSkill(entry.replaceAll("\n", "\r\n"), files)).toEqual({ title, skill: fields });
  expect(() => parseSkill(entry, [])).toThrow(/清单|refs\/check.md/);
  expect(() => parseSkill("", [])).toThrow(/SKILL.md/);
  expect(() => parseSkill("---\nname: [\n---\n损坏", [])).toThrow(/SKILL.md/);
  expect(() => parseSkill("---\nname: 模版\ndescription: 说明\n---\n无步骤", [])).toThrow(/步骤/);
  expect(() => parseSkill("---\nname: 模版\ndescription: 42\n---\n", [])).toThrow(/description/);
  expect(() => parseSkill("---\nname: 甲\ndescription: 说明\nbroken: [\n---\n## 操作步骤\n\n1. 检查", [])).toThrow(/SKILL.md/);
});

it("IN-02 skill 至少一条完整步骤，仅缺可选输入能归档，校验错误定位到字段", () => {
  for (const [field, title, skill] of [
    ["title", "  ", fields], ["scenario", "甲", { ...fields, scenario: " " }],
    ["steps", "乙", { ...fields, steps: [] }], ["steps", "丙", { ...fields, steps: ["核对", "\n"] }],
  ] satisfies [string, string, typeof fields][]) {
    expect(() => skillEntry(title, skill, files)).toThrow(expect.objectContaining({ code: "bad_request", details: { field } }));
  }
  const simple = { scenario: "反馈问题", inputs: "", result: "", steps: ["说明现象"], example: "" };
  expect(parseSkill(skillEntry("反馈", simple, []), []).skill).toEqual(simple);
});

it("RES-08 skill 校验入口、相对文件名及 Markdown 链接，代码中的示例不解析为文件", () => {
  for (const name of ["SKILL.md", "refs/CHECK.md", "refs/../escape", "/盘", "x\\y", "C:/demo", "refs//demo", "refs"]) {
    expect(() => skillEntry("包", fields, [...files, name])).toThrow();
  }
  for (const name of ["../missing", "%2e%2e/test", "/外部", "file:///secret", "refs/unlisted", "https://a:pass@example.org/",
    "https://user@example.org/", "https://:pass@example.org/", "https://a:invalid/"]) {
    expect(() => skillEntry("包", { ...fields, inputs: "![附件](" + name + ")" }, files)).toThrow();
  }
  const valid = { ...fields, inputs: "[示例](https://example.org)\n[图](./图%20片.png#section) [章节](#步骤) `[代码](missing)`" };
  expect(skillEntry("包", valid, [...files, "图 片.png"])).toContain("图%20片.png");
  expect(() => skillEntry("包", { ...fields, inputs: "[图](%FF)" }, files)).toThrow(/编码/);
  expect(() => skillEntry("包", { ...fields, inputs: "[图]()" }, files)).toThrow(/缺少/);
  expect(() => skillEntry("包", { ...fields, inputs: "## 预期结果\n会覆盖下一段" }, files)).toThrow(/区块/);
});

it("RES-08 从本文提炼只预览文章中已有内容，有字段标题时按标题提取", () => {
  const text = "# 预检\n\n核对版本。\n\n## 需要提供\n\n待测文件\n\n## 操作步骤\n\n1. 记下版本\n2. 对照清单\n\n## 输出示例\n\n一致";
  expect(extractSkill("预检", text)).toEqual({
    scenario: "核对版本。", inputs: "待测文件", steps: ["记下版本", "对照清单"], example: "一致", result: "",
  });
  expect(extractSkill("空文", "")).toEqual({ scenario: "空文", inputs: "", result: "", steps: [], example: "" });
  expect(extractSkill("整理", "# 整理\n\n## 先备份\n\n## 再比对\n").steps).toEqual(["先备份", "再比对"]);
  expect(extractSkill("整理", "## 适用场景\n\n更新\n\n## 预期结果\n\n完整\n\n## 操作步骤\n\n- 保存\n- 离开"))
    .toEqual({ scenario: "更新", inputs: "", result: "完整", steps: ["保存", "离开"], example: "" });
});

it("RES-08 识别首段，忽略引用中的标题。嵌套清单保留为同一步的内容，已明确留空的字段不回填", () => {
  const note = extractSkill("整理", "迁移说明\n\n> ## 引用\n\n## 先记录\n\n## 再导入");
  expect(note.scenario).toBe("迁移说明");
  expect(note.steps).toEqual(["先记录", "再导入"]);
  expect(extractSkill("操作", "- 备份\n    - 检查\n- 迁移").steps).toEqual(["备份\n  - 检查", "迁移"]);
  const empty = extractSkill("整理", "说明\n\n- 物料\n\n## 适用场景\n\n## 操作步骤");
  expect(empty.scenario).toBe("");
  expect(empty.steps).toEqual([]);
});

it("RES-08 从配图文章提炼只保留可读文字，不把文章内的图片和链接当成技能包附件", () => {
  const body = [
    "![封面](assets/cover.png)",
    "先看 **清单** [内容](check.md) ![图](assets/UUID-配图.png)",
    "## 需要提供", "[版本清单](versions.md)",
    "## 操作步骤", "1. 打开 [说明][guide]\n2. ![图](assets/diagram.png)\n3. 核对 `版本`",
    "## 输出示例", "![截图](assets/demo.png)", "[guide]: ../guide.md",
  ].join("\n\n");
  const preview = extractSkill("检查", body);
  expect(preview).toEqual({ scenario: "先看 清单 内容", inputs: "版本清单", result: "", steps: ["打开 说明", "核对 版本"], example: "" });
  expect(parseSkill(skillEntry("检查", preview, []), []).skill).toEqual(preview);
  expect(() => skillEntry("检查", { ...preview, inputs: "![配图](assets/file.png)" }, [])).toThrow(/缺少/);
});
