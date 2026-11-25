import type { AssistAction } from "@sololog/core/contract";
import type { EditorSelection } from "../../shell/editorSelection.ts";

/** 一次写作辅助（A-4）：动作、选区（或光标）、写回正文的函数（选区那段文字变了就不写，返回假） */
export interface AssistRequest {
  action: AssistAction;
  instruction?: string;
  docPath: string;
  selection: EditorSelection;
  /** 「总结全文」：编辑器里有没保存的修改时的正文 */
  docText?: string;
  apply: (text: string) => boolean;
}
