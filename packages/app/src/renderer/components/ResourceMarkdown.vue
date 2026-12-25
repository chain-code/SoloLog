<script setup lang="ts">
import { computed } from "vue";
import { markdownHtml } from "../features/assistant/answerHtml.ts";

const props = defineProps<{ source: string; title?: string }>();
const html = computed(() => {
  // 原文单独提供。排版时不把 YAML 当作正文，也不让外部原件触发网络访问。
  const body = props.source.replace(/^\uFEFF?---[ \t]*\r?\n[\s\S]*?\r?\n---[ \t]*(?:\r?\n|$)/, "");
  const template = document.createElement("template");
  template.innerHTML = markdownHtml(body);
  for (const link of template.content.querySelectorAll("a")) link.removeAttribute("href");
  const first = template.content.firstElementChild;
  if (first?.matches("h1") && props.title && first.textContent?.trim() === props.title) first.remove();
  return template.innerHTML;
});
</script>

<template>
  <!-- markdownHtml 已禁用 HTML 和图片并经 DOMPurify 清理。 -->
  <!-- eslint-disable vue/no-v-html -->
  <div
    class="resource-markdown"
    v-html="html"
  />
  <!-- eslint-enable vue/no-v-html -->
</template>

<style scoped>
.resource-markdown { margin-top: 16px; }
.resource-markdown :deep(:is(p, li)) { white-space: normal; }
.resource-markdown :deep(:is(p, ul, ol, pre)) { margin: 0 0 12px; }
.resource-markdown :deep(:is(ul, ol)) { padding-left: 1.5em; }
.resource-markdown :deep(:is(h1, h2)) { font-size: var(--font-size-large); margin: 20px 0 8px; }
.resource-markdown :deep(h3) { font-size: var(--font-size-title); }
.resource-markdown :deep(:first-child) { margin-top: 0; }
.resource-markdown :deep(code) { font: var(--font-size-ui)/1.75 var(--font-mono); }
.resource-markdown :deep(:not(pre) > code) { padding: 2px 4px; background: var(--group-bg); border-radius: var(--radius-small); }
.resource-markdown :deep(pre) { white-space: pre-wrap; padding: 16px; background: var(--group-bg); border-radius: var(--radius-group); }
.resource-markdown :deep(table) { border-collapse: collapse; width: 100%; text-align: left; }
.resource-markdown :deep(:is(td, th)) { border: 1px solid var(--separator); padding: 5px 10px; }
.resource-markdown :deep(th) { background: var(--group-bg); }
</style>
