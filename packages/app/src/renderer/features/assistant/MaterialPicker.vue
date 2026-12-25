<script setup lang="ts">
import { aiFields, type AiReference, type ResourceRef } from "@sololog/core/contract";
import { ElButton, ElCheckbox, ElDialog, ElOption, ElSelect, ElTooltip } from "element-plus";
import { X } from "lucide-vue-next";
import { computed, ref, watch } from "vue";
import { api, messageOf } from "../../api/index.ts";
import ResourcePicker from "../../components/ResourcePicker.vue";
import { reference, useAssistantMaterials } from "../../stores/assistantMaterials.ts";
import { useDocStore } from "../../stores/doc.ts";
import { useResourcesStore } from "../../stores/resources.ts";
import { useUiStore } from "../../stores/ui.ts";
import { useWorkspaceStore } from "../../stores/workspace.ts";

defineProps<{ busy:boolean }>();
const sources = useAssistantMaterials();
const catalog = useResourcesStore();
const docs = useDocStore();
const inbox = useWorkspaceStore();
const ui = useUiStore();
const picker = ref<"cite"|"edit">();
const options = ref<{ key:string; title:string }[]>([]);
const viewing = ref("");
const excerpt = ref("");
const loading = ref(false);
const refs = computed(() => sources.includeCurrent && sources.current ? [sources.current,...sources.picked] : sources.picked);
const exclude = computed(() => {
  const current = sources.current;
  if (picker.value === "cite" && current && current.type !== "draft") return { id:current.id,type:current.type };
  return undefined;
});
watch(() => sources.current?.id,() => { picker.value = undefined; });

async function select(item:ResourceRef | null):Promise<void> {
  if (!item) return;
  const row = catalog.lookup(item);
  if (!row?.version) return ui.error("资料已失效，请重读资料库");
  if (picker.value === "cite") {
    if (!sources.picked.some(other => other.id === item.id)) sources.picked.push(reference(row));
    picker.value = undefined;
    return;
  }
  const binding = catalog.binding;
  loading.value = true;
  try {
    const detail = await api.library.detail.query({ binding,ref:item });
    if (binding !== catalog.binding || picker.value !== "edit") return;
    options.value = aiFields(item.type,detail.draft);
    const version = item.id === sources.current?.id ? sources.current.version : detail.version;
    sources.target = { ...item,title:detail.title,version,field:options.value[0].key };
    picker.value = undefined;
  } catch (failure) {
    ui.error(messageOf(failure));
  } finally {
    loading.value = false;
  }
}

async function preview(row:AiReference):Promise<string> {
  if (row.type === "draft") {
    const draft = inbox.form;
    return !draft || draft.type === "article" ? draft?.body ?? "" : JSON.stringify(draft[draft.type],null,2);
  }
  const item = { type:row.type,id:row.id };
  if (row.type === "article") {
    if (sources.current?.id === row.id) return docs.currentBody();
    const article = catalog.lookup(item);
    if (!article) throw new Error("资料失效，请重新选择");
    const doc = await api.doc.read.query({ path:article.path });
    if (doc.version !== row.version) throw new Error("版本变化，请重新选择");
    return doc.body;
  }
  if (catalog.editing && catalog.detail?.id === row.id) return catalog.editPreview;
  const target = await api.library.detail.query({ binding:catalog.binding,ref:item });
  if (target.version !== row.version) throw new Error("版本变化，请重新选择");
  const draft = target.draft;
  return JSON.stringify(draft && draft.type !== "article" ? draft[draft.type] : target.bookmark,null,2);
}

async function view(row:AiReference):Promise<void> {
  try {
    const binding = catalog.binding;
    const text = await preview(row);
    if (binding !== catalog.binding) return;
    excerpt.value = text;
    viewing.value = row.title;
  } catch (error) {
    ui.error(messageOf(error));
  }
}

function remove(id:string):void {
  if (id === sources.current?.id) sources.includeCurrent = false;
  sources.picked = sources.picked.filter(item => item.id !== id);
}
</script>

<template>
  <div class="materials">
    <div class="choices">
      <ElTooltip
        :content="sources.current?.title || '没有正在阅读的资料'"
        placement="top"
        :enterable="false"
        :show-after="400"
      >
        <ElCheckbox
          v-model="sources.includeCurrent"
          :disabled="busy || !sources.current"
          size="small"
        >
          引用当前内容
        </ElCheckbox>
      </ElTooltip>
      <ElButton
        link
        type="primary"
        size="small"
        :disabled="busy"
        @click="picker = picker === 'cite' ? undefined : 'cite'"
      >
        添加资料
      </ElButton>
      <ElButton
        link
        size="small"
        :disabled="busy"
        @click="picker = picker === 'edit' ? undefined : 'edit'"
      >
        修改资料
      </ElButton>
    </div>
    <ResourcePicker
      v-if="picker"
      :key="picker"
      :model-value="null"
      :label="picker === 'edit' ? '修改目标' : '添加引用'"
      :exclude="exclude"
      :disabled="loading || busy"
      @update:model-value="select"
    />
    <div
      v-if="refs.length"
      class="references"
    >
      <div
        v-for="item in refs"
        :key="item.id"
        class="chip"
      >
        <ElButton
          link
          size="small"
          @click="view(item)"
        >
          {{ item.title }}
        </ElButton>
        <ElButton
          link
          :icon="X"
          :aria-label="'移除 ' + item.title"
          :disabled="busy"
          @click="remove(item.id)"
        />
      </div>
    </div>
    <div
      v-if="sources.target"
      class="target"
    >
      <div class="choices">
        <strong>修改 · {{ sources.target.title }}</strong>
        <ElButton
          link
          :icon="X"
          aria-label="取消修改目标"
          :disabled="busy"
          @click="sources.target = undefined"
        />
      </div>
      <ElSelect
        v-model="sources.target.field"
        aria-label="修改字段"
        :disabled="busy"
        size="small"
      >
        <ElOption
          v-for="option in options"
          :key="option.key"
          :label="option.title"
          :value="option.key"
        />
      </ElSelect>
      <small>仅本轮。发送后按指令直接保存，可撤销。</small>
    </div>
    <ElDialog
      append-to-body
      :model-value="!!viewing"
      :title="viewing"
      width="min(620px,85vw)"
      @close="viewing = ''"
    >
      <pre class="excerpt">{{ excerpt }}</pre>
    </ElDialog>
  </div>
</template>

<style scoped>
.materials { margin-bottom: 6px; }
.choices, .references, .chip { display:flex; align-items:center; gap:5px; }
.choices { flex-wrap:wrap; justify-content:space-between; }
.choices :is(.el-button,.el-checkbox), .chip .el-button { margin:0; }
.references { flex-wrap:wrap; max-height:76px; overflow:auto; }
.chip, .target { max-width:100%; background:var(--group-bg); border-radius:var(--radius-small); padding:3px 6px; margin-top:5px; }
.chip .el-button:first-child { min-width:0; }
.chip :deep(.el-button > span), strong { overflow:hidden; text-overflow:ellipsis; white-space:nowrap; }
strong { flex:1; }
.target { padding:8px; display:grid; gap:5px; }
small { color:var(--text-secondary); }
.excerpt { white-space:pre-wrap; overflow-wrap:anywhere; max-height:60vh; overflow:auto; user-select:text; }
</style>
