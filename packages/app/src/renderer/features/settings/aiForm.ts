/** 设置窗口表单里 AI 的几项（A-1、A-9，随「保存」一起存） */
export interface AiForm {
  aiModel: string;
  embedModel: string;
  embedBaseUrl: string;
  excludePrivate: boolean;
}
