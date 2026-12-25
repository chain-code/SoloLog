/** RES-08 · skill 仅共享展示字段和页签顺序。公开页的取值由 site 独立投影。 */
export const SKILL_FIELDS = [
  { key: "scenario", title: "适用场景" },
  { key: "inputs", title: "需要提供" },
  { key: "result", title: "预期结果" },
  { key: "steps", title: "操作步骤" },
  { key: "example", title: "输出示例" },
] as const;

export const SKILL_TABS = ["使用说明", "组成文件", "关联资源"] as const;
