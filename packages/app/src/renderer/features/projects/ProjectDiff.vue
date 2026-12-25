<script setup lang="ts">
import type { ComparedFile } from "@sololog/core/contract";
import { useElementSize } from "@vueuse/core";
import { ElButton, ElButtonGroup, ElCheckbox } from "element-plus";
import { ChevronDown, ChevronUp, Maximize2, Minimize2 } from "lucide-vue-next";
import { computed, ref, watch } from "vue";
import DiffView from "../../components/DiffView.vue";
import { textPatch } from "../../components/textPatch.ts";

const props=defineProps<{title:string;files:ComparedFile[]}>();
const wide=defineModel<boolean>("wide");
const active=ref(0);
const rank=ref(0);
const context=ref(true);
const split=ref(false);
const pane=ref<HTMLElement>();
const {width}=useElementSize(pane);
const canSplit=computed(()=>width.value>=820);
const layout=computed(()=>split.value && canSplit.value?"side-by-side":"line-by-line");
const file=computed(()=>props.files[active.value]);
const patch=computed(()=>{
  const {before,after}=file.value??{};
  if((before && before.text===undefined) || (after && after.text===undefined)) return "";
  if((before?.text??"")===(after?.text??""))return "";
  return textPatch("库中版本","项目原件",before?.text??"",after?.text??"",context.value?3:0);
});
const stats=computed(()=>{
  const lines=patch.value.split("\n").slice(3);
  return {added:lines.filter(l=>l.startsWith("+")).length,removed:lines.filter(l=>l.startsWith("-")).length,
    count:lines.filter(l=>l.startsWith("@@ ")).length};
});
watch([active,layout,context],()=>{
  rank.value=0;
  pane.value?.scrollTo(0,0);
},{flush:"post"});
function jump(step:number) {
  rank.value=(rank.value+step+stats.value.count)%stats.value.count;
  const root=pane.value;
  const block=root?.querySelectorAll(".d2h-diff-tbody tr:has(.d2h-info)")[rank.value];
  if(root && block)root.scrollTop+=block.getBoundingClientRect().top-root.getBoundingClientRect().top;
}
</script>

<template>
  <article class="comparison">
    <header>
      <strong>{{ title }}</strong>
      <span>{{ files.length }} 个文件有变化</span>
      <ElButton
        text
        :icon="wide?Minimize2:Maximize2"
        :aria-label="wide?'恢复宽度':'展开对比'"
        @click="wide=!wide"
      />
    </header>
    <nav aria-label="变更文件">
      <button
        v-for="(item,i) in files"
        :key="item.path"
        :aria-pressed="active===i"
        :title="item.path"
        @click="active=i"
      >
        <b :class="{add:!item.before,del:!item.after}">{{ !item.before?'新增':!item.after?'删除':'修改' }}</b>
        {{ item.path }}
      </button>
    </nav>
    <div
      v-if="patch"
      class="controls"
    >
      <ElButtonGroup>
        <ElButton
          :type="layout==='line-by-line'?'primary':'default'"
          @click="split=false"
        >
          逐行
        </ElButton>
        <ElButton
          :type="layout==='side-by-side'?'primary':'default'"
          :disabled="!canSplit"
          :title="canSplit?'并排对照':'展开窗口后可并排对照'"
          @click="split=true"
        >
          并排
        </ElButton>
      </ElButtonGroup>
      <ElCheckbox v-model="context">
        显示上下文
      </ElCheckbox>
      <b class="add">+{{ stats.added }}</b><b class="del">−{{ stats.removed }}</b>
      <div
        v-if="stats.count"
        class="jump"
      >
        <ElButton
          text
          :icon="ChevronUp"
          :disabled="stats.count<2"
          aria-label="上一处变更"
          @click="jump(-1)"
        />
        {{ rank+1 }} / {{ stats.count }} 处
        <ElButton
          text
          :icon="ChevronDown"
          :disabled="stats.count<2"
          aria-label="下一处变更"
          @click="jump(1)"
        />
      </div>
    </div>
    <div
      ref="pane"
      class="content"
    >
      <DiffView
        v-if="patch"
        :patch="patch"
        :layout="layout"
        :labels="['库中版本','项目原件']"
      />
      <template v-else-if="file">
        <p>文件为空或无法按文本对比，请核对大小和摘要。</p>
        <div
          v-for="side in (['before','after'] as const)"
          :key="side"
        >
          <b>{{ side==='before'?'库中版本':'项目原件' }}</b>
          <p v-if="file[side]">
            {{ file[side].size }} B · SHA-256 {{ file[side].digest }}
          </p>
          <p v-else>
            无此文件
          </p>
        </div>
      </template>
    </div>
  </article>
</template>

<style scoped>
.comparison {height:100%;display:flex; flex-direction:column; gap:14px; font-size:var(--font-size-ui); overflow-wrap:anywhere;}
header,.controls,.jump,nav {display:flex; align-items:center; gap:12px; flex-wrap:wrap;}
header strong {font-size:var(--resource-title-size);}
header span,.jump {color:var(--text-secondary); margin-left:auto;}
nav {max-height:22%; overflow:auto; gap:6px;}
nav button {background:var(--el-fill-color-lighter); padding:7px 10px; color:inherit; border:1px solid transparent; border-radius:var(--radius-group); cursor:pointer; overflow-wrap:anywhere; text-align:left;}
nav button:hover,nav button[aria-pressed="true"] {color:var(--accent-text); background:var(--accent-soft); border-color:var(--el-color-primary-light-5);}
nav b {font-size:var(--font-size-small); margin-right:5px;}
.add {color:var(--success-text);}
.del {color:var(--danger-text);}
.content {flex:1; min-width:0; overflow:auto; user-select:text;}
.content :deep(.d2h-diff-table) {font-size:var(--font-size-ui); line-height:1.7;}
.content :deep(.d2h-code-linenumber),.content :deep(.d2h-code-side-linenumber) {line-height:inherit;}
</style>
