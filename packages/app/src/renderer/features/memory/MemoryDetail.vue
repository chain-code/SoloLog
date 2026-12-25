<script setup lang="ts">
import { MEMORY_TYPES,type MemoryItem } from "@sololog/core/contract";
import { ElButton,ElDrawer,ElInput } from "element-plus";
import { ChevronLeft,ChevronRight } from "lucide-vue-next";
import { computed,onBeforeUnmount,ref,shallowRef,watch } from "vue";
import { api,errorCode,messageOf } from "../../api/index.ts";
import { memoryTime,useMemoryStore } from "../../stores/memory.ts";

const props=defineProps<{instance:string;bank:string;projectId?:string;items:MemoryItem[]}>();
const emit=defineEmits<{saved:[]}>();
const memory=useMemoryStore();
const current=shallowRef<MemoryItem>();
const latest=shallowRef<MemoryItem>();
const draft=ref("");
const error=ref("");
const saving=ref(false);
const loading=ref(false);
const index=computed(()=>props.items.findIndex(item=>item.id===current.value?.id));
const editable=computed(()=>current.value && !current.value.invalid && current.value.type!=="observation");
let timer:ReturnType<typeof setTimeout>|undefined;
let flight:Promise<boolean>|undefined;
let key:{instance:string;bank:string;projectId?:string;id:string};
let request=0;
function adopt(row:MemoryItem){
  current.value=row;
  draft.value=row.text;
  latest.value=undefined;
  error.value="";
  memory.dirty=false;
}
async function open(id:string){
  if(!await flush()) return;
  const serial=++request;
  loading.value=true;
  error.value="";
  const target={instance:props.instance,bank:props.bank,projectId:props.projectId,id};
  try {
    const row=await api.memory.detail.query(target);
    if(serial!==request) return;
    key=target;
    adopt(row);
  } catch(e){
    if(serial===request) error.value=messageOf(e);
  } finally {if(serial===request) loading.value=false;}
}
async function save(){
  while(current.value && memory.dirty){
    const original=current.value;
    const text=draft.value.trim();
    if(!text){error.value="记忆正文不能为空";return false;}
    if(latest.value) return false;
    saving.value=true;
    try {
      const updated=await api.memory.save.mutate({...key,original:original.text,edited:original.edited,text});
      current.value={...updated,excerpt:original.excerpt};
      if(text===draft.value.trim()) adopt(current.value);
      emit("saved");
    } catch(e){
      error.value=messageOf(e);
      if(errorCode(e)==="conflict") latest.value=await api.memory.detail.query(key).catch(()=>undefined);
      return false;
    } finally {saving.value=false;}
  }
  return true;
}
function flush(){
  clearTimeout(timer);
  flight??=save().finally(()=>{flight=undefined;});
  return flight;
}
function typing(){
  clearTimeout(timer);
  memory.dirty=saving.value || draft.value!==current.value?.text;
  if(latest.value) return;
  error.value="";
  if(memory.dirty) timer=setTimeout(()=>void flush(),1000);
}
async function close(){
  if(!await flush()) return;
  request++;
  loading.value=false;
  current.value=undefined;
  error.value="";
}
function useDraft(){
  if(!latest.value) return;
  current.value=latest.value;
  latest.value=undefined;
  error.value="";
  void flush();
}
memory.register(flush);
watch(()=>props.instance,()=>{if(!memory.dirty) void close();});
onBeforeUnmount(()=>{clearTimeout(timer);memory.register();});
defineExpose({open});
</script>

<template>
  <ElDrawer
    :model-value="!!current || loading || !!error"
    title="记忆详情"
    size="min(496px, 96vw)"
    append-to-body
    :before-close="close"
    class="hs-detail"
  >
    <template #header>
      <strong>记忆详情</strong>
      <div class="step">
        <ElButton
          text
          aria-label="上一条"
          :icon="ChevronLeft"
          :disabled="index<=0 || loading"
          @click="open(items[index-1].id)"
        />
        <ElButton
          text
          aria-label="下一条"
          :icon="ChevronRight"
          :disabled="index<0 || index+1>=items.length || loading"
          @click="open(items[index+1].id)"
        />
      </div>
    </template>
    <p v-if="loading">
      正在读取记忆…
    </p>
    <article v-else-if="current">
      <div class="line">
        <strong>{{ MEMORY_TYPES[current.type] }} · {{ current.type }}</strong>
        <span>{{ current.invalid?'已失效':editable?(saving?'保存中…':memory.dirty?'未保存':current.edited?'已保存':'自动保存'):'只读' }}</span>
      </div>
      <ElInput
        v-if="editable"
        v-model="draft"
        type="textarea"
        aria-label="记忆正文"
        :autosize="{minRows:3}"
        resize="none"
        @input="typing"
        @keydown.ctrl.s.prevent.stop="flush"
        @keydown.meta.s.prevent.stop="flush"
      />
      <p
        v-else
        class="body"
      >
        {{ current.text }}
      </p>
      <p v-if="current.invalid">
        {{ current.reason || "这条记忆已失效，无法修改。" }}
      </p>
      <p v-else-if="editable">
        停笔 1 秒后保存。修改只影响这条记忆，重新处理原文可能重置修改。
      </p>
      <p v-else>
        由 Hindsight 自动归纳。如需纠正，请打开下方来源修改，等待服务重新归纳。
      </p>
      <section
        v-if="latest"
        class="conflict"
      >
        <strong>其他地方已修改，草稿已保留</strong>
        <p>{{ latest.text }}</p>
        <ElButton @click="adopt(latest);emit('saved')">
          使用最新内容
        </ElButton>
        <ElButton
          v-if="!latest.invalid && latest.type!=='observation'"
          type="primary"
          @click="useDraft"
        >
          用草稿覆盖
        </ElButton>
      </section>
      <dl>
        <dt>记忆库</dt><dd>{{ bank }}</dd>
        <dt>提及时间</dt><dd>{{ memoryTime(current.time) }}</dd>
        <template v-if="current.edited">
          <dt>上次修改</dt><dd>{{ memoryTime(current.edited) }}</dd>
        </template>
        <template v-if="current.source">
          <dt>来源</dt><dd>{{ current.source }}</dd>
        </template>
        <dt>记忆 ID</dt><dd>{{ current.id }}</dd>
      </dl>
      <template v-if="current.context">
        <h4>上下文</h4><p>{{ current.context }}</p>
      </template>
      <template v-if="current.sources.length">
        <h4>来源记忆 · {{ current.sources.length }}</h4>
        <ElButton
          v-for="source in current.sources"
          :key="source.id"
          text
          class="source"
          @click="open(source.id)"
        >
          {{ source.text || source.id }}<ChevronRight :size="15" />
        </ElButton>
      </template>
      <template v-if="current.document">
        <h4>来源文档</h4>
        <small>{{ current.document }}</small>
        <p>{{ current.excerpt || "原文不可用，可在管理台核对。" }}</p>
      </template>
    </article>
    <div
      v-if="error && !latest"
      role="alert"
    >
      {{ error }}
      <template v-if="memory.dirty && current">
        <ElButton
          link
          type="primary"
          @click="flush"
        >
          重试
        </ElButton>
        <ElButton
          link
          @click="adopt(current)"
        >
          放弃修改
        </ElButton>
      </template>
    </div>
  </ElDrawer>
</template>

<style scoped>
.step,.line {display:flex;align-items:center;gap:4px;margin-left:auto;}
.line {justify-content:space-between;color:var(--el-color-primary);}
.step .el-button,.source {margin:0;}
article {overflow-wrap:anywhere;line-height:1.7;}
p,dl,small,.line span {color:var(--el-text-color-secondary);font-size:var(--font-size-ui);white-space:pre-wrap;}
.body,:deep(.el-textarea__inner) {box-shadow:none;background:transparent;padding:0;font:inherit;font-size:var(--font-size-lead);line-height:1.75;color:var(--el-text-color-primary);margin-top:20px;}
:deep(.el-textarea__inner:focus) {box-shadow:0 1px var(--el-color-primary);}
dl {display:grid;grid-template-columns:90px 1fr;gap:10px;margin:24px 0;padding:20px 0;border-block:1px solid var(--el-border-color-lighter);}
dd {color:var(--el-text-color-primary);margin:0;}
h4 {margin:22px 0 8px;}
.source {white-space:normal;text-align:left;line-height:1.6;height:auto;width:100%;justify-content:flex-start;}
.conflict,[role=alert] {background:var(--el-color-warning-light-9);padding:14px;border-radius:var(--radius-group);}
</style>
