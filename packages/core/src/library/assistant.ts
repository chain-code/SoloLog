import type { Library } from "./application/service.ts";
export { extractSkill } from "./catalog/skill.ts";

/** AI-01 AI-02 助手只接收本轮引用所需的三项资料能力。 */
export type MaterialLibrary = Pick<Library,"list"|"detail"|"update">;
