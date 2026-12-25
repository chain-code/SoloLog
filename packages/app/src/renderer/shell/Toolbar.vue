<script setup lang="ts">
import { ElButton, ElProgress, ElTag } from "element-plus";
import { keysOf, runCommand } from "./commands.ts";
import { useNavigation } from "./navigation.ts";
import {
  ChevronLeft,
  ChevronRight,
  CircleAlert,
  CloudUpload,
  LoaderCircle,
  PanelLeft,
  PanelRight,
  Rocket,
  Search,
  Sparkles,
  TriangleAlert,
} from "lucide-vue-next";
import { type Component, computed } from "vue";
import { useDocStore } from "../stores/doc.ts";
import { useJobsStore } from "../stores/jobs.ts";
import ToolbarButton from "./ToolbarButton.vue";

/**
 * WS-02、U-2：统一导航与命令。文章保留目录、保存、冲突和进度，任务状态始终可见。
 */

defineProps<{
  title: string;
  subtitle: string;
  progress: number | null;
  navigationDocked: boolean;
  hasSidebar: boolean;
  inDocs: boolean;
  /** 左边栏固定在左边（不是收着、也不是抽屉）：它的开关在它自己的右上角 */
  sidebarDocked: boolean;
}>();

const docs = useDocStore();
const jobs = useJobsStore();
const { inProjects } = useNavigation();

/** E-3：正在写、刚写完，在标题下面的小字里；「已保存」2 秒后消失（stores/doc.ts） */
const savingText = computed(() => (docs.status === "saving" ? "保存中…" : docs.status === "saved" ? "已保存" : ""));

interface SaveProblem {
  text: string;
  type: "danger" | "warning";
  icon: Component;
  hint: string;
  run: () => void;
}

/** E-3：「保存失败」点了重试，「有冲突」点了重新打开冲突窗口（E-6） */
const saveProblem = computed<SaveProblem | null>(() => {
  switch (docs.status) {
    case "failed":
      return { text: "保存失败", type: "danger", icon: CircleAlert, hint: "点击重试", run: () => void docs.save() };
    case "conflict":
      return { text: "有冲突", type: "warning", icon: TriangleAlert, hint: "这篇文章在外部被改过，点击处理", run: () => void docs.showConflict() };
    default:
      return null;
  }
});
</script>

<template>
  <header class="toolbar drag-region chrome">
    <div class="toolbar-group">
      <ToolbarButton
        v-if="!navigationDocked"
        command="view.navigation"
        :icon="PanelLeft"
        label="显示 / 隐藏主导航"
      />
      <ToolbarButton
        v-if="hasSidebar && !sidebarDocked"
        command="view.sidebar"
        :icon="PanelLeft"
        label="显示 / 隐藏左边栏"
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

    <div class="toolbar-title">
      <span
        class="title"
        :title="title"
      >{{ title }}</span>
      <span
        v-if="subtitle || savingText"
        class="subtitle"
      >
        <span
          v-if="subtitle"
          class="folder"
        >{{ subtitle }}</span>
        <span
          v-if="savingText"
          class="save-status"
        >{{ savingText }}</span>
      </span>
    </div>

    <ElTag
      v-if="saveProblem"
      class="status save-status no-drag"
      disable-transitions
      :type="saveProblem.type"
      :title="saveProblem.hint"
      @click="saveProblem.run()"
    >
      <component :is="saveProblem.icon" />
      {{ saveProblem.text }}
    </ElTag>
    <!-- J-5：点它打开那个任务的面板 -->
    <ElTag
      v-if="jobs.indicator"
      class="status job-status no-drag"
      disable-transitions
      :type="jobs.indicator.tone === 'error' ? 'danger' : 'primary'"
      title="打开任务面板"
      @click="jobs.openJob(jobs.indicator.jobId)"
    >
      <LoaderCircle
        v-if="jobs.indicator.tone === 'running'"
        class="spin"
      />
      <CircleAlert v-else />
      {{ jobs.indicator.text }}
    </ElTag>

    <div class="toolbar-group">
      <ElButton
        class="global-search no-drag"
        aria-label="全局搜索"
        @click="runCommand('search.global')"
      >
        <Search :size="15" /><span>全局搜索</span><kbd>{{ keysOf('search.global') }}</kbd>
      </ElButton>
      <ToolbarButton
        v-if="inDocs"
        command="view.inspector"
        :icon="PanelRight"
        label="显示 / 隐藏右边栏"
      />
      <span class="divider" />
      <ToolbarButton
        command="job.upload"
        :icon="CloudUpload"
        label="上传"
        caption
      />
      <ToolbarButton
        command="job.publish"
        :icon="Rocket"
        label="发布"
        caption
      />
      <ToolbarButton
        v-if="!inProjects"
        command="ai.assistant"
        :icon="Sparkles"
        label="AI 助手"
        caption
      />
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
  gap: 10px;
  height: var(--toolbar-height);
  flex: none;
  /* Windows 的窗口按钮画在右端（titleBarOverlay），给它们让出位置 */
  padding: 0 calc(10px + 100vw - env(titlebar-area-x, 0px) - env(titlebar-area-width, 100vw)) 0 10px;
  border-bottom: 1px solid var(--separator);
  background: var(--window-bg);
}

.global-search {
  width: clamp(140px, 17vw, 242px);
  padding: 0 10px;
  height: 30px;
  border-radius: var(--radius-group);
  margin-right: 6px;
  background: var(--group-bg);
  color: var(--text);
}
.global-search :deep(> span) { width: 100%; gap: 7px; }
.global-search kbd { margin-left: auto; font: inherit; font-size: var(--font-size-small); opacity: .65; }
@media (max-width: 1100px) {
  .global-search { width: auto; }
  .global-search kbd { display: none; }
}
@media (max-width: 800px) {
  .global-search span { display: none; }
  .global-search { padding: 0 7px; margin: 0; }
}

.toolbar-group {
  display: flex;
  align-items: center;
  gap: 2px;
  flex: none;
}

.divider {
  width: 1px;
  height: 18px;
  margin: 0 6px;
  background: var(--separator);
}

@media (max-width: 1150px) {
  .toolbar { gap: 4px; }
  .toolbar-group { gap: 0; }
  .divider { display: none; }
}

.toolbar-title {
  display: flex;
  flex: 1;
  flex-direction: column;
  min-width: 0;
  line-height: 1.3;
}

.title {
  overflow: hidden;
  font-size: var(--font-size-lead);
  font-weight: 600;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.subtitle {
  display: flex;
  min-width: 0;
  color: var(--text-secondary);
  font-size: var(--font-size-tiny);
  white-space: nowrap;
}

.folder {
  overflow: hidden;
  text-overflow: ellipsis;
}

.subtitle .save-status {
  flex: none;
}

.subtitle .save-status::before {
  margin: 0 5px;
  content: "—";
}

.status {
  flex: none;
  cursor: pointer;
}

.status :deep(.el-tag__content) {
  display: inline-flex;
  align-items: center;
  gap: 4px;
}

.status svg {
  width: 12px;
  height: 12px;
}

.spin {
  animation: spin 1s linear infinite;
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
