import { expect, it } from "vitest";
import { type SkillCandidate, skillInputs } from "../../src/site/skills.ts";

const record: SkillCandidate = {
  state: "archived", private: false, inherited: false,
  title: "备份", route: "skills/records/export", folders: ["运维"],
  skill: { scenario: "保存迁移前的资料", inputs: "PRIVATE_INPUT", result: "", steps: ["先校验"], example: "完成" },
  approved: ["scenario", "steps", "result", "example"],
  files: [{ displayName: "核对说明", purpose: "比对清单", approved: true }],
};

it("RES-08 skill 正文、文件单独准入，排除内部字段与空值", () => {
  const candidate = {
    ...record, id: "PRIVATE_ID", source: "PRIVATE_DOC", file: "PRIVATE_SCRIPT", reason: "PRIVATE_REASON",
    files: [{ ...record.files[0], path: "PRIVATE_PATH", content: "PRIVATE_CONTENT" },
      { approved: false, displayName: "PRIVATE_FILE", purpose: "PRIVATE_USE" }],
  };
  const files = skillInputs([candidate]);
  expect(files["skills/records/_index.md"]).toContain("运维");
  expect(JSON.parse(files["skills/records/export.md"])).toEqual({
    title: "备份",
    fields: { scenario: "保存迁移前的资料", steps: ["先校验"], example: "完成" },
    files: [{ displayName: "核对说明", purpose: "比对清单" }],
  });
  expect(JSON.stringify(files)).not.toContain("PRIVATE");
  expect(JSON.stringify(skillInputs([{ ...record, approved: ["scenario", "steps"] }]))).not.toContain("完成");
});

it("PUB-01 visibility、WS-03 inbox 归档前、未审或任一层私有时连同独占目录一起排除", () => {
  for (const change of [{ state: "draft" as const }, { private: true }, { inherited: true }]) {
    expect(skillInputs([{ ...record, ...change }])).toEqual({});
  }
  const sibling = { ...record, route: "skills/records/second", private: true };
  expect(Object.keys(skillInputs([record, sibling]))).toEqual(["skills/records/_index.md", "skills/records/export.md"]);
  expect(() => skillInputs([{ ...record, approved: ["steps"] }])).toThrow(/适用场景/);
  expect(() => skillInputs([{ ...record, title: " " }])).toThrow(/名称/);
  expect(() => skillInputs([{ ...record, approved: ["scenario"] }])).toThrow(/步骤/);
  expect(() => skillInputs([{ ...record, skill: { ...record.skill, steps: [" "] } }])).toThrow(/步骤/);
  expect(() => skillInputs([{ ...record, skill: { ...record.skill, steps: [] } }])).toThrow(/步骤/);
});

it("WEB-01 skill 同名目录按完整地址区分，栏目外、孤立路径或地址争用时拒绝", () => {
  const other = { ...record, route: "skills/work/export" };
  expect(Object.keys(skillInputs([record, other]))).toHaveLength(4);
  expect(Object.keys(skillInputs([record, { ...record, route: "skills/records/sibling" }]))).toHaveLength(3);
  expect(() => skillInputs([record, record])).toThrow(/重复/);
  for (const route of ["docs/records/export", "skills/../escape", "skills/records/_index", "skills/export", "skills/records/EXPORT"]) {
    expect(() => skillInputs([record, { ...other, route }])).toThrow();
  }
  expect(() => skillInputs([record, { ...record, route: "skills/records", folders: [] }])).toThrow();
  expect(() => skillInputs([record, { ...record, route: "skills/records/new", folders: ["其他"] }])).toThrow();
  expect(() => skillInputs([record, { ...record, route: "skills/RECORDS/new" }])).toThrow();
});
