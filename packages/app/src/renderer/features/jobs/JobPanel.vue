<script setup lang="ts">
import { JOB_NAMES, JOB_STAGES, type JobKind, type JobPath } from "@sololog/core/contract";
import { ElAlert, ElButton, ElDialog, ElMessageBox, ElProgress, ElStep, ElSteps } from "element-plus";
import { computed, ref } from "vue";
import { api, busyJobId, errorCode, messageOf } from "../../api/index.ts";
import { confirmDanger } from "../../components/confirm.ts";
import LogView from "../../components/LogView.vue";
import { useDocStore } from "../../stores/doc.ts";
import { useJobsStore } from "../../stores/jobs.ts";
import { useVaultStore } from "../../stores/vault.ts";
import ChangesList from "./ChangesList.vue";
import PrivateFindings from "./PrivateFindings.vue";

/**
 * 任务面板（J-1）：上传、发布、备份、生成向量（A-8）共用。说明和用到的路径、阶段条、结果消息、实时日志、主按钮；
 * 运行中可以取消（J-4）。关掉面板任务照常跑，再打开接着显示它。
 */
const jobs = useJobsStore();
const docs = useDocStore();
const vault = useVaultStore();

const INTRO: Record<JobKind, string> = {
  upload: "把内容仓库的改动提交并推送到远端：git pull、add、commit、push。",
  publish: "在 Hugo 工程里构建站点，检查私有文章没有进站点，再把部署仓库提交并推送到远端。",
  backup: "把内容仓库整个复制一份到备份目录（含 .git），每次一个新文件夹。",
  embed: "把每篇文章按小节切成片段，送去向量服务生成向量，存在这台电脑上（语义搜索、问答的检索用）。只处理新的和改过的，删掉的文章的向量一并删除；中途失败、取消，已经生成的留着，下次接着做。",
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

/** 还没跑过时按现在的设置显示路径；跑过的显示它开始时用的 */
const paths = computed<JobPath[]>(() => {
  if (job.value) {
    return job.value.paths;
  }
  const settings = vault.view?.settings;
  const value = (path: string | undefined) => path ?? "";
  switch (kind.value) {
    case "upload":
      return [{ label: "内容仓库", path: value(settings?.vaultPath) }];
    case "publish":
      return [
        { label: "Hugo 工程", path: value(settings?.hugoProjectPath) },
        { label: "部署仓库", path: value(settings?.deployRepoPath) },
      ];
    case "backup":
      return [
        { label: "内容仓库", path: value(settings?.vaultPath) },
        { label: "备份目录", path: value(settings?.backupRootPath) },
      ];
    case "embed":
      return [
        { label: "内容仓库", path: value(settings?.vaultPath) },
        { label: "向量服务", path: value(settings?.ai.embedBaseUrl) },
      ];
  }
  return [];
});

const stages = computed(() => job.value?.stages ?? [...JOB_STAGES[kind.value]]);
/** 跳过的阶段（没有要提交的、没有要推送的）：标成灰的「跳过」，不算完成（J-1） */
const skipped = computed(() => new Set(job.value?.skipped ?? []));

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
  return job.value?.status === "success" ? `再次${name.value}` : `开始${name.value}`;
});

const privateCheck = computed(() => {
  const check = job.value?.result.privateCheck;
  return job.value?.status === "failed" && check && check.findings.length > 0 ? check : null;
});

/** 生成向量的进度（A-8）：已处理 / 要生成的片段数 */
const embedProgress = computed(() => {
  const progress = job.value?.result.embed;
  return progress && progress.total > 0 ? { ...progress, percent: Math.round((progress.done / progress.total) * 100) } : null;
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
  // 通用规则 3：上传、发布前有未保存的修改先问（P-1、P-4）；备份、生成向量只读文件，不用问
  if ((kind.value === "upload" || kind.value === "publish") && !(await docs.confirmDiscard())) {
    return;
  }
  starting.value = true;
  startError.value = "";
  try {
    await jobs.start(kind.value);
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
  // 删完接着发布：和「开始发布」一样，有未保存的修改先问（通用规则 3）
  if (!current || files.length === 0 || !(await docs.confirmDiscard())) {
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
    width="680px"
    align-center
    class="job-panel"
  >
    <p class="intro">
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

    <ElSteps
      class="stages"
      :active="activeStep"
      finish-status="success"
      :process-status="processStatus"
      simple
    >
      <ElStep
        v-for="stage in stages"
        :key="stage"
        :title="skipped.has(stage) ? `${stage}（跳过）` : stage"
        :status="skipped.has(stage) ? 'wait' : ''"
      />
    </ElSteps>

    <ChangesList
      v-if="kind === 'upload' && !running"
      :reload-key="changesKey"
    />

    <div
      v-if="kind === 'embed' && embedProgress"
      class="embed-progress"
    >
      <ElProgress
        :percentage="embedProgress.percent"
        :stroke-width="6"
        :show-text="false"
      />
      <span>已处理 {{ embedProgress.done }} / {{ embedProgress.total }} 个片段</span>
    </div>

    <ElAlert
      v-if="startError"
      class="result"
      type="error"
      :title="startError"
      :closable="false"
      show-icon
    />
    <ElAlert
      v-else-if="job && !running && job.message"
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
      <p
        v-if="job.result.snapshotPath"
        class="detail"
      >
        备份目录：{{ job.result.snapshotPath }}
      </p>
    </ElAlert>

    <PrivateFindings
      v-if="privateCheck"
      :check="privateCheck"
      :busy="deleting"
      @delete-stale="deleteStale"
    />

    <LogView
      :lines="job?.logs ?? []"
      :empty-text="`点击“开始${name}”后显示实时日志`"
    />

    <template #footer>
      <ElButton
        v-if="running"
        @click="cancel"
      >
        取消{{ name }}
      </ElButton>
      <ElButton
        type="primary"
        :loading="running || starting"
        :disabled="running || starting || deleting"
        @click="start"
      >
        {{ mainLabel }}
      </ElButton>
    </template>
  </ElDialog>
</template>

<style scoped>
.intro {
  margin: 0 0 10px;
  color: var(--text-secondary);
  font-size: var(--font-size-small);
}

.paths {
  display: grid;
  grid-template-columns: auto 1fr;
  gap: 4px 12px;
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
  color: var(--text);
}

.paths dd.unset {
  color: var(--warning);
}

.stages {
  margin-bottom: 14px;
}

.result {
  margin-bottom: 12px;
}

.embed-progress {
  display: flex;
  align-items: center;
  gap: 12px;
  margin-bottom: 12px;
  color: var(--text-secondary);
  font-size: var(--font-size-small);
}

.embed-progress .el-progress {
  flex: 1;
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
