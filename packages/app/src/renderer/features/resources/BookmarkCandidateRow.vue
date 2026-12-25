<script setup lang="ts">
import type { BookmarkCandidate } from "@sololog/core/contract";
import { ElCheckbox, ElInput } from "element-plus";

const row = defineModel<BookmarkCandidate & { checked: boolean; original: string }>({ required: true });
defineProps<{ index: number }>();
</script>

<template>
  <section class="candidate">
    <ElCheckbox v-model="row.checked">
      {{ row.label || "补充链接" }} · {{ row.original || "未分类" }}
    </ElCheckbox>
    <ElInput
      v-model="row.url"
      :aria-label="'仓库链接 ' + index"
      placeholder="https://github.com/组织/仓库"
    />
    <ElInput
      v-model="row.folder"
      :aria-label="'目标分类 ' + index"
      placeholder="自动归类"
    />
  </section>
</template>

<style scoped>
.candidate { display:grid; grid-template-columns:2fr 1fr; gap:8px; border-bottom:1px solid var(--separator); padding:10px 0; }
.candidate .el-checkbox { grid-column:1/-1; }
</style>
