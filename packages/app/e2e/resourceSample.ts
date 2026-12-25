/** RES-01、04、05、07。合成快照和公开说明，测试不连接外部服务。 */
export const RESOURCE_SAMPLE = {
  tool: {
    title: "在线画图", purpose: "绘制交接图", url: "https://example.invalid/draw",
    platform: "浏览器", version: "1.0", usage: "新建图纸并连接节点", output: "一张流程图",
  },
  agent: {
    title: "发布复核员", role: "复核发布说明", instructions: "PRIVATE_INSTRUCTION",
    example: "检查记录中列出了全部变更。",
  },
  workflow: {
    title: "桌面发布", goal: "核对交付记录", input: "待核验的版本清单",
    steps: [
      { action: "检查变更", output: "复核摘要" },
      { action: "确认发布范围", output: "确认结论" },
    ],
  },
  bookmark: {
    name: "example/diagram", url: "https://github.com/example/diagram", description: "协作绘图与导出",
    stars: 127, forks: 14, language: "TypeScript", license: "MIT",
    pushedAt: "2026-06-10T08:00:00Z", fetchedAt: "2026-07-02T09:00:00Z",
  },
};
