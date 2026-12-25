<script setup lang="ts">
import type { ProjectEvidence } from "@sololog/core/contract";

defineProps<{ items: ProjectEvidence[] }>();
</script>

<template>
  <div
    v-for="row in items"
    :key="row.id"
    class="evidence"
  >
    <b>{{ row.project }} / {{ row.path }}</b>
    <span v-if="row.line"> · 第 {{ row.line }}–{{ row.end }} 行</span>
    <span v-else> · 文件</span>
    <small>取证版本 SHA-256 · {{ row.version }}</small>
    <pre>{{ row.excerpt }}</pre>
  </div>
</template>

<style scoped>
.evidence { margin-block: 8px; overflow-wrap: anywhere; }
small { display: block; color: var(--text-secondary); font-size: var(--font-size-small); }
pre {
  background: var(--group-bg);
  padding: 10px;
  border-radius: var(--radius);
  font: var(--font-size-small)/1.6 var(--font-mono);
  white-space: pre-wrap;
}
</style>
