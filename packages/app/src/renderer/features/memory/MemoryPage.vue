<script setup lang="ts">
import { AI_TOOLS,AI_TOOL_INFO,MEMORY_TYPES,MEMORY_PAGE_SIZE,type AiTool,type MemoryType } from "@sololog/core/contract";
import { ElButton,ElDialog,ElEmpty,ElInput,ElOption,ElPagination,ElPopover,ElSelect } from "element-plus";
import { Cable,ChevronDown,ChevronRight,ExternalLink,Footprints,Globe2,RefreshCw,Search,SlidersHorizontal,Sparkles } from "lucide-vue-next";
import { useDebounceFn } from "@vueuse/core";
import { computed,ref,shallowRef,watch } from "vue";
import { api,messageOf } from "../../api/index.ts";
import { memoryTime,useMemoryStore } from "../../stores/memory.ts";
import { useUiStore } from "../../stores/ui.ts";
import MemoryDetail from "./MemoryDetail.vue";

const props=defineProps<{projectId?:string}>();
const emit=defineEmits<{personal:[]}>();
const ui=useUiStore();
const memory=useMemoryStore();
const drawer=ref<InstanceType<typeof MemoryDetail>>();
const banks=shallowRef<{id:string;name:string}[]>([]);
const selected=ref(props.projectId?"":memory.nextBank);
memory.nextBank="";
const expected=ref("");
const q=ref("");
const page=ref(1);
const type=ref<MemoryType>();
const state=ref<"valid"|"invalidated"|"all">("valid");
const source=ref<AiTool>();
const time=ref<"created_at"|"mentioned_at">("mentioned_at");
const assistant=ref(false);
const loading=ref(false);
const problem=ref("");
const result=shallowRef<Awaited<ReturnType<typeof api.memory.list.query>>>();
const icons={world:Globe2,experience:Footprints,observation:Sparkles};
const all=computed(()=>Object.values(result.value?.counts??{}).reduce((a,b)=>a+b,0));
const filtered=computed(()=>!!source.value || state.value!=="valid" || time.value!=="mentioned_at");
const ready=computed(()=>memory.ready && !!selected.value);
let serial=0;
async function load(){
  if(!ready.value) return;
  const id=++serial;
  loading.value=true;
  problem.value="";
  try {
    const data=await api.memory.list.query({projectId:props.projectId,instance:memory.instance,bank:selected.value,
      page:page.value,q:q.value,type:type.value,state:state.value,source:source.value,time:time.value});
    if(id!==serial) return;
    if(!data.items.length && data.total && page.value>1){page.value=1;return;}
    result.value=data;
  } catch(e){if(id===serial){problem.value=messageOf(e);result.value=undefined;}}
  finally {if(id===serial) loading.value=false;}
}
async function readBanks(){
  const id=++serial;
  const previous=selected.value;
  selected.value="";
  result.value=undefined;
  problem.value="";
  banks.value=[];
  expected.value="";
  loading.value=false;
  if(!memory.ready) {selected.value="";return;}
  loading.value=true;
  try {
    const data=await api.memory.banks.query({instance:memory.instance,projectId:props.projectId});
    if(id!==serial) return;
    banks.value=data.rows;
    expected.value=data.expected;
    selected.value=data.rows.find(b=>b.id===previous)?.id??data.rows[0]?.id??"";
    if(selected.value) await load();
  } catch(e){if(id===serial) {selected.value="";problem.value=messageOf(e);}}
  finally {if(id===serial) loading.value=false;}
}
function reload(){
  result.value=undefined;
  if(page.value===1) void load();
  else page.value=1;
}
function reset(){
  q.value="";
  state.value="valid";
  source.value=undefined;
  type.value=undefined;
  time.value="mentioned_at";
}
watch([type,state,source,time],reload);
watch(q,useDebounceFn(reload,300));
watch(page,()=>void load());
watch([()=>memory.status,()=>props.projectId],()=>void readBanks());
void memory.refresh();
</script>

<template>
  <section
    class="memories"
    :class="{embedded:projectId}"
  >
    <header>
      <h1 v-if="!projectId">
        个人记忆
      </h1>
      <small v-else>仅查看当前项目的记忆库</small>
      <ElButton
        text
        class="connection"
        @click="ui.openSettings('memory')"
      >
        <i :class="{connected:memory.ready}" />Hindsight {{ memory.ready?'已连接':memory.instance?'未连接':'未接入' }}<ChevronDown :size="14" />
      </ElButton>
      <span class="grow" />
      <ElButton
        v-if="memory.ready"
        text
        @click="memory.external('http://127.0.0.1:'+memory.status?.host?.console)"
      >
        管理台<ExternalLink :size="14" />
      </ElButton>
      <ElButton
        text
        type="primary"
        :icon="RefreshCw"
        :loading="loading || memory.loading"
        @click="memory.refresh()"
      >
        刷新
      </ElButton>
    </header>
    <div
      v-if="memory.ready"
      class="bar"
    >
      <template v-if="projectId">
        <strong>{{ selected || expected }}</strong>
        <ElButton
          v-if="selected"
          link
          type="primary"
          @click="memory.nextBank=selected;emit('personal')"
        >
          在个人记忆中打开
        </ElButton>
      </template>
      <ElSelect
        v-else
        v-model="selected"
        filterable
        aria-label="记忆库"
        placeholder="选择记忆库"
        class="bank"
        @change="reload"
      >
        <ElOption
          v-for="bank in banks"
          :key="bank.id"
          :value="bank.id"
          :label="bank.name"
        >
          {{ bank.name }} <small v-if="bank.id!==bank.name"> · {{ bank.id }}</small>
        </ElOption>
      </ElSelect>
      <span class="grow" />
      <ElInput
        v-model="q"
        clearable
        :prefix-icon="Search"
        maxlength="500"
        placeholder="搜索记忆或上下文"
      />
      <ElPopover
        trigger="click"
        :width="260"
        placement="bottom-end"
      >
        <template #reference>
          <ElButton
            :icon="SlidersHorizontal"
            :type="filtered?'primary':'default'"
          >
            筛选
          </ElButton>
        </template>
        <div class="memory-filter">
          <label>状态</label>
          <ElSelect
            v-model="state"
            aria-label="记忆状态"
          >
            <ElOption
              v-for="(label,key) in {valid:'有效',invalidated:'已失效',all:'全部'}"
              :key="key"
              :value="key"
              :label="label"
            />
          </ElSelect>
          <label>来源助手</label>
          <ElSelect
            v-model="source"
            clearable
            aria-label="来源助手"
            placeholder="全部"
          >
            <ElOption
              v-for="tool in AI_TOOLS"
              :key="tool"
              :value="tool"
              :label="AI_TOOL_INFO[tool].name"
            />
          </ElSelect>
          <small>按来源元数据筛选，未标注助手的记忆仅在全部中显示。</small>
          <label>时间排序</label>
          <ElSelect
            v-model="time"
            aria-label="时间排序"
          >
            <ElOption
              value="mentioned_at"
              label="最近提及优先"
            />
            <ElOption
              value="created_at"
              label="最近入库优先"
            />
          </ElSelect>
          <ElButton
            link
            type="primary"
            @click="reset"
          >
            重置筛选
          </ElButton>
        </div>
      </ElPopover>
    </div>
    <nav v-if="memory.ready">
      <ElButton
        text
        :aria-current="!type?'page':undefined"
        @click="type=undefined"
      >
        全部 <small>{{ all }}</small>
      </ElButton>
      <ElButton
        v-for="(label,key) in MEMORY_TYPES"
        :key="key"
        text
        :aria-current="type===key?'page':undefined"
        @click="type=key"
      >
        {{ label }} <small>{{ result?.counts[key]??0 }}</small>
      </ElButton>
      <span class="grow" />
      <ElButton
        text
        :icon="Cable"
        @click="assistant=true"
      >
        助手接入
      </ElButton>
    </nav>
    <ElEmpty
      v-if="!memory.ready"
      :image-size="80"
      :description="memory.problem || (memory.loading?'正在检查服务…':memory.instance?'当前服务未就绪，请检查 Docker 和原容器。':'连接本机 Hindsight 后，即可查看和修改记忆。')"
    >
      <ElButton
        type="primary"
        @click="ui.openSettings('memory')"
      >
        {{ memory.instance?'管理容器':'接入 Hindsight' }}
      </ElButton>
    </ElEmpty>
    <ElEmpty
      v-else-if="problem || !selected || !result?.items.length"
      :image-size="70"
      :description="problem || (loading?'正在读取记忆…':!selected?(expected?'未找到对应的项目库，请核对助手配置。':'暂无记忆库，接入助手并首次写入后再刷新。'):'没有匹配的记忆')"
    >
      <ElButton
        v-if="!loading && selected && !problem"
        text
        type="primary"
        @click="reset"
      >
        清除筛选
      </ElButton>
    </ElEmpty>
    <template v-else>
      <div class="columns labels">
        <span>类型</span><span>记忆内容</span><span>来源</span><span>{{ time==='created_at'?'入库时间':'最近提及' }}</span>
      </div>
      <ElButton
        v-for="item in result.items"
        :key="item.id"
        text
        class="memory-row"
        @click="drawer?.open(item.id)"
      >
        <span
          class="kind"
          :class="item.type"
        ><component
          :is="icons[item.type]"
          :size="15"
        />{{ MEMORY_TYPES[item.type] }}</span>
        <span class="copy">
          <b>{{ item.text }}</b>
          <small v-if="item.invalid || item.edited || item.context">{{ item.invalid?'已失效 · ':item.edited?'已编辑 · ':'' }}{{ item.context }}</small>
        </span>
        <small class="origin">{{ item.type==='observation' && item.sources.length ?item.sources.length+' 条来源':item.source || '—' }}</small>
        <small class="when">{{ memoryTime(item.time) }}</small>
        <ChevronRight :size="15" />
      </ElButton>
      <footer>
        <small>共 {{ result.total }} 条 · 仅保存在本机服务，资料上传和发布均不包含记忆</small>
        <ElPagination
          v-if="result.total>MEMORY_PAGE_SIZE"
          v-model:current-page="page"
          :page-size="MEMORY_PAGE_SIZE"
          :total="result.total"
          layout="prev, pager, next"
          :pager-count="5"
          size="small"
        />
      </footer>
    </template>
    <MemoryDetail
      ref="drawer"
      :instance="memory.instance"
      :project-id="projectId"
      :bank="selected"
      :items="result?.items??[]"
      @saved="load"
    />
    <ElDialog
      v-model="assistant"
      title="助手接入 Hindsight"
      width="min(490px,94vw)"
      append-to-body
      align-center
    >
      <p>{{ AI_TOOLS.map(tool=>AI_TOOL_INFO[tool].name).join('、') }} 可通过官方插件或 MCP 直连。</p>
      <p>API http://127.0.0.1:{{ memory.status?.host?.api }}</p>
      <p>记忆库 {{ selected || expected || '等待首次写入' }}</p>
      <p>同一项目的客户端请配置相同的 bankId。项目默认按 Git 仓库名匹配，同名或自定义映射请核对 mapPathToBank。</p>
      <p>选择记忆库不会改写客户端配置。助手独立采集与召回，关闭 SoloBase 后仍可使用。内置问答沿用原权限。</p>
      <ElButton
        link
        type="primary"
        @click="memory.external('https://hindsight.ai/oss/sdks/integrations/coding-agents')"
      >
        官方接入说明
      </ElButton>
    </ElDialog>
  </section>
</template>

<style scoped>
.memories {container-type:inline-size;max-width:1140px;margin:auto;padding:32px clamp(18px,4vw,58px);}
.embedded {padding:12px 2px;margin:0;max-width:none;overflow:auto;}
header,.bar,nav,footer,.kind {display:flex;align-items:center;gap:10px;flex-wrap:wrap;}
.grow {flex:1;}
header .el-button,.bar .el-button,nav .el-button,.memory-row {margin:0;}
h1 {margin:0;font-size:var(--resource-title-size);}
small,.labels,.memory-row :deep(>span>svg:last-child) {color:var(--el-text-color-secondary);font-weight:400;}
.connection {font-weight:400;color:var(--el-text-color-regular);font-size:var(--font-size-ui);}
i {width:7px;height:7px;border-radius:50%;background:var(--el-color-info);margin-right:6px;}
i.connected {background:var(--el-color-success);}
.bar {margin:24px 0 12px;}
.bank {width:min(235px,100%);}
.bar .el-input {width:clamp(170px,32%,320px);}
.bar strong {overflow-wrap:anywhere;}
nav {border-bottom:1px solid var(--el-border-color-light);gap:6px;}
nav .el-button {height:42px;border-radius:0;padding:0 10px;}
nav .el-button[aria-current] {color:var(--el-color-primary);box-shadow:inset 0 -2px currentColor;}
nav small {margin-left:7px;}
.columns,.memory-row :deep(>span) {display:grid;width:100%;align-items:center;grid-template-columns:94px minmax(0,1fr) 14% 114px 16px;gap:12px;text-align:left;}
.labels {padding:14px 12px;background:var(--el-fill-color-lighter);font-size:var(--font-size-ui);}
.memory-row {padding:13px 12px;width:100%;height:auto;min-height:62px;border-bottom:1px solid var(--el-border-color-lighter);border-radius:0;}
.memory-row b,.memory-row small {display:block;overflow:hidden;text-overflow:ellipsis;line-height:1.55;white-space:nowrap;}
.memory-row b {font-weight:500;}
.copy {overflow:hidden;}
.kind {font-size:var(--font-size-ui);gap:5px;color:var(--el-color-primary);}
.experience {color:var(--el-color-success);}
.observation {color:var(--tile-purple);}
footer {margin-top:18px;justify-content:space-between;}
.memory-filter {display:grid;gap:10px;}
@container(max-width:720px) {
  .columns,.memory-row :deep(>span) {grid-template-columns:88px minmax(0,1fr) 102px 14px;gap:6px;}
  .labels span:nth-child(3),.memory-row .origin {display:none;}
}
@container(max-width:500px) {
  .labels span:nth-child(4),.memory-row .when,.bar .grow {display:none;}
  .columns,.memory-row :deep(>span) {grid-template-columns:80px minmax(0,1fr) 14px;}
  .bar .el-input {flex:1;}
  .bank {width:100%;}
}
</style>
