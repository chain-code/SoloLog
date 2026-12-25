import { validWebAddress, type ToolFields } from "../../contract/resources.ts";
import type { SkillFile } from "../../contract/workspace.ts";
import { invalid } from "../../contract/errors.ts";

export function validateTool(tool: ToolFields, attachments: SkillFile[]) {
  if (tool.kind === "file") {
    return validateOriginal(tool,attachments);
  }
  if (!tool.purpose.trim()) invalid("请填写用途", "purpose");
  if (!validWebAddress(tool.url)) {
    invalid("请填写不含凭据的 HTTP(S) 网址", "url");
  }
  if (attachments.length) invalid("网址工具不能携带文件，请先移除原件");
}

function validateOriginal(tool: ToolFields, attachments: SkillFile[]) {
  if (!attachments.length || attachments.some(item => !item.size)) invalid("请添加完整的工具原件");
  if (!tool.platform.trim()) invalid("请填写适用平台", "platform");
  // 旧文件允许只写用法，读取和移动时仍能识别。
  if (!tool.purpose.trim() && !tool.usage.trim()) invalid("请填写用途", "purpose");
  if (tool.url) invalid("文件工具不能携带网址", "url");
}
