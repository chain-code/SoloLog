<script setup lang="ts">
import { JOB_NAMES, type JobState, type JobStatus } from "@sololog/core/contract";
import { ElDialog, ElTable, ElTableColumn, ElTag } from "element-plus";
import { useJobsStore } from "../../stores/jobs.ts";

/** J-6 最近的任务：应用这次运行期间最近 30 个任务；点一个打开它的面板 */
const jobs = useJobsStore();

const STATUS: Record<JobStatus, { label: string; type: "primary" | "success" | "danger" | "warning" | "info" }> = {
  running: { label: "运行中", type: "primary" },
  success: { label: "成功", type: "success" },
  failed: { label: "失败", type: "danger" },
  conflict: { label: "冲突", type: "warning" },
  cancelled: { label: "已取消", type: "info" },
};

const clock = new Intl.DateTimeFormat("zh-CN", {
  month: "2-digit",
  day: "2-digit",
  hour: "2-digit",
  minute: "2-digit",
  second: "2-digit",
  hour12: false,
});

function openJob(row: JobState): void {
  jobs.recentOpen = false;
  jobs.openJob(row.id);
}
</script>

<template>
  <ElDialog
    v-model="jobs.recentOpen"
    title="最近的任务"
    width="680px"
    align-center
  >
    <ElTable
      :data="jobs.all"
      max-height="420"
      empty-text="应用这次运行以来还没有任务"
      row-class-name="recent-row"
      @row-click="openJob"
    >
      <ElTableColumn
        label="任务"
        width="72"
      >
        <template #default="{ row }">
          {{ JOB_NAMES[(row as JobState).kind] }}
        </template>
      </ElTableColumn>
      <ElTableColumn
        label="状态"
        width="88"
      >
        <template #default="{ row }">
          <ElTag
            size="small"
            :type="STATUS[(row as JobState).status].type"
            disable-transitions
          >
            {{ STATUS[(row as JobState).status].label }}
          </ElTag>
        </template>
      </ElTableColumn>
      <ElTableColumn
        label="开始时间"
        width="132"
      >
        <template #default="{ row }">
          {{ clock.format((row as JobState).startedAt) }}
        </template>
      </ElTableColumn>
      <ElTableColumn
        label="结果"
        show-overflow-tooltip
      >
        <template #default="{ row }">
          {{ (row as JobState).message ?? "" }}
        </template>
      </ElTableColumn>
    </ElTable>
  </ElDialog>
</template>

<style scoped>
:deep(.recent-row) {
  cursor: pointer;
}
</style>
