import type { AiTool } from "@sololog/core/contract";

/** 设置窗口表单里 AI 的一项（A-1，随「保存」一起存）：用哪个工具 */
export interface AiForm {
  aiTool: AiTool;
}
