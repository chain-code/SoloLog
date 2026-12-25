import { cleanName, type TreeNode } from "@sololog/core/contract";
import { exposedItems } from "../stores/treeUtils.ts";
import { ElMessageBox } from "element-plus";

export async function confirmExposure(tree: TreeNode[], item: TreeNode, target?: string): Promise<boolean> {
  const paths = exposedItems(tree, item, target);
  return !paths.length || confirmDanger("以下内容将允许在下次发布时公开：" + paths.join("、"), "确认公开范围", "确认公开");
}

/**
 * 等对话框出现后把焦点放到「取消」上（U-4：危险操作默认焦点在取消）。
 * 对话框自己的焦点陷阱稍后会把焦点放到整个框上：等它放进来了再挪到「取消」，不然会被它盖掉
 */
function focusCancel(attempt = 0): void {
  const box = document.querySelector<HTMLElement>(".el-message-box");
  const cancel = box?.querySelector<HTMLButtonElement>(".el-message-box__btns .el-button:not(.el-button--danger)");
  if (cancel && box?.contains(document.activeElement)) {
    cancel.focus();
  } else if (attempt < 20) {
    requestAnimationFrame(() => focusCancel(attempt + 1));
  }
}

/** 危险操作的确认（U-4）：确认按钮用警示色，默认焦点在「取消」上。返回是否确认 */
export async function confirmDanger(message: string, title: string, confirmText = "删除"): Promise<boolean> {
  const answer = ElMessageBox.confirm(message, title, {
    type: "warning",
    confirmButtonText: confirmText,
    cancelButtonText: "取消",
    confirmButtonClass: "el-button--danger",
    // 窄、居中、按钮竖排（element.css）
    customClass: "mac-alert",
    autofocus: false,
  });
  focusCancel();
  try {
    await answer;
    return true;
  } catch {
    return false;
  }
}

/** 填一个名字（L-7、L-8、L-11）：按通用规则 5 整理后为空时不让确定。返回填的名字，取消时返回 null */
export async function askName(message: string, title: string, initial = ""): Promise<string | null> {
  try {
    const { value } = await ElMessageBox.prompt(message, title, {
      inputValue: initial,
      inputPlaceholder: "名称",
      confirmButtonText: "确定",
      cancelButtonText: "取消",
      inputValidator: (input: string) => (cleanName(input) ? true : "文件名无效"),
    });
    return value.trim();
  } catch {
    return null;
  }
}
