import { createTwoFilesPatch } from "diff";

/**
 * 两段文字的 unified diff，交给 DiffView。jsdiff 会把非 ASCII 的文件名按 git 的写法转成八进制（`"\346\224…"`），
 * diff2html 显示出来像乱码：先用 ASCII 的占位名生成，再把文件名那两行换回原样（git 那边带了 core.quotepath=false，也是原样）。
 */
export function textPatch(oldName: string, newName: string, oldText: string, newText: string, context=3): string {
  const patch = createTwoFilesPatch("a", "b", oldText, newText, "", "", { context });
  return patch.replace(/^--- a$/m, () => `--- ${oldName}`).replace(/^\+\+\+ b$/m, () => `+++ ${newName}`);
}
