<script setup lang="ts">
import { useMediaQuery } from "@vueuse/core";
import { ElDropdown, ElDropdownItem, ElDropdownMenu, ElProgress, ElSegmented, ElTag } from "element-plus";
import {
  Archive,
  ChevronLeft,
  ChevronRight,
  CloudUpload,
  Ellipsis,
  ExternalLink,
  LoaderCircle,
  PanelLeft,
  PanelRight,
  Rocket,
  RotateCw,
  Save,
  Undo2,
} from "lucide-vue-next";
import { computed } from "vue";
import { useJobsStore } from "../stores/jobs.ts";
import type { Mode } from "../stores/ui.ts";
import { availability, runCommand } from "./commands.ts";
import { NARROW_QUERY } from "./layout.ts";
import ToolbarButton from "./ToolbarButton.vue";

/**
 * 工具栏（U-2），和标题栏合一：左边是边栏开关、后退、前进；中间是文章标题、编辑状态和任务状态；
 * 右边是阅读 / 编辑切换、编辑模式的保存 / 重置 / Typora、上传、发布、备份、重新加载、右边栏开关和「更多」菜单。
 * 窄窗口（U-5）只留保存和「更多」，其余进「更多」菜单。空白处能拖动窗口。
 */
const props = defineProps<{
  title: string;
  subtitle: string;
  progress: number | null;
  sidebarOpen: boolean;
  inspectorOpen: boolean;
  mode: Mode;
  dirty: boolean;
}>();

/** E-1 编辑状态：阅读模式「只读」，编辑模式「编辑」，有未保存修改时「未保存」 */
const status = computed(() => {
  if (props.dirty) return { text: "未保存", type: "warning" as const };
  return props.mode === "edit" ? { text: "编辑", type: "primary" as const } : { text: "只读", type: "info" as const };
});

const jobs = useJobsStore();
const narrow = useMediaQuery(NARROW_QUERY);

/** J-5：点「异常」「上传中」打开那个任务的面板 */
function openIndicatedJob(): void {
  const id = jobs.indicator.jobId;
  if (id) {
    jobs.openJob(id);
  }
}

const modeOptions = [
  { label: "阅读", value: "read" },
  { label: "编辑", value: "edit" },
];

const modeModel = computed({
  get: () => props.mode,
  set: (value: Mode) => {
    if (value !== props.mode) {
      runCommand("mode.toggle");
    }
  },
});

/** 「更多」菜单里的全部操作（U-2）；不可用的灰掉，鼠标移上去显示原因 */
const moreItems = [
  { command: "doc.save", label: "保存" },
  { command: "doc.reset", label: "重置修改" },
  { command: "doc.typora", label: "用 Typora 打开" },
  { command: "mode.toggle", label: "切换阅读 / 编辑", divided: true },
  { command: "search.quickOpen", label: "快速打开…", divided: true },
  { command: "search.focus", label: "全文搜索" },
  { command: "capture.open", label: "快速记录…" },
  { command: "command.palette", label: "命令面板…" },
  { command: "ai.assistant", label: "AI 助手", divided: true },
  { command: "ai.assist.menu", label: "AI 写作…" },
  { command: "ai.organize", label: "AI 整理建议…" },
  { command: "job.embed", label: "生成向量…" },
  { command: "job.upload", label: "上传…", divided: true },
  { command: "job.publish", label: "发布…" },
  { command: "job.backup", label: "备份…" },
  { command: "jobs.recent", label: "查看最近的任务…" },
  { command: "app.reload", label: "重新加载", divided: true },
  { command: "view.sidebar", label: "显示 / 隐藏左边栏", divided: true },
  { command: "view.inspector", label: "显示 / 隐藏右边栏" },
  { command: "app.settings", label: "设置…", divided: true },
];

function tipOf(command: string): string | undefined {
  const state = availability(command);
  return state === true ? undefined : state;
}
</script>

<template>
  <header class="toolbar drag-region chrome">
    <div class="toolbar-group">
      <ToolbarButton
        command="view.sidebar"
        :icon="PanelLeft"
        label="显示 / 隐藏左边栏"
        :active="sidebarOpen"
      />
      <ToolbarButton
        command="nav.back"
        :icon="ChevronLeft"
        label="后退"
      />
      <ToolbarButton
        command="nav.forward"
        :icon="ChevronRight"
        label="前进"
      />
    </div>

    <div
      class="toolbar-title"
      :title="subtitle"
    >
      <span class="title-row">
        <span class="title">{{ title }}</span>
        <ElTag
          class="status"
          size="small"
          round
          :type="status.type"
          effect="light"
        >
          {{ status.text }}
        </ElTag>
        <ElTag
          class="job-status no-drag"
          :class="[`tone-${jobs.indicator.tone}`, { clickable: jobs.indicator.jobId }]"
          size="small"
          round
          :type="jobs.indicator.tone === 'error' ? 'danger' : jobs.indicator.tone === 'running' ? 'primary' : 'info'"
          effect="plain"
          :title="jobs.indicator.jobId ? '打开任务面板' : '没有正在执行的任务'"
          @click="openIndicatedJob"
        >
          <LoaderCircle
            v-if="jobs.indicator.tone === 'running'"
            class="spin"
          />
          {{ jobs.indicator.text }}
        </ElTag>
      </span>
      <span
        v-if="subtitle"
        class="subtitle"
      >{{ subtitle }}</span>
    </div>

    <div class="toolbar-group">
      <ElSegmented
        v-model="modeModel"
        class="mode-switch"
        size="small"
        :options="modeOptions"
      />
      <ToolbarButton
        v-if="mode === 'edit'"
        command="doc.save"
        :icon="Save"
        label="保存"
        hint="保存（Ctrl+S）"
      />
      <template v-if="!narrow">
        <template v-if="mode === 'edit'">
          <ToolbarButton
            command="doc.reset"
            :icon="Undo2"
            label="重置修改"
          />
          <ToolbarButton
            command="doc.typora"
            :icon="ExternalLink"
            label="用 Typora 打开"
          />
        </template>
        <span class="toolbar-divider" />
        <ToolbarButton
          command="job.upload"
          :icon="CloudUpload"
          label="上传"
          hint="上传：把内容仓库的改动推送到远端"
        />
        <ToolbarButton
          command="job.publish"
          :icon="Rocket"
          label="发布"
          hint="发布：构建博客并推送部署仓库"
        />
        <ToolbarButton
          command="job.backup"
          :icon="Archive"
          label="备份"
          hint="备份：把内容仓库复制一份"
        />
        <ToolbarButton
          command="app.reload"
          :icon="RotateCw"
          label="重新加载"
          hint="重新读取设置、目录和当前文章"
        />
        <ToolbarButton
          command="view.inspector"
          :icon="PanelRight"
          label="显示 / 隐藏右边栏"
          :active="inspectorOpen"
        />
      </template>
      <ElDropdown
        trigger="click"
        placement="bottom-end"
        @command="(command: string) => runCommand(command)"
      >
        <span
          class="more-button no-drag"
          role="button"
          tabindex="0"
          aria-label="更多"
        >
          <Ellipsis />
        </span>
        <template #dropdown>
          <ElDropdownMenu>
            <ElDropdownItem
              v-for="item in moreItems"
              :key="item.command"
              :command="item.command"
              :divided="item.divided"
              :disabled="availability(item.command) !== true"
              :title="tipOf(item.command)"
            >
              {{ item.label }}
            </ElDropdownItem>
          </ElDropdownMenu>
        </template>
      </ElDropdown>
    </div>

    <!-- R-4 阅读进度：工具栏下沿的细线 -->
    <ElProgress
      v-if="progress !== null"
      class="reading-progress"
      :percentage="progress"
      :show-text="false"
      :stroke-width="2"
      aria-label="阅读进度"
    />
  </header>
</template>

<style scoped>
.toolbar {
  position: relative;
  display: flex;
  align-items: center;
  gap: 12px;
  height: var(--toolbar-height);
  flex: none;
  /* Windows 的窗口按钮画在右端（titleBarOverlay），给它们让出位置 */
  padding: 0 calc(12px + 100vw - env(titlebar-area-x, 0px) - env(titlebar-area-width, 100vw)) 0 12px;
  border-bottom: 1px solid var(--separator);
  background: var(--toolbar-bg);
  backdrop-filter: saturate(180%) blur(20px);
}

.toolbar-group {
  display: flex;
  align-items: center;
  gap: 2px;
  flex: none;
}

.toolbar-title {
  display: flex;
  flex-direction: column;
  justify-content: center;
  flex: 1;
  min-width: 0;
  line-height: 1.25;
}

.title-row {
  display: flex;
  align-items: center;
  gap: 6px;
  min-width: 0;
}

.title {
  overflow: hidden;
  color: var(--text);
  font-size: var(--font-size-ui);
  font-weight: 600;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.status {
  flex: none;
}

.job-status {
  flex: none;
  gap: 4px;
}

.job-status.clickable {
  cursor: pointer;
}

.job-status.tone-idle {
  color: var(--text-tertiary);
}

.job-status :deep(.el-tag__content) {
  display: inline-flex;
  align-items: center;
  gap: 4px;
}

.spin {
  width: 12px;
  height: 12px;
  animation: spin 1s linear infinite;
}

@keyframes spin {
  to {
    transform: rotate(360deg);
  }
}

.toolbar-divider {
  width: 1px;
  height: 16px;
  margin: 0 4px;
  background: var(--separator);
}

.subtitle {
  overflow: hidden;
  color: var(--text-secondary);
  font-size: var(--font-size-tiny);
  text-overflow: ellipsis;
  white-space: nowrap;
}

.mode-switch {
  margin-right: 6px;
}

.more-button {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 30px;
  height: 28px;
  border-radius: var(--radius-sm);
  color: var(--text-secondary);
  cursor: pointer;
}

.more-button:hover,
.more-button:focus-visible {
  background: var(--hover);
  color: var(--text);
}

.more-button svg {
  width: 17px;
  height: 17px;
}

.reading-progress {
  position: absolute;
  left: 0;
  right: 0;
  bottom: -1px;
  pointer-events: none;
}

.reading-progress :deep(.el-progress-bar__outer) {
  border-radius: 0;
  background: transparent;
}

.reading-progress :deep(.el-progress-bar__inner) {
  border-radius: 0;
}
</style>
