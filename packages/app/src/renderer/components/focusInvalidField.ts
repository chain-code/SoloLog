import { nextTick } from "vue";

/** 归档/保存失败后等表单退出 inert，再定位服务端指出的原字段。 */
export async function focusInvalidField(root: HTMLElement | undefined, field: string | undefined): Promise<void> {
  if (!field || !root) return;
  await nextTick();
  const fields = [...root.querySelectorAll<HTMLElement>("[data-field]")].filter(el => el.dataset.field === field);
  const controls = fields.flatMap(el => el.matches("button,input,textarea") ? [el]
    : [...el.querySelectorAll<HTMLElement>("input:not([type=file]),textarea,[contenteditable=true],button")]);
  const firstEmpty = controls.find(el => el.matches("input,textarea") && !(el as HTMLInputElement).value.trim());
  const target = firstEmpty ?? controls[0];
  target?.scrollIntoView({ block: "center" });
  target?.focus({ preventScroll: true });
}
