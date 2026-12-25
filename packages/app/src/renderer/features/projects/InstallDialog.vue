<script setup lang="ts">
import { ABILITY_TYPES, AI_TOOLS, AI_TOOL_INFO, type Installed } from "@sololog/core/contract";
import { ElButton, ElDialog, ElInput, ElOption, ElSelect, type ButtonInstance } from "element-plus";
import { FileText, Folder, FolderGit2, FolderMinus, Search } from "lucide-vue-next";
import { computed, ref, watch } from "vue";
import { api, messageOf } from "../../api/index.ts";
import { useNavigation } from "../../shell/navigation.ts";
import { choices, useInstallStore } from "../../stores/install.ts";
import { useProjectsStore } from "../../stores/projects.ts";
import { useResourcesStore } from "../../stores/resources.ts";
import { resourceKey, resourceLabels } from "../../stores/resourceUtils.ts";
import { useUiStore } from "../../stores/ui.ts";

const store = useInstallStore();
const projects = useProjectsStore();
const library = useResourcesStore();
const ui = useUiStore();
const nav = useNavigation();
const target = computed(()=>store.target);
const plan = computed(()=>store.plan);
const project = computed(()=>projects.items.find(item=>item.id === target.value?.projectId));
const candidates = computed(()=>choices(library.items,target.value?.filter ?? {query:""}));
const labels={skill:"Skills",agent:"Agents",workflow:"工作流"};
const destinations=[{label:"Codex",prefix:".agents/skills/"},{label:"Claude Code",prefix:".claude/skills/"}];
const folders=computed(()=>destinations.map(side=>{
  const paths=[...(plan.value?.paths??[]),...(plan.value?.retained??[])].filter(p=>p.startsWith(side.prefix));
  const dir=paths[0]?.split("/").slice(0,3).join("/")+"/";
  return {...side,dir,files:paths.map(path=>({path,name:path.slice(dir.length),kept:plan.value?.retained?.includes(path)}))};
}));
const source = {current:"来源一致",changed:"来源已更新",removed:"来源已移除"};
const files = {installed:"文件已安装",modified:"副本已改动",missing:"副本缺失",local:"仅本机关联",unknown:"文件待核实"};
const readiness = {ready:"依赖已满足",missing:"缺少依赖",unknown:"依赖待核实"};
const rechecked=ref("");
watch(target,()=>rechecked.value="");
async function checkFiles(){
  rechecked.value="";
  try{
    if(await store.recheck())rechecked.value="已重新核对两个项目入口和配套文件，未写入新文件。";
  }catch(e){ui.error(messageOf(e));}
}
function viewProject(){
  const id=store.result?.projectId;
  store.close();
  if(id)void nav.openProject(id);
}
const action = computed(()=>plan.value?.retained?.length ? "确认补齐" : plan.value?.mode === "local" ? "确认启用" : "确认安装");

watch(()=>library.binding,()=>{store.close(); void store.refresh("","");});

function open(row:Installed) {
  store.close();
  void nav.openResource(row.ref);
}

const removal = computed(()=>projects.items.find(item=>item.id===projects.removeId));
const removing = ref(false);
const removeError = ref("");
const cancel = ref<ButtonInstance>();

async function unbind() {
  if (!removal.value || removing.value) return;
  const {id,name} = removal.value;
  removing.value = true;
  removeError.value = "";
  try {
    await api.install.unbind.mutate({projectId:id,confirmed:true});
    if (target.value?.projectId===id) store.close();
    projects.removeId = "";
    projects.forget(id);
    ui.closeOverlay();
    ui.success("已移除「"+name+"」，本机文件已保留。");
    if (nav.inProjects.value && nav.projectId.value===id) await nav.openPage("home");
  } catch (error) {
    removeError.value = messageOf(error);
  } finally {
    removing.value = false;
  }
}
</script>

<template>
  <ElDialog
    :model-value="!!target"
    class="install-dialog"
    :title="store.inventory ? project?.name + ' · 安装记录' : store.result ? '操作完成' : target?.item ? '核对安装与启用' : '从库安装'"
    width="min(665px, 92vw)"
    :show-close="!store.saving"
    :close-on-click-modal="false"
    :close-on-press-escape="!store.saving"
    @update:model-value="store.close"
  >
    <div
      v-if="target"
      class="install-body"
    >
      <template v-if="store.inventory">
        <span v-if="store.listError">{{ store.listError }}</span>
        <span v-else-if="!store.rows.length">本项目还没有安装或启用的资源。</span>
        <section
          v-for="row in store.rows"
          :key="resourceKey(row.ref) + row.client"
        >
          <strong>{{ row.title }} · {{ row.ref.type==='skill'?'Skill':row.ref.type==='workflow'?'工作流':AI_TOOL_INFO[row.client].name }}</strong>
          <div>版本 {{ row.version }} · {{ source[row.source] }}</div>
          <div
            v-if="row.ref.type==='skill'&&!row.paths.length"
            class="problem"
          >
            上次未安装 · 0 个文件，未在项目中写入该 Skill
          </div>
          <div v-else-if="row.ref.type==='workflow'">
            已在本机启用
          </div>
          <div v-else>
            {{ files[row.files] }} · 客户端{{ row.recognized === 'verified' ? '已识别' : '待核实' }} · {{ readiness[row.ready] }}
          </div>
          <div
            v-for="side in row.clients"
            :key="side.name"
            class="entry"
          >
            {{ side.name }} · {{ files[side.files] }}<code>{{ side.entry }}</code>
          </div>
          <div v-if="row.dependencies.length">
            依赖 · {{ row.dependencies.join("、") }}
          </div>
          <div v-if="row.ref.type!=='skill'||row.paths.length">
            {{ row.usage }}
          </div>
          <ElButton
            v-if="row.ref.type==='skill'&&row.source!=='removed'&&row.clients?.some(r=>r.files!=='installed')"
            type="primary"
            link
            @click="store.start({...target!,item:choices(library.items,{query:'',type:'skill'}).find(r=>r.id===row.ref.id)})"
          >
            重新核对安装
          </ElButton>
          <ElButton
            v-if="row.source !== 'removed'"
            link
            type="primary"
            @click="open(row)"
          >
            查看详情
          </ElButton>
        </section>
      </template>
      <template v-else-if="store.result">
        <strong>{{ store.result.title }} · {{ project?.name }} · {{ store.result.ref.type==='skill'?'Skill':resourceLabels[store.result.ref.type] }}</strong>
        <div>{{ files[store.result.files] }}</div>
        <div
          v-for="side in store.result.clients"
          :key="side.name"
          class="entry"
        >
          <b>{{ side.name }} · {{ side.files==='installed'?'文件回读通过':files[side.files] }}</b>
          <code>{{ side.entry }}</code>
        </div>
        <div v-if="store.result.clients">
          客户端识别待核实。重新加载项目后，可在两个客户端分别检查下方命令。
        </div>
        <div>用法 · {{ store.result.usage }}</div>
        <div
          v-if="rechecked"
          role="status"
        >
          {{ rechecked }}
        </div>
      </template>
      <template v-else-if="target.item">
        <strong>{{ target.item.abilityInfo?.title || target.item.title }}</strong>
        <span v-if="!projects.items.length">请先从侧栏接入本机项目。</span>
        <ElSelect
          v-else
          :model-value="target.projectId"
          aria-label="目标项目"
          placeholder="选择目标项目"
          :disabled="store.saving"
          @change="projectId => store.start({...target!,projectId})"
        >
          <ElOption
            v-for="item in projects.items"
            :key="item.id"
            :label="item.name"
            :value="item.id"
          />
        </ElSelect>
        <ElSelect
          v-if="target.item.type === 'agent'"
          :model-value="target.client"
          aria-label="安装客户端"
          :disabled="store.saving"
          @change="client => store.start({...target!,client})"
        >
          <ElOption
            v-for="tool in AI_TOOLS"
            :key="tool"
            :label="AI_TOOL_INFO[tool].name"
            :value="tool"
          />
        </ElSelect>
        <span v-if="store.loading">正在核对项目、版本和依赖…</span>
        <template v-if="plan">
          <code>{{ plan.root }}</code>
          <div :title="plan.version">
            资源版本 · {{ plan.version.slice(0,12) }}
          </div>
          <div v-if="plan.ref.type !== 'workflow'">
            客户端版本 · {{ plan.clientVersion || "待核实" }}
          </div>
          <div>依赖 · {{ plan.dependencies.join("、") || "无" }}</div>
          <template v-if="plan.ref.type==='skill' && plan.paths.length">
            <b>将在项目中新增 {{ plan.paths.length }} 个文件</b>
            <section
              v-for="side in folders"
              :key="side.label"
              class="package"
            >
              <div><Folder :size="16" /><code>{{ side.dir }}</code><b>{{ side.label }}</b></div>
              <div
                v-for="file in side.files"
                :key="file.path"
              >
                <FileText :size="14" /><code>{{ file.name }}</code><small>{{ file.kept?'已存在':'＋ 新增' }}</small>
              </div>
            </section>
          </template>
          <div v-else-if="plan.paths.length">
            拟新增文件
            <code
              v-for="path in plan.paths"
              :key="path"
            >{{ path }}</code>
          </div>
          <div>{{ plan.impact }}</div>
          <strong
            v-for="message in plan.blocked"
            :key="message"
            class="problem"
          >{{ message }}</strong>
        </template>
        <span
          v-if="store.problem"
          class="problem"
        >{{ store.problem }}</span>
      </template>
      <template v-else-if="target.filter">
        <ElButton
          text
          @click="store.start(target!,true)"
        >
          安装记录 {{ store.listError ? '待核实' : store.rows.length }}
        </ElButton>
        <ElInput
          v-model="target.filter.query"
          placeholder="搜索中文名、原名、用途或目录"
          :prefix-icon="Search"
          aria-label="搜索已归档资源"
          clearable
        />
        <div class="types">
          <ElButton
            text
            :bg="!target.filter.type"
            @click="target.filter.type=undefined"
          >
            全部
          </ElButton>
          <ElButton
            v-for="type in ABILITY_TYPES"
            :key="type"
            text
            :bg="target.filter.type===type"
            @click="target.filter.type=type"
          >
            {{ labels[type] }}
          </ElButton>
        </div>
        <span v-if="!candidates.length">没有匹配的正式资源。待办需先完成并归档。</span>
        <button
          v-for="item in candidates"
          :key="resourceKey(item)"
          class="candidate"
          @click="store.start({...target!,item})"
        >
          <b>{{ item.abilityInfo?.title || item.title }}</b>
          <small>{{ resourceLabels[item.type] }}{{ item.folder?' / '+item.folder:'' }}</small>
          <span>{{ item.abilityInfo?.description || item.description || '暂无用途说明' }}</span>
          <code>{{ item.title }}</code>
        </button>
      </template>
    </div>
    <template #footer>
      <ElButton
        v-if="store.inventory && project"
        text
        type="danger"
        @click="projects.removeId=project.id"
      >
        解除项目绑定
      </ElButton>
      <ElButton
        :disabled="store.saving"
        @click="store.close"
      >
        {{ store.result || store.inventory ? '完成' : '取消' }}
      </ElButton>
      <ElButton
        v-if="store.result?.clients"
        :disabled="store.saving"
        :loading="store.loading"
        @click="checkFiles"
      >
        重新检查
      </ElButton>
      <ElButton
        v-if="store.result"
        type="primary"
        @click="viewProject"
      >
        查看项目
      </ElButton>
      <ElButton
        v-if="!store.result && target?.item && target.filter && !store.saving"
        @click="store.start({...target!,item:undefined})"
      >
        重新选择
      </ElButton>
      <ElButton
        v-if="store.canConfirm || store.saving"
        type="primary"
        :loading="store.saving"
        @click="store.confirm"
      >
        {{ action }}
      </ElButton>
    </template>
  </ElDialog>
  <ElDialog
    :model-value="!!removal"
    title="移除本机项目？"
    width="min(433px,94vw)"
    append-to-body
    :show-close="!removing"
    :close-on-click-modal="!removing"
    :close-on-press-escape="!removing"
    @open="removeError=''"
    @opened="cancel?.ref?.focus()"
    @close="projects.removeId=''"
  >
    <template #header="{titleId,titleClass}">
      <div
        :id="titleId"
        :class="[titleClass,'remove-title']"
      >
        <FolderMinus :size="19" />移除本机项目？
      </div>
    </template>
    <div
      v-if="removal"
      class="remove-path"
    >
      <FolderGit2 :size="20" />
      <div>
        <strong>{{ removal.name }}</strong>
        <code>{{ removal.path }}</code>
      </div>
    </div>
    <p>移除后，SoloBase 将撤销对该项目的读取授权，并解除已启用的能力关联。</p>
    <strong>项目代码、已安装文件和资料库内容都会保留。</strong>
    <p
      v-if="removeError"
      class="remove-error"
      role="alert"
    >
      {{ removeError }}
    </p>
    <template #footer>
      <ElButton
        ref="cancel"
        :disabled="removing"
        @click="projects.removeId=''"
      >
        取消
      </ElButton>
      <ElButton
        type="danger"
        class="confirm-remove"
        :loading="removing"
        @click="unbind"
      >
        {{ removing ? "移除中…" : "确认移除" }}
      </ElButton>
    </template>
  </ElDialog>
</template>

<style scoped>
.remove-title,.remove-path { display:flex; align-items:center; gap:10px; }
.remove-title svg,.remove-error { color:var(--danger-text); }
.remove-title svg { background:var(--el-color-danger-light-9); box-sizing:content-box; padding:6px; border-radius:var(--radius-group); }
.remove-path { padding:10px 12px; border-radius:var(--radius-group); background:var(--el-fill-color-lighter); overflow-wrap:anywhere; }
.remove-path svg { flex:none; }
.remove-path code { display:block; color:var(--text-secondary); font-size:var(--font-size-small); user-select:text; }
.confirm-remove { min-width:100px; }
.install-body {
  display: grid;
  gap: 12px;
  max-height: 63vh;
  overflow: auto;
  overflow-wrap: anywhere;
  font-size: var(--font-size-ui);
  line-height: 1.65;
}
section { padding: 12px 0; border-bottom: 1px solid var(--separator); }
code { display: block; }
.candidate {
  text-align: left;
  background: transparent;
  color: inherit;
  font: inherit;
  cursor: pointer;
  border: 1px solid var(--separator);
  border-radius: var(--radius-group);
  padding: 10px 12px;
}
.types,.package div { display:flex; align-items:center; gap:7px; }
.types .el-button { margin:0; }
.candidate small,.package small,.candidate code,.entry code { color:var(--text-secondary); font-size:var(--font-size-small); }
.candidate small { float:right; }
.candidate span { display:block; margin:3px 0; }
.entry,.package { border:1px solid var(--separator); border-radius:var(--radius-group); padding:10px 12px; }
.package { padding:0; overflow:hidden; }
.package div { padding:4px 14px; }
.package div:first-child { background:var(--group-bg); padding:8px 12px; }
.package svg { flex:none; color:var(--accent-text); }
.package b,.package small { margin-left:auto; white-space:nowrap; }
.package small { color:var(--success-text); }
.candidate:hover { background: var(--accent-soft); }
.problem { color: var(--warning-text); }
</style>
