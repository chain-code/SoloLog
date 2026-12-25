import { packageId, type AgentFields } from "../../contract/resources.ts";
import { invalid } from "../../contract/errors.ts";

export function validateAgent(agent: AgentFields, id: string) {
  if (!agent.role.trim()) invalid("请填写职责", "role");
  if (!agent.instructions.trim()) invalid("请填写角色指令", "instructions");
  const seen = new Set<string>();
  for (const ref of agent.dependencies) {
    if (!["tool", "skill"].includes(ref.type) || !packageId.safeParse(ref.id).success || ref.id === id || seen.has(ref.id)) {
      invalid("请核对引用的 Skill 和工具", "dependencies");
    }
    seen.add(ref.id);
  }
}
