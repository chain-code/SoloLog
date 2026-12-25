<script setup lang="ts">
import type { ProjectAsset } from "@sololog/core/contract";
import { ElButton, ElDrawer, ElInput, ElTag } from "element-plus";
import { Sparkles } from "lucide-vue-next";
import { computed, onMounted, onScopeDispose, ref } from "vue";
import { api, messageOf } from "../../api/index.ts";

const props=defineProps<{rows:ProjectAsset[];projectId:string;saving:boolean}>();
const emit=defineEmits<{close:[];confirm:[infos:{title:string;description:string}[]]}>();
const drafts=ref(props.rows.map(row=>({row,title:"",description:"",pending:true,error:"",edited:{title:false,description:false}})));
const index=ref(0);
const draft=computed(()=>drafts.value[index.value]);
const ready=computed(()=>drafts.value.every(d=>!d.pending && d.title.trim() && d.description.trim()));
let closed=false;
onScopeDispose(()=>closed=true);

async function generate(d:typeof draft.value) {
  d.pending=true;
  d.error="";
  try {
    const {id,version}=d.row;
    const suggestion=await api.projects.summarize.mutate({projectId:props.projectId,id,version});
    if(!d.edited.title) d.title=suggestion.title;
    if(!d.edited.description) d.description=suggestion.description;
  } catch(e) {
    d.error=messageOf(e);
  } finally {
    d.pending=false;
  }
}
onMounted(async()=>{
  for(const d of drafts.value) {
    if(closed)break;
    await generate(d);
  }
});
function confirm(){
  if(ready.value)emit("confirm",drafts.value.map(d=>({title:d.title.trim(),description:d.description.trim()})));
}
</script>

<template>
  <ElDrawer
    title="存入 Skills"
    :model-value="true"
    size="min(510px,95vw)"
    append-to-body
    :before-close="done=>{if(!saving)done()}"
    @closed="emit('close')"
  >
    <div class="capture">
      <nav v-if="drafts.length>1">
        <ElButton
          v-for="(d,i) in drafts"
          :key="d.row.id"
          :type="i===index?'primary':'default'"
          plain
          :title="d.row.id"
          @click="index=i"
        >
          {{ d.row.title }}
        </ElButton>
      </nav>
      <header>
        <b>{{ draft.row.title }}</b><ElTag type="info">
          默认私有
        </ElTag>
      </header>
      <code>{{ draft.row.id }}</code>
      <div
        class="suggestion"
        role="status"
      >
        <Sparkles :size="16" />
        <span v-if="draft.pending">AI 正在根据入口生成中文名和用途，已填写的内容会保留。</span>
        <span v-else-if="draft.error">{{ draft.error }}</span>
        <span v-else>AI 已生成建议，可直接修改。</span>
        <ElButton
          v-if="draft.error"
          link
          type="primary"
          @click="generate(draft)"
        >
          重试
        </ElButton>
      </div>
      <label>中文名
        <ElInput
          v-model="draft.title"
          :disabled="saving"
          aria-label="中文名"
          maxlength="200"
          placeholder="用于查找和展示"
          @input="draft.edited.title=true"
        />
      </label>
      <label>用途
        <ElInput
          v-model="draft.description"
          :disabled="saving"
          aria-label="用途"
          type="textarea"
          maxlength="2000"
          :rows="4"
          placeholder="说明何时使用、能完成什么"
          @input="draft.edited.description=true"
        />
      </label>
      <p>中文名和用途仅保存在库中。项目原件、文件名及入口内容保持不变。</p>
    </div>
    <template #footer>
      <ElButton
        :disabled="saving"
        @click="emit('close')"
      >
        取消
      </ElButton>
      <ElButton
        type="primary"
        :loading="saving"
        :disabled="!ready"
        @click="confirm"
      >
        {{ drafts.length>1?'确认存入 '+drafts.length+' 项':'确认存入' }}
      </ElButton>
    </template>
  </ElDrawer>
</template>

<style scoped>
.capture {display:grid; gap:16px; overflow-wrap:anywhere; font-size:var(--font-size-ui);}
nav,header,.suggestion {display:flex; flex-wrap:wrap; align-items:center; gap:8px;}
nav .el-button {margin:0; white-space:normal; height:auto;}
header {font-size:var(--font-size-lead); justify-content:space-between;}
code,p {color:var(--text-secondary); margin:0; line-height:1.7;}
.suggestion {padding:12px; background:var(--el-color-primary-light-9); border-radius:var(--radius-group); color:var(--el-color-primary);}
.suggestion span {flex:1;}
label {display:grid; gap:7px;}
</style>
