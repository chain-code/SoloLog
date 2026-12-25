<script setup lang="ts">
import { ABILITY_TYPES, type PackageType, type ProjectAsset } from "@sololog/core/contract";
import { ElButton, ElCheckbox, ElInput, ElTag, ElTooltip } from "element-plus";
import { History, Brain, Cable, ChevronRight, Download, Folders, LibraryBig, Plus, RefreshCw, Search, ShieldCheck } from "lucide-vue-next";
import { computed, ref, watch } from "vue";
import { runCommand } from "../../shell/commands.ts";
import { LIBRARY_ICONS } from "../../shell/navigation.ts";
import { projectGroups, projectKinds, type ProjectFilter } from "../../stores/projects.ts";
import { useResourcesStore } from "../../stores/resources.ts";
import { resourceLabels } from "../../stores/resourceUtils.ts";

const props=defineProps<{
  projectId:string; items:ProjectAsset[]; scanning:boolean; saving?:"compare"|"batch"|ProjectAsset; stamp:string; error:string;
}>();
const emit=defineEmits<{
  refresh:[]; records:[]; install:[]; read:[row:ProjectAsset, library?:boolean]; compare:[row:ProjectAsset]; save:[items:ProjectAsset[],mode?:"batch"]
}>();
type Tab=PackageType|"memory";
const tab=ref<Tab>("skill");
const showInventory=computed(()=>tab.value!=="memory");
const sub=ref(false);
const query=ref("");
const marked=ref<string[]>([]);
const scroller=ref<HTMLElement>();
const kind=computed(()=>tab.value==="memory"?{label:"相关记忆",title:"相关记忆"}:projectKinds[tab.value]);
const groups=computed(()=>projectGroups(props.items));
const children=computed(()=>projectGroups(props.items,true).skill);
const selectedTitle=computed(()=>selected.value.length && selected.value.every(r=>r.type===selected.value[0].type)
  ?projectKinds[selected.value[0].type].title:kind.value.title);
const library=useResourcesStore();
function info(row:ProjectAsset) {
  if(row.library)return library.lookup({type:row.type,id:row.library.id})?.abilityInfo;
}
const visible=computed(()=>{
  const rows=sub.value ? children.value : tab.value==="memory"?[]:groups.value[tab.value];
  const term=query.value.trim().toLowerCase();
  return rows.filter(r=>[r.title,r.description,r.client,r.id,info(r)?.title??"",info(r)?.description??""].some(s=>s.toLowerCase().includes(term)));
});
const eligible=computed(()=>visible.value.filter(row=>!row.library));
const selected=computed(()=>eligible.value.filter(row=>marked.value.includes(row.id)));
const busy=computed(()=>props.scanning || !!props.saving);

function choose(type:Tab,child=false,term="") {
  tab.value=type;
  sub.value=child;
  query.value=term;
  marked.value=[];
  scroller.value?.scrollTo({top:0});
}
function locate({type,query}:ProjectFilter) {
  const nested=!!query && !groups.value[type].some(row=>row.title===query);
  choose(type,nested,query);
}
function toggle(id:string,value:boolean) {
  marked.value=value ? [...marked.value,id] : marked.value.filter(key=>key!==id);
}
watch(()=>props.scanning,()=>{marked.value=[];});
defineExpose({locate});
</script>

<template>
  <div class="inventory">
    <header>
      <h1>项目资源</h1>
      <ElTooltip content="只读扫描本机目录，不启动工具或修改代码">
        <ElTag
          type="info"
          class="shield"
        >
          <ShieldCheck :size="14" /> 代码只读
        </ElTag>
      </ElTooltip>
      <div class="controls">
        <ElTooltip content="配置项目中的 AI 客户端，将生成的资料直接投递至收集箱">
          <ElButton
            text
            :icon="Cable"
            aria-label="MCP 自动投递"
            @click="runCommand('app.mcp')"
          >
            MCP
          </ElButton>
        </ElTooltip>
        <ElButton
          :icon="History"
          @click="emit('records')"
        >
          安装记录
        </ElButton>
        <ElButton
          :icon="RefreshCw"
          aria-label="刷新"
          :disabled="!!saving"
          class="scan"
          :loading="scanning"
          title="重新扫描项目中的四类资源"
          @click="emit('refresh')"
        >
          {{ scanning ? '扫描中…' : '刷新' }}
        </ElButton>
        <ElButton
          type="primary"
          :icon="Download"
          @click="emit('install')"
        >
          从库安装
        </ElButton>
      </div>
    </header>
    <div class="sb-skill-tabs">
      <ElButton
        v-for="type in ABILITY_TYPES"
        :key="type"
        text
        :aria-label="projectKinds[type].label"
        :aria-current="tab===type?'page':undefined"
        @click="choose(type)"
      >
        <component
          :is="LIBRARY_ICONS[projectKinds[type].icon]"
          :size="17"
        />
        {{ projectKinds[type].label }}<small class="count">{{ groups[type].length }}</small>
      </ElButton>
      <ElButton
        text
        aria-label="工具"
        :aria-current="tab==='tool'?'page':undefined"
        @click="choose('tool')"
      >
        <component
          :is="LIBRARY_ICONS.SquareTerminal"
          :size="17"
        />工具<small class="count">{{ groups.tool.length }}</small>
      </ElButton>
      <ElButton
        text
        :aria-current="tab==='memory'?'page':undefined"
        @click="choose('memory')"
      >
        <Brain :size="17" />相关记忆
      </ElButton>
      <small
        v-if="stamp"
        class="stamp"
      >上次扫描 {{ stamp }}</small>
    </div>
    <slot
      v-if="tab==='memory'"
      name="memory"
    />
    <div
      v-if="showInventory"
      class="scope"
    >
      <template v-if="selected.length">
        <strong>已选 {{ selected.length }} 项</strong>
        <ElButton
          type="primary"
          :icon="LibraryBig"
          :disabled="busy && saving!=='batch'"
          class="save-selection"
          :loading="saving==='batch'"
          @click="emit('save',selected,'batch')"
        >
          {{ saving==='batch' ? '存入中…' : '存入 '+selectedTitle+'（'+selected.length+'）' }}
        </ElButton>
        <ElButton
          text
          :disabled="busy"
          @click="marked=[]"
        >
          取消选择
        </ElButton>
      </template>
      <template v-else>
        <b>{{ sub ? '子项目' : '当前项目' }}</b><small>· {{ visible.length }} 项</small>
        <ElButton
          v-if="sub"
          link
          type="primary"
          @click="choose(tab)"
        >
          返回当前项目
        </ElButton>
      </template>
      <ElInput
        v-model="query"
        class="search"
        type="search"
        aria-label="筛选项目资源"
        placeholder="搜索名称或用途"
        clearable
        :prefix-icon="Search"
        @input="marked=[]"
      />
    </div>
    <div
      v-if="showInventory"
      ref="scroller"
      class="scroller"
    >
      <div class="grid">
        <div class="line first">
          <ElCheckbox
            aria-label="选择全部可存入资源"
            :disabled="busy || !eligible.length"
            :model-value="!!selected.length && selected.length===eligible.length"
            :indeterminate="!!selected.length && selected.length<eligible.length"
            @change="checked=>marked=checked ? eligible.map(row=>row.id):[]"
          />
          <span>{{ tab==="memory"?"资源":resourceLabels[tab] }} 名称与用途</span>
          <span class="source">项目来源</span><span>资料库状态</span><span class="action">操作</span>
        </div>
        <div
          v-for="row in visible"
          :key="row.id"
          :class="['line',{marked:!row.library && marked.includes(row.id)}]"
          @click="emit('read',row)"
        >
          <span
            class="check"
            @click.stop
          >
            <ElCheckbox
              v-if="!row.library"
              :aria-label="'选择 '+row.title"
              :disabled="busy"
              :model-value="marked.includes(row.id)"
              @change="value=>toggle(row.id,!!value)"
            />
          </span>
          <div class="name">
            <span class="tile"><component
              :is="LIBRARY_ICONS[projectKinds[row.type].icon]"
              :size="19"
            /></span>
            <div>
              <ElButton
                link
                :aria-label="'阅读 '+row.title"
                @click.stop="emit('read',row)"
              >
                {{ info(row)?.title || row.title }}<ChevronRight :size="13" />
              </ElButton>
              <small>{{ info(row)?.title ? row.title : resourceLabels[row.type] }} · {{ info(row)?.description || row.description }}</small>
            </div>
          </div>
          <div
            class="source"
            :title="row.id"
          >
            {{ row.client }}<small>{{ row.id }}</small>
          </div>
          <span
            class="state"
            :class="row.library?.state"
          >
            {{ row.library ? row.library.state==='diff' ? '有变化' : '已收录' : '未收录' }}
          </span>
          <div
            class="action"
            @click.stop
          >
            <ElButton
              v-if="!row.library"
              link
              type="primary"
              :icon="Plus"
              :disabled="busy && saving!==row"
              :loading="saving===row"
              @click="emit('save',[row])"
            >
              {{ saving===row ? '存入中…' : '存入 '+projectKinds[row.type].title }}
            </ElButton>
            <ElButton
              v-else-if="row.library.state==='diff'"
              link
              type="primary"
              :disabled="busy"
              @click="emit('compare',row)"
            >
              查看变更
            </ElButton>
            <ElButton
              v-else
              link
              type="primary"
              @click="emit('read',row,true)"
            >
              查看库中版
            </ElButton>
          </div>
        </div>
        <p
          v-if="!visible.length"
          class="empty"
          :role="error ? 'alert':'status'"
        >
          {{ error || (scanning ? '正在扫描项目…' : query ? '没有匹配的资源' : '没有发现可独立收录的'+kind.label) }}
        </p>
      </div>
      <ElButton
        v-if="!sub && tab==='skill' && children.length && !query"
        text
        class="tail"
        @click="choose('skill',true)"
      >
        <ChevronRight :size="14" /><Folders :size="16" />查看子项目中的 Skills
      </ElButton>
    </div>
  </div>
</template>

<style scoped>
.inventory { min-height:0; display:flex; flex-direction:column; flex:1; }
header,.scope,.name,.state,.controls { display:flex; align-items:center; gap:10px; }
.controls,.search,.stamp { margin-left:auto; }
h1 { margin:0; font-size:var(--resource-title-size); line-height:1.4; }
.controls { gap:0; }
.scan { min-width:96px; }
.save-selection { min-width:154px; }
.action .el-button.is-link { min-width:96px; justify-content:flex-end; }
.shield :deep(svg) { vertical-align:text-bottom; }
.sb-skill-tabs { gap:24px; align-items:center; margin-top:18px; }
.sb-skill-tabs .el-button { padding:0 2px 12px; border-radius:0; border-bottom:2px solid transparent; color:var(--text-secondary); margin:0 0 -1px; height:auto; font-size:var(--font-size-lead); }
.sb-skill-tabs .el-button:hover { background:none; color:var(--accent-text); }
.sb-skill-tabs :deep(.el-button > span) { gap:7px; }
.sb-skill-tabs [aria-current] { color:var(--accent-text); font-weight:600; border-color:var(--accent); }
small { font-size:var(--font-size-small); color:var(--text-secondary); }
.count { padding:1px 6px; background:var(--group-bg); border-radius:var(--radius); }
[aria-current] .count { background:var(--accent-soft); color:var(--accent-text); }
.stamp { padding-bottom:11px; }
.scope { min-height:58px; gap:8px; }
.scope strong { color:var(--accent-text); font-size:var(--font-size-ui); }
.search { width:min(190px,32%); }
.scroller { flex:1; min-height:0; overflow:auto; overscroll-behavior:contain; }
.grid { border:1px solid var(--separator); border-radius:var(--radius-popover); overflow:clip; }
.line { display:grid; grid-template-columns:34px minmax(0,1.55fr) minmax(0,1fr) minmax(95px,.47fr) 110px; min-height:74px; padding:7px 16px; align-items:center; border-top:1px solid var(--separator); cursor:pointer; font-size:var(--font-size-ui); }
.line:hover { background:var(--panel-bg); }
.line.marked { background:var(--accent-soft); }
.line.first { position:sticky; top:0; z-index:1; cursor:default; min-height:38px; background:var(--group-bg); color:var(--text-secondary); font-size:var(--font-size-small); border:0; }
.check { display:flex; align-items:center; }
.name,.source { padding-right:12px; min-width:0; }
.name .el-button { font-size:var(--font-size-title); font-weight:600; white-space:normal; text-align:left; }
.name :deep(.el-button span) { display:inline; overflow-wrap:anywhere; }
.name svg { color:var(--text-tertiary); vertical-align:middle; }
.name small,.source small { margin-top:3px; display:block; }
.name small { font-size:var(--font-size-ui); }
.source small { font-family:var(--font-mono); overflow:hidden; white-space:nowrap; text-overflow:ellipsis; }
.tile { display:grid; place-items:center; flex:none; width:36px; height:36px; background:var(--accent-soft); border-radius:var(--radius-popover); }
.name .tile svg { color:var(--accent-text); }
.state { gap:6px; color:var(--text-secondary); }
.state::before { content:""; width:6px; height:6px; border-radius:var(--radius-pill); background:currentColor; }
.state.diff { color:var(--warning-text); }
.state.in { color:var(--success-text); }
.action { text-align:right; }
.empty { text-align:center; color:var(--text-secondary); padding-block:25px; }
.tail { margin-top:8px; color:var(--text-secondary); }
.tail svg { margin-right:6px; }
@media (max-height:790px) {
  .line { min-height:60px; }
  .scope { min-height:45px; }
  .sb-skill-tabs { margin-top:12px; }
}
@container (max-width:860px) {
  .line { grid-template-columns:28px minmax(0,1.5fr) minmax(0,1fr) 80px 92px; padding-inline:10px; }
  .stamp,.tile { display:none; }
  .sb-skill-tabs { gap:14px; }
}
@container (max-width:630px) {
  .line { grid-template-columns:25px minmax(0,1fr) 64px 84px; padding-inline:6px; }
  .source,.shield,.sb-skill-tabs svg,.state::before { display:none; }
  .sb-skill-tabs { gap:8px; justify-content:space-between; }
  .scope,header { flex-wrap:wrap; }
  .name .el-button,.action .el-button,.name small,.state { font-size:var(--font-size-small); }
  .search { width:125px; }
}
</style>
