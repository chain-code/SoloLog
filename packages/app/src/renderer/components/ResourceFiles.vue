<script setup lang="ts">
import type { ResourceDetail, SkillFile } from "@sololog/core/contract";
import { ElButton } from "element-plus";
import { FileCode, FileText } from "lucide-vue-next";
import { computed, ref, watch } from "vue";
import { messageOf } from "../api/index.ts";
import ResourceMarkdown from "./ResourceMarkdown.vue";

const props = defineProps<{
  files: SkillFile[];
  entries?: SkillFile[];
  damaged?: ResourceDetail["damaged"];
  read?: (path: string) => Promise<{ text?: string }>;
  version?: string;
}>();
const path = defineModel<string>("path");
const emit = defineEmits<{ loaded: [] }>();
const current = computed(() => props.files.find(matches) ?? props.entries?.find(matches) ?? props.files[0]);
const result = ref<{ text?: string }>();
const error = ref("");
const preview = ref("预览");

function matches(file: SkillFile) {
  return file.path === path.value;
}
function unavailable(file: SkillFile) {
  return props.damaged?.some(item => item.path === file.path);
}
function markdown(file: SkillFile) {
  return /\.(md|markdown)$/i.test(file.path);
}

watch(current, async (file, _, onCleanup) => {
  result.value = undefined;
  error.value = "";
  preview.value = "预览";
  if (!file || unavailable(file) || !props.read) return;
  let stale = false;
  onCleanup(() => { stale = true; });
  try {
    const data = await props.read(file.path);
    if (!stale) {
      result.value = data;
      emit("loaded");
    }
  } catch (failure) {
    if (!stale) error.value = messageOf(failure);
  }
}, { immediate:true });
</script>

<template>
  <p
    v-if="!files.length"
    class="sb-empty-message"
  >
    暂无组成文件
  </p>
  <div
    v-else
    class="file-choices"
  >
    <ElButton
      v-for="file in files"
      :key="file.path"
      :disabled="unavailable(file)"
      :aria-pressed="current === file"
      :title="file.purpose"
      :icon="markdown(file) ? FileText : FileCode"
      @click="path = file.path"
    >
      {{ file.path }}
    </ElButton>
  </div>
  <details
    v-if="entries?.length"
    :open="entries.some(matches)"
  >
    <summary>另有 {{ entries.length }} 个客户端入口指向此 Skill</summary>
    <ElButton
      v-for="entry in entries"
      :key="entry.path"
      link
      type="primary"
      @click="path = entry.path"
    >
      {{ entry.path }}
    </ElButton>
  </details>
  <template v-if="current">
    <div class="file-header">
      <b>{{ current.path }}</b>
      <div
        v-if="result?.text !== undefined && markdown(current)"
        class="modes"
      >
        <ElButton
          v-for="mode in ['预览','原文']"
          :key="mode"
          text
          size="small"
          :aria-pressed="preview === mode"
          @click="preview = mode"
        >
          {{ mode }}
        </ElButton>
      </div>
      <small v-else-if="result">{{ result.text === undefined ? "二进制文件" : "只读文本" }}</small>
    </div>
    <p
      v-if="error"
      class="failure"
      role="alert"
    >
      {{ error }}
    </p>
    <template v-if="result?.text !== undefined">
      <ResourceMarkdown
        v-if="markdown(current) && preview === '预览'"
        :source="result.text"
      />
      <pre v-else>{{ result.text }}</pre>
    </template>
    <p v-else-if="result">
      二进制文件只显示文件信息，不会启动程序。
    </p>
    <dl v-if="!entries || (result && result.text === undefined)">
      <template v-if="current.purpose">
        <dt>文件用途</dt>
        <dd>{{ current.purpose }}</dd>
      </template>
      <template v-if="version">
        <dt>版本</dt>
        <dd>{{ version }}</dd>
      </template>
      <dt>大小</dt>
      <dd>{{ current.size.toLocaleString() }} B</dd>
      <dt>SHA-256 校验值</dt>
      <dd>{{ current.digest }}</dd>
    </dl>
  </template>
</template>

<style scoped>
.file-choices { display:flex; flex-wrap:wrap; gap:8px; max-height:135px; overflow:auto; padding:18px 2px 6px; }
.file-choices .el-button, details .el-button { margin:0; max-width:100%; white-space:normal; overflow-wrap:anywhere; height:auto; }
.file-choices .el-button { min-height:30px; padding:5px 9px; }
.file-choices [aria-pressed="true"] { background:var(--accent-soft); color:var(--accent-text); box-shadow:none; }
details { margin-top:8px; font-size:var(--font-size-ui); color:var(--text-secondary); }
summary { cursor:pointer; }
details .el-button { display:block; margin:6px 0; }
.file-header { position:sticky; top:0; z-index:1; background:var(--window-bg); display:flex; gap:10px; justify-content:space-between; align-items:center; margin:12px 0 6px; padding:6px 0; font-size:var(--font-size-lead); }
.file-header > b { min-width:0; }
.modes, small { flex-shrink:0; }
.modes { padding:3px; border-radius:var(--radius); background:var(--group-bg); }
.modes .el-button { margin:0; }
.modes [aria-pressed="true"] { background:var(--window-bg); box-shadow:var(--shadow-segment); }
small { color:var(--text-secondary); }
.failure { color:var(--danger-text); }
pre { margin:0; white-space:pre-wrap; padding:16px; font:var(--font-size-ui)/1.75 var(--font-mono); background:var(--group-bg); border-radius:var(--radius-group); }
</style>
