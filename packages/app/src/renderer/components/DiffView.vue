<script setup lang="ts">
import { html } from "diff2html";
import "diff2html/bundles/css/diff2html.min.css";
import { ColorSchemeType } from "diff2html/lib/types";
import { computed } from "vue";

/**
 * 差异视图：把 unified diff（git diff 的输出，或 textPatch 生成的补丁）交给 diff2html 画成表格。
 * 保存冲突（E-6）、未上传的改动（P-3）都用它。只有浅色（U-1）。
 * 给了 labels（两段文字的名字）时不显示 diff2html 的文件头，在上面写明「−」「＋」各是哪一边。
 * 正文是 Markdown，一段就是一行：长行折行显示，不横向滚动。
 */
const props = withDefaults(defineProps<{ patch: string; layout?: "side-by-side" | "line-by-line"; labels?: [string, string] }>(), {
  layout: "line-by-line",
  labels: undefined,
});

const rendered = computed(() =>
  html(props.patch, {
    outputFormat: props.layout,
    drawFileList: false,
    matching: "lines",
    colorScheme: ColorSchemeType.LIGHT,
  }),
);
</script>

<template>
  <div :class="['diff-view', { 'has-labels': labels }]">
    <p
      v-if="labels"
      class="diff-labels"
    >
      <span class="old">− {{ labels[0] }}</span>
      <span class="new">＋ {{ labels[1] }}</span>
    </p>
    <!-- diff2html 把内容转义后生成的表格，不含脚本 -->
    <!-- eslint-disable vue/no-v-html -->
    <div v-html="rendered" />
    <!-- eslint-enable vue/no-v-html -->
  </div>
</template>

<style scoped>
.diff-view {
  overflow: auto;
  font-size: var(--font-size-small);
}

.diff-labels {
  display: grid;
  grid-template-columns: 1fr 1fr;
  margin: 0 0 6px;
}

.diff-labels .old {
  color: var(--danger-text);
}

.diff-labels .new {
  color: var(--success-text);
}

.has-labels :deep(.d2h-file-header) {
  display: none;
}

.diff-view :deep(.d2h-file-wrapper) {
  margin-bottom: 0;
  border-color: var(--separator);
  border-radius: var(--radius-group);
}

/* 内容都折行，用不着横向滚动条（diff2html 并排时总是留着） */
.diff-view :deep(.d2h-file-side-diff) {
  overflow-x: auto;
  min-width: 0;
  width:50%;
}

/* 前缀（+ -）和内容排在一行；只有内容保留空白、折行（diff2html 的模板里标签之间有换行和缩进，不能整行 pre-wrap） */
.diff-view :deep(.d2h-code-line),
.diff-view :deep(.d2h-code-side-line) {
  display: flex;
  white-space: normal;
}

/* 逐行视图：左边 7.5em 是两列行号，右边不用留 8em，内容占满剩下的宽度 */
.diff-view :deep(.d2h-code-line) {
  box-sizing: border-box;
  width: 100%;
  padding: 0 0.5em 0 8em;
}

.diff-view :deep(.d2h-code-side-line) {
  box-sizing:border-box;
  width:100%;
  padding:0 .6em 0 4.5em;
}
.diff-view :deep(.d2h-diff-table) {
  table-layout:auto;
  width:100%;
}
.diff-view :deep(.d2h-code-line-ctn) {overflow-wrap:anywhere;}

/* 改动的词随文字一起折行（diff2html 默认是 inline-block，整段改动成一个盒子） */
.diff-view :deep(.d2h-code-line ins),
.diff-view :deep(.d2h-code-line del),
.diff-view :deep(.d2h-code-side-line ins),
.diff-view :deep(.d2h-code-side-line del) {
  display: inline;
}

.diff-view :deep(.d2h-code-line-prefix) {
  flex: none;
}

.diff-view :deep(.d2h-code-line-ctn) {
  flex: 1;
  min-width: 0;
  width: auto;
  white-space: pre-wrap;
  word-break: break-word;
}
</style>
