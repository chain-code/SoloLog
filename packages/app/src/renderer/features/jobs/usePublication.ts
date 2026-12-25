import { LIBRARIES, type LibraryKey, type PublicCount, type PublishApproval, type PublishReview, type ReviewRequest } from "@sololog/core/contract";
import { computed, reactive, ref } from "vue";
import { api } from "../../api/index.ts";
import { confirmDanger } from "../../components/confirm.ts";
import { useDocStore } from "../../stores/doc.ts";
import { useResourcesStore } from "../../stores/resources.ts";
import { useWorkspaceStore } from "../../stores/workspace.ts";

const allColumns = () => LIBRARIES.map(column => column.key);

/** 发布不能走「放弃未保存修改后继续」的离开逻辑。正式资料沿用编辑器的影响确认。 */
async function saveChanges(saveResource: () => Promise<void>): Promise<void> {
  const docs = useDocStore();
  const resources = useResourcesStore();
  if (!await useWorkspaceStore().flush()) throw new Error("收集箱未保存，请处理后再检查。");
  if (resources.editing) await saveResource();
  if (resources.editing) throw new Error("正式资料未保存，请回到编辑器核对。");
  await docs.saveNow();
  if (docs.status === "conflict" || docs.dirty) throw new Error("文章未保存，请先解决冲突或重试保存。");
}

function action(plan: PublishReview | null): string {
  if (!plan) return "开始发布";
  if (plan.fullReview) return "切换至全站更新";
  return plan.stale.length ? "删除旧文件后重新发布" : "开始发布";
}

function request(binding: string, selected: LibraryKey[], plan: PublishReview | null): ReviewRequest {
  if (plan?.fullReview) return { binding, selected: allColumns(), fullReview: true };
  return { binding, selected: [...selected] };
}

function needsPlan(plan: PublishReview | null) {
  return !plan || plan.fullReview;
}

// 点击检查或切换范围时只展示结果。普通发布自动继续，额外清理仍需明确确认。
function canSubmit(before: PublishReview | null, after: PublishReview | null, preview: boolean): after is PublishReview {
  if (preview || !after || after.fullReview || before?.fullReview) return false;
  return !!before || !after.stale.length;
}

async function accept(plan: PublishReview): Promise<PublishApproval | undefined> {
  const approval = { binding: plan.binding, ticket: plan.ticket, confirmed: true as const };
  if (!plan.stale.length) return approval;
  const confirmed = await confirmDanger(
    `删除以下旧文件并重新发布？部署仓库的 Git 历史仍可能保留这些文件。\n${plan.stale.join("\n")}`,
    "删除旧文件", "删除并重新发布",
  );
  if (confirmed) return { ...approval, clean: [...plan.stale] };
}

/** PUB-02 只返回已核对的票据和本人确认的清理路径。选择、关闭、提交后都要重新核对。 */
export function usePublication(binding: string, saveResource: () => Promise<void>) {
  const selected = ref<LibraryKey[]>(allColumns());
  const counts = ref<PublicCount[]>([]);
  const review = ref<PublishReview | null>(null);
  const label = computed(() => action(review.value));
  let revision = Symbol();

  async function load(): Promise<void> {
    counts.value = await api.publish.counts.query({ binding });
  }

  function adjust(): void {
    revision = Symbol();
    review.value = null;
  }

  async function inspect(key: symbol): Promise<void> {
    const input = request(binding, selected.value, review.value);
    selected.value = input.selected;
    const plan = await api.publish.review.mutate(input);
    if (revision !== key) return;
    counts.value = plan.counts;
    review.value = plan;
  }

  async function advance(preview = false): Promise<PublishApproval | undefined> {
    const key = revision;
    try {
      await saveChanges(saveResource);
      if (revision !== key) return;
      const before = review.value;
      if (needsPlan(before)) await inspect(key);
      if (revision !== key || !canSubmit(before, review.value, preview)) return;
      const approval = await accept(review.value);
      if (revision !== key) return;
      if (approval) adjust();
      return approval;
    } catch (error) {
      adjust();
      throw error;
    }
  }

  return reactive({ selected, counts, review, label, load, adjust, advance });
}
