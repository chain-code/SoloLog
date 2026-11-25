<script setup lang="ts">
import type { JobLogLevel, JobLogLine } from "@sololog/core/contract";
import { nextTick, ref, watch } from "vue";

/**
 * 任务日志（J-3）：每行有时间（时:分:秒）和级别，级别用颜色区分；新日志出现时自动滚到底。
 */
const props = defineProps<{ lines: JobLogLine[]; emptyText: string }>();

const box = ref<HTMLElement | null>(null);
const clock = new Intl.DateTimeFormat("zh-CN", { hour: "2-digit", minute: "2-digit", second: "2-digit", hour12: false });

const LEVEL_NAMES: Record<JobLogLevel, string> = {
  command: "命令",
  stdout: "输出",
  stderr: "错误输出",
  info: "提示",
  warn: "注意",
  success: "成功",
  error: "失败",
};

watch(
  () => props.lines.at(-1)?.seq,
  async () => {
    await nextTick();
    if (box.value) {
      box.value.scrollTop = box.value.scrollHeight;
    }
  },
  { immediate: true },
);
</script>

<template>
  <div
    ref="box"
    class="log-view"
    role="log"
    aria-live="polite"
  >
    <p
      v-if="lines.length === 0"
      class="empty"
    >
      {{ emptyText }}
    </p>
    <p
      v-for="line in lines"
      :key="line.seq"
      :class="['line', `level-${line.level}`]"
      :title="LEVEL_NAMES[line.level]"
    >
      <span class="time">{{ clock.format(line.time) }}</span>
      <span class="text">{{ line.text }}</span>
    </p>
  </div>
</template>

<style scoped>
.log-view {
  height: 240px;
  overflow-y: auto;
  padding: 8px 10px;
  border: 1px solid var(--separator);
  border-radius: var(--radius-sm);
  background: var(--control-bg);
  font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
  font-size: var(--font-size-tiny);
  line-height: 1.6;
}

.empty {
  margin: 0;
  color: var(--text-tertiary);
  font-family: var(--font-ui);
}

.line {
  display: flex;
  gap: 10px;
  margin: 0;
  white-space: pre-wrap;
  word-break: break-all;
}

.time {
  flex: none;
  color: var(--text-tertiary);
}

.text {
  min-width: 0;
  color: var(--text);
}

.level-command .text {
  color: var(--accent);
  font-weight: 600;
}

.level-stdout .text {
  color: var(--text-secondary);
}

.level-stderr .text {
  color: var(--warning);
}

.level-warn .text {
  color: var(--warning);
}

.level-success .text {
  color: var(--success);
}

.level-error .text {
  color: var(--danger);
}
</style>
