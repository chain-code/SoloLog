import { packageId, type WorkflowFields } from "../../contract/resources.ts";
import { invalid } from "../../contract/errors.ts";

function validExecutor(ref: NonNullable<WorkflowFields["steps"][number]["executor"]>, id: string) {
  return ["agent","skill","tool"].includes(ref.type) && packageId.safeParse(ref.id).success && ref.id !== id;
}

/** 只保存有序步骤。交接输入始终取前一项输出，不持久化两份可分歧的连线。 */
export function validateWorkflow(workflow: WorkflowFields, id: string) {
  if (!workflow.goal.trim()) invalid("请填写目标", "goal");
  if (!workflow.input.trim()) invalid("请填写初始输入", "input");
  if (!workflow.steps.length) invalid("至少添加一个步骤", "steps");
  for (const [i, { executor, action, output }] of workflow.steps.entries()) {
    if (!action.trim() || !output.trim()) invalid(`步骤 ${i + 1} 缺少动作或输出`, `steps.${i}`);
    if (executor && !validExecutor(executor,id)) {
      invalid(`步骤 ${i + 1} 的执行者无效或形成循环`, `steps.${i}.executor`);
    }
  }
}
