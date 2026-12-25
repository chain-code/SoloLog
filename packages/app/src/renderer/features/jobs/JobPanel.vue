<script setup lang="ts">
import { JOB_NAMES, JOB_STAGES, type JobKind, type JobPath } from "@sololog/core/contract";
import { ElAlert, ElButton, ElDialog, ElMessageBox, ElStep, ElSteps } from "element-plus";
import { computed, ref, watch } from "vue";
import { api, busyJobId, errorCode, messageOf } from "../../api/index.ts";
import { confirmDanger } from "../../components/confirm.ts";
import LogView from "../../components/LogView.vue";
import { useDocStore } from "../../stores/doc.ts";
import { useJobsStore } from "../../stores/jobs.ts";
import { useUiStore } from "../../stores/ui.ts";
import { useVaultStore } from "../../stores/vault.ts";
import { useWorkspaceStore } from "../../stores/workspace.ts";
import ChangesList from "./ChangesList.vue";
import PrivateFindings from "./PrivateFindings.vue";
import PublicationScope from "./PublicationScope.vue";

/**
 * 任务面板（J-1）：上传、发布共用。说明和用到的路径、阶段条、结果消息、实时日志、主按钮；
 * 运行中可以取消（J-4）。关掉面板任务照常跑，再打开接着显示它。
 */
defineProps<{ saveResource: () => Promise<void> }>();
const jobs = useJobsStore();
const workspace = useWorkspaceStore();
const ui = useUiStore();
const docs = useDocStore();
const vault = useVaultStore();

const INTRO: Record<JobKind, string> = {
  upload: "按 Git 变更上传，新增文件遵守 .gitignore。已跟踪的文件仍会同步。上传不会发布站点。",
  publish: "在 Hugo 工程里构建站点，检查私有文章没有进站点，再把部署仓库提交并推送到远端。",
};

const open = computed({
  get: () => jobs.panel !== null,
  set: (value) => {
    if (!value) {
      jobs.panel = null;
    }
  },
});
const kind = computed<JobKind>(() => jobs.panel?.kind ?? "upload");
const name = computed(() => JOB_NAMES[kind.value]);
const job = computed(() => (jobs.panel?.jobId ? (jobs.jobs[jobs.panel.jobId] ?? null) : null));
const running = computed(() => job.value?.status === "running");
const starting = ref(false);
const deleting = ref(false);
const startError = ref("");
const changes = ref<InstanceType<typeof ChangesList>>();
const publication = ref<InstanceType<typeof PublicationScope>>();
const managed = computed(() => kind.value === "publish" && !!workspace.list.sourceId);
const sourceError = computed(() => kind.value === "publish" && !managed.value && workspace.list.problem);
watch([open, kind], () => { startError.value = ""; });

function openSiteSettings(): void {
  open.value = false;
  ui.openSettings("site");
}

/** 运行中显示任务启动时的路径。受管发布空闲时显示当前部署目标。 */
const paths = computed<JobPath[]>(() => {
  if (job.value && (!managed.value || running.value)) {
    return job.value.paths;
  }
  const settings = vault.view?.settings;
  const value = (path: string | undefined) => path ?? "";
  if (kind.value === "upload") return [{ label: "内容仓库", path: value(settings?.vaultPath) }];
  return [
    ...(managed.value ? [{ label: "部署目标", path: publication.value?.target || settings?.deployRepoUrl || "检查时核对部署仓库的远端" }] : []),
    { label: "Hugo 工程", path: value(settings?.hugoProjectPath) },
    { label: "部署仓库", path: value(settings?.deployRepoPath) },
  ];
});

const stages = computed(() => job.value?.stages ?? [...JOB_STAGES[kind.value]]);
/** 跳过的阶段（没有要提交的、没有要推送的）：标成灰的「跳过」，不算完成（J-1） */
const skipped = computed(() => new Set(job.value?.skipped ?? []));
const phaseNames: Record<string, string> = { build: "构建", check: "私有检查", add: "暂存", commit: "提交", push: "推送" };

function stageTitle(stage: string): string {
  const text = managed.value ? phaseNames[stage] ?? stage : stage;
  return skipped.value.has(stage) ? `${text}（跳过）` : text;
}

/** 阶段条：已经到达的点亮。跑完的连当前这一步一起算完成；失败、冲突的那一步标红；取消的那一步灰掉 */
const activeStep = computed(() => {
  const current = job.value;
  if (!current?.stage) {
    // 还没进入任何阶段（没跑过，或者检查路径时就失败了）：一个都不点亮
    return -1;
  }
  const index = stages.value.indexOf(current.stage);
  return current.status === "success" ? index + 1 : index;
});
const processStatus = computed(() => {
  switch (job.value?.status) {
    case "failed":
    case "conflict":
      return "error";
    case "cancelled":
      return "wait";
    default:
      return "process";
  }
});

const ALERT_TYPES = { success: "success", failed: "error", conflict: "warning", cancelled: "info" } as const;
const alertType = computed(() => (job.value && job.value.status !== "running" ? ALERT_TYPES[job.value.status] : "info"));

const mainLabel = computed(() => {
  if (running.value) return "执行中...";
  if (managed.value) return publication.value?.label ?? "检查公开范围";
  return job.value?.status === "success" ? `再次${name.value}` : `开始${name.value}`;
});

const privateCheck = computed(() => {
  const check = job.value?.result.privateCheck;
  return job.value?.status === "failed" && check && check.findings.length > 0 ? check : null;
});

/** 上传面板里的改动列表：任务结束、换了任务时重新读 */
const changesKey = computed(() => `${job.value?.id ?? "none"}:${job.value?.status ?? ""}`);

/** J-2：要用的仓库正被别的任务占用时，提示并可以直接查看那个任务 */
async function showBusy(error: unknown): Promise<void> {
  const holder = busyJobId(error);
  try {
    await ElMessageBox.confirm(messageOf(error), `${name.value}暂时不能开始`, {
      type: "info",
      confirmButtonText: "查看那个任务",
      cancelButtonText: "关闭",
    });
    if (holder) {
      jobs.openJob(holder);
    }
  } catch {
    // 关闭
  }
}

async function start(): Promise<void> {
  starting.value = true;
  startError.value = "";
  try {
    if (managed.value) {
      const approval = await publication.value?.advance();
      if (approval) await jobs.start("publish", undefined, approval);
      return;
    }
    // 通用规则 3：上传、发布前先存好，不然提交的是旧内容；存不进去才问（P-1、P-4）
    if (!await workspace.flush() || !(await docs.flushBeforeLeave())) {
      return;
    }
    const review = kind.value === "upload" ? changes.value?.approval : undefined;
    if (kind.value === "upload" && !review) return;
    await jobs.start(kind.value, review);
  } catch (error) {
    if (errorCode(error) === "busy") {
      await showBusy(error);
    } else {
      startError.value = messageOf(error, `${name.value}没能开始`);
    }
  } finally {
    starting.value = false;
  }
}

async function cancel(): Promise<void> {
  if (job.value) {
    try {
      await jobs.cancel(job.value.id);
    } catch (error) {
      startError.value = messageOf(error, "取消失败");
    }
  }
}

/** P-5：只删列出的旧文件，然后重新发布 */
async function deleteStale(files: string[]): Promise<void> {
  const current = job.value;
  // 删完接着发布：和「开始发布」一样先存好（通用规则 3）
  if (!current || files.length === 0 || !(await docs.flushBeforeLeave())) {
    return;
  }
  const confirmed = await confirmDanger(
    `删除部署仓库里这 ${files.length} 个以前留下的文件，然后重新发布？它们仍然会留在部署仓库的 git 历史里。`,
    "删除旧文件",
    "删除并重新发布",
  );
  if (!confirmed) {
    return;
  }
  deleting.value = true;
  startError.value = "";
  try {
    await api.publish.deleteStale.mutate({ jobId: current.id, files });
    await jobs.start("publish");
  } catch (error) {
    if (errorCode(error) === "busy") {
      await showBusy(error);
    } else {
      startError.value = messageOf(error, "删除旧文件失败");
    }
  } finally {
    deleting.value = false;
  }
}
</script>

<template>
  <ElDialog
    v-model="open"
    :title="name"
    :width="managed ? 'min(760px, 94vw)' : '660px'"
    align-center
    class="job-panel"
    :class="{ managed }"
  >
    <p
      v-if="!managed && !sourceError"
      class="intro"
    >
      {{ INTRO[kind] }}
    </p>
    <dl class="paths">
      <template
        v-for="item in paths"
        :key="item.label"
      >
        <dt>{{ item.label }}</dt>
        <dd :class="{ unset: !item.path }">
          {{ item.path || "未设置，请先在设置里选择" }}
        </dd>
      </template>
    </dl>
    <ElButton
      v-if="kind === 'publish' && !running && !sourceError && (managed || paths.some((item) => !item.path) || !vault.view?.settings.deployRepoUrl)"
      link
      type="primary"
      @click="openSiteSettings"
    >
      设置站点发布
    </ElButton>

    <ElSteps
      v-if="!publication?.target"
      class="stages"
      :active="activeStep"
      finish-status="success"
      :process-status="processStatus"
      simple
    >
      <ElStep
        v-for="stage in stages"
        :key="stage"
        :title="stageTitle(stage)"
        :status="skipped.has(stage) ? 'wait' : ''"
      />
    </ElSteps>

    <PublicationScope
      v-if="open && managed && !running"
      :key="workspace.list.binding"
      ref="publication"
      :binding="workspace.list.binding"
      :save-resource="saveResource"
      :busy="starting"
    />

    <ChangesList
      v-if="open && kind === 'upload' && !running"
      ref="changes"
      :reload-key="changesKey"
    />

    <ElAlert
      v-if="sourceError || startError"
      class="result"
      type="error"
      :title="sourceError || startError"
      :closable="false"
      show-icon
    />
    <ElAlert
      v-else-if="job && !running && job.message && !publication?.target"
      class="result"
      :type="alertType"
      :title="job.message"
      :closable="false"
      show-icon
    >
      <p
        v-if="job.result.commitMessage && job.status === 'success'"
        class="detail"
      >
        提交信息：{{ job.result.commitMessage }}
      </p>
      <template v-if="job.result.conflictFiles?.length">
        <p class="detail">
          冲突的文件（请先手动解决，再重新上传）：
        </p>
        <ul class="detail-list">
          <li
            v-for="file in job.result.conflictFiles"
            :key="file"
          >
            {{ file }}
          </li>
        </ul>
        <template v-if="job.result.conflictNotes?.length">
          <p class="detail">
            其中这些没法在文件里改：
          </p>
          <ul class="detail-list">
            <li
              v-for="note in job.result.conflictNotes"
              :key="note"
            >
              {{ note }}
            </li>
          </ul>
        </template>
      </template>
    </ElAlert>

    <PrivateFindings
      v-if="privateCheck && !managed && !sourceError"
      :check="privateCheck"
      :busy="deleting"
      @delete-stale="deleteStale"
    />

    <LogView
      v-if="(!managed || job) && !publication?.target && !sourceError"
      :lines="job?.logs ?? []"
      :empty-text="`点击“开始${name}”后显示实时日志`"
    />

    <template #footer>
      <ElButton
        v-if="managed && running"
        @click="open = false"
      >
        后台继续
      </ElButton>
      <ElButton
        v-if="running"
        @click="cancel"
      >
        取消{{ name }}
      </ElButton>
      <ElButton
        type="primary"
        :loading="running || starting"
        :disabled="running || starting || deleting || !!sourceError || (kind === 'upload' && !changes?.approval) || (managed && !publication?.ready)"
        @click="start"
      >
        {{ mainLabel }}
      </ElButton>
    </template>
  </ElDialog>
</template>

<style scoped>
.managed :deep(.el-dialog__body) {
  max-height: calc(100vh - 156px);
  overflow-y: auto;
}

.managed .stages {
  margin-top: 12px;
}

.intro {
  margin: 0 0 8px;
  color: var(--text-secondary);
  font-size: var(--font-size-small);
}

.paths {
  display: grid;
  grid-template-columns: auto 1fr;
  gap: 2px 12px;
  margin: 0 0 14px;
  font-size: var(--font-size-small);
}

.paths dt {
  color: var(--text-secondary);
}

.paths dd {
  min-width: 0;
  margin: 0;
  overflow-wrap: anywhere;
  user-select: text;
}

.paths dd.unset {
  color: var(--warning-text);
}

/* 阶段条：圆点加连线，做完的打绿勾 */
.stages {
  counter-reset: stage;
  margin-bottom: 14px;
  padding: 0;
  background: transparent;
}

.stages :deep(.el-step__icon) {
  width: 18px;
  height: 18px;
  border: 0;
  border-radius: var(--radius-pill);
  background: var(--fill);
  color: var(--text-secondary);
  font-size: var(--font-size-tiny);
  font-weight: 600;
  counter-increment: stage;
}

.stages :deep(.el-step__icon:not(:has(.el-icon)))::before {
  content: counter(stage);
}

.stages :deep(.el-step__icon .el-icon) {
  font-size: var(--font-size-tiny);
}

.stages :deep(.is-process > .el-step__icon) {
  background: var(--accent);
  color: var(--text-on-accent);
}

.stages :deep(.is-success > .el-step__icon) {
  background: var(--success);
  color: var(--text-on-accent);
}

.stages :deep(.is-error > .el-step__icon) {
  background: var(--danger);
  color: var(--text-on-accent);
}

.stages :deep(.el-step__head) {
  padding-right: 6px;
}

.stages :deep(.el-step__title) {
  max-width: none;
  color: var(--text-secondary);
  font-size: var(--font-size-small);
  font-weight: normal;
  line-height: 18px;
}

.stages :deep(.el-step__title.is-process) {
  color: var(--text);
  font-weight: 600;
}

.stages :deep(.el-step__arrow::before) {
  position: static;
  width: 100%;
  height: 2px;
  margin: 0 8px;
  background: var(--fill);
  transform: none;
}

.stages :deep(.el-step:has(> .is-success) .el-step__arrow::before) {
  background: var(--success);
}

.stages :deep(.el-step__arrow::after) {
  display: none;
}

.result {
  margin-bottom: 12px;
}

.detail {
  margin: 4px 0 0;
  overflow-wrap: anywhere;
}

.detail-list {
  margin: 2px 0 0;
  padding-left: 18px;
}

.result :deep(.el-alert__title) {
  white-space: pre-wrap;
  overflow-wrap: anywhere;
}
</style>
