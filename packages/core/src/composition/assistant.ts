import { type AiBackend } from "../ai/backend.ts";
import { normalizeRelPath } from "../vault/paths.ts";
import type { Core } from "./api.ts";

export function assistant(ai:AiBackend):Core["ai"] {
  return {
    status: (refresh) => ai.status(refresh),
    test: (tool, options) => ai.test(tool, options),
    ask: (input) => ai.ask(input),
    apply: token => ai.apply(token),
    undo: token => ai.undo(token),
    skill: input => ai.skill(input),
    article: input => ai.article(input),
    translate: (text) => ai.translate(text),
    stop: (streamId) => ai.stop(streamId),
    // 路径不合规时返回被拒绝的 Promise，不同步抛出
    organize: async (docPath) => ai.organize(normalizeRelPath(docPath)),
    conversations: () => ai.conversations(),
    conversation: (id) => ai.conversation(id),
    deleteConversation: (id) => ai.deleteConversation(id),
    answerMarkdown: (input) => ai.answerMarkdown(input),
  };
}
