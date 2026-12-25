<script setup lang="ts">
import type { FolderImpact } from "@sololog/core/contract";
import { ElAlert, ElButton, ElDialog, ElRadio, ElRadioGroup, type ButtonInstance } from "element-plus";
import { computed, ref, shallowRef } from "vue";
import { removalProblem, type Removal } from "../shell/folderActions.ts";
import { confirmDanger } from "./confirm.ts";

const props = defineProps<{ docs?:boolean }>();
const open = ref(false);
const title = ref("");
const impact = shallowRef<FolderImpact>();
const mode = ref<Removal>("keep");
const problem = computed(() => impact.value && removalProblem(impact.value,mode.value));
const cancel = ref<ButtonInstance>();
let settle: ((action:Removal | null)=>void) | undefined;

function finish(action:Removal | null) {
  open.value=false;
  settle?.(action);
  settle=undefined;
}

async function choose(name:string, info:FolderImpact):Promise<Removal | null> {
  if (!info.hasContent) {
    const note = props.docs ? "目录和目录页会移到回收站。" : "";
    return await confirmDanger(`确认删除空目录「${name}」吗？${note}`,"删除目录") ? "delete" : null;
  }
  title.value=name;
  impact.value=info;
  mode.value="keep";
  open.value=true;
  return new Promise(resolve => { settle=resolve; });
}

defineExpose({choose});
</script>

<template>
  <ElDialog
    v-model="open"
    title="删除目录"
    width="min(460px, 90vw)"
    append-to-body
    align-center
    :close-on-click-modal="false"
    @opened="cancel?.ref?.focus()"
    @close="finish(null)"
  >
    <section
      v-if="impact"
      class="folder-removal"
    >
      <strong>「{{ title }}」包含 {{ impact.resources }} {{ docs ? '篇文章' : '项资源' }}、{{ impact.folders }} 个子目录</strong>
      <ElRadioGroup
        v-model="mode"
        aria-label="处理方式"
      >
        <ElRadio value="keep">
          保留资源并移至上级
        </ElRadio>
        <ElRadio value="delete">
          连同内容一起删除
        </ElRadio>
      </ElRadioGroup>
      <p v-if="docs">
        目录及其目录页会移到回收站，不会替换上级目录页。
      </p>
      <ElAlert
        v-if="problem"
        :title="problem"
        :closable="false"
        type="warning"
      />
      <template v-if="mode==='delete'">
        <p v-if="docs">
          目录中的文章、子目录和附件会一起移到回收站。
        </p>
        <template v-else>
          <p>将删除目录和其中的原件，普通引用会失效。已安装副本和待办保留。</p>
          <ul v-if="impact.items.length">
            <li
              v-for="(row,i) in impact.items"
              :key="i"
            >
              <b>{{ row.title }}</b>
              <span v-if="row.blocked"> · 有运行依赖</span>
              <div v-if="row.links.length">
                引用 · {{ row.links.map(link => link.title).join("、") }}
              </div>
              <div v-if="row.installations.length">
                已安装 · {{ row.installations.join("、") }}
              </div>
              <div>{{ row.public===null ? "上次发布状态待核对" : row.public ? "已上线的旧版需要撤下" : "上次未发布" }}</div>
            </li>
          </ul>
        </template>
      </template>
    </section>
    <template #footer>
      <ElButton
        ref="cancel"
        @click="finish(null)"
      >
        取消
      </ElButton>
      <ElButton
        :type="problem ? 'default' : 'danger'"
        :disabled="!!problem"
        @click="finish(mode)"
      >
        确认删除
      </ElButton>
    </template>
  </ElDialog>
</template>

<style scoped>
.folder-removal { display:grid; gap:12px; max-height:60vh; overflow:auto; overflow-wrap:anywhere; }
.folder-removal .el-radio-group { display:grid; justify-content:start; }
.folder-removal p, .folder-removal ul { margin:0; color:var(--text-secondary); }
.folder-removal ul { padding-left:18px; }
.folder-removal li + li { margin-top:8px; }
</style>
