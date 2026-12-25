import type { AiAnswerPart } from "../contract/ai.ts";

/** 回答的文字，不带以前的引用标记（追问时放进提示词：以前的对话里有，编号对这一轮没有意义） */
export function answerText(answer: readonly AiAnswerPart[]): string {
  return answer.map((part) => part.text).join("");
}
