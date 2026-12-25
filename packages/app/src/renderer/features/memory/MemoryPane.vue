<script setup lang="ts">
import { HINDSIGHT_VERSION, memoryInputs, type CommandArgs, type MemoryDeploy } from "@sololog/core/contract";
import { useClipboard } from "@vueuse/core";
import { ElButton,ElDropdown,ElDropdownItem,ElDropdownMenu,ElCheckbox,ElInput,ElInputNumber,ElRadioButton,ElRadioGroup,ElSwitch } from "element-plus";
import { Box,ChevronDown,Power,RotateCw,ChevronLeft,Copy,ExternalLink,RefreshCw,SquareTerminal } from "lucide-vue-next";
import { computed,reactive,ref,watch } from "vue";
import { api,messageOf } from "../../api/index.ts";
import { confirmDanger } from "../../components/confirm.ts";
import { useMemoryStore } from "../../stores/memory.ts";
import { useUiStore } from "../../stores/ui.ts";

import MemoryModels from "./MemoryModels.vue";

const memory=useMemoryStore();
const section=ref("model");
const configurable=computed(()=>!!memory.status?.models && memory.ready && screen.value==="main");
const showModel=computed(()=>configurable.value && section.value==="model");
async function changeSection(value:string|number|boolean|undefined){
  if(value!==section.value && await memory.leaveModel()) section.value=String(value);
}
const ui=useUiStore();
const {copy,copied}=useClipboard({legacy:true});
const current=computed(()=>memory.status);
const host=computed(()=>current.value?.host);
const pending=ref<"ports"|"check"|"manage">();
const deploying=computed(()=>!!memory.deployment?.pending);
const busy=computed(()=>!!pending.value || deploying.value || memory.progress.busy || memory.loading);
const screen=ref<"main"|"deploy"|"logs">(memory.deployment?"deploy":"main");
const manual=ref(false);
const plan=reactive<MemoryDeploy>(memory.deployment?.plan??{name:"hindsight-local",model:"llama3",api:8888,console:9999,automatic:true});
const command=ref("");
const problem=ref("");
const warning=computed(()=>problem.value || memory.deployment?.error || memory.problem);
watch(()=>memory.deployment,attempt=>{if(!attempt && !manual.value) screen.value="main";});
const release=ref<Awaited<ReturnType<typeof api.memory.check.query>>>();
const messages:Record<string,string>={
  missing:"未检测到 Docker Desktop",unavailable:"Docker 或已绑定容器不可用",unsupported:"请核对本机 Docker 上下文、端口与数据卷",
  unbound:"接入本机 Hindsight",offline:"容器运行中，服务尚未就绪",stopped:"容器已停止",ready:"Hindsight 已连接",
};
const issue=computed(()=>memoryInputs["memory.deploy"].safeParse(plan).success?"":"请核对名称、模型和端口。端口应为 1024 至 65535 且不能相同。");
watch([plan,manual],async(_value,_old,onCleanup)=>{
  command.value="";
  if(!manual.value || issue.value) return;
  let active=true;
  onCleanup(()=>{active=false;});
  try {
    const result=await api.memory.command.query({...plan});
    if(active) command.value=result;
  } catch(e){if(active) problem.value=messageOf(e);}
});
async function freePorts(){
  if(busy.value) return;
  pending.value="ports";
  try {
    Object.assign(plan,await api.memory.ports.query());
    problem.value="";
  } catch(e){problem.value=messageOf(e);}
  finally {pending.value=undefined;}
}
function deploy(){
  if(busy.value || issue.value) return;
  problem.value="";
  void memory.deploy(plan);
}
async function execute(task:()=>Promise<unknown>,message:string){
  if(busy.value) return;
  pending.value="manage";
  problem.value="";
  try {
    if(!await memory.flush()) return;
    await task();
    screen.value="main";
    release.value=undefined;
    ui.success(message);
  } catch(e){problem.value=messageOf(e);ui.error(problem.value);}
  finally {pending.value=undefined;await memory.refresh(true);}
}
const confirm={
  restart:["重启容器","重启期间助手无法访问 Hindsight。请先暂停写入。"],
  stop:["停止容器","直连助手将暂时无法使用记忆。容器和数据卷会保留。"],
  unbind:["解除绑定","只断开 SoloBase，保留容器、配置和数据卷。已接入的助手仍可直接访问服务。"],
};
async function manage(action:CommandArgs<"memory.manage">["action"]){
  const instance=memory.instance;
  if(action==="stop" || action==="restart" || action==="unbind"){
    const [title,description]=confirm[action];
    const target=host.value;
    const detail=target ? `容器 ${target.name} · 数据卷 ${target.volume}。${description}`:description;
    if(!await confirmDanger(detail,title+"？","确认"+title)) return;
  }
  await execute(()=>api.memory.manage.mutate({instance,action}),action==="unbind"?"已解除绑定":"已更新容器状态");
}
async function check(){
  if(busy.value) return;
  pending.value="check";
  problem.value="";
  release.value=undefined;
  try { release.value=await api.memory.check.query(); }
  catch(e){problem.value=messageOf(e);}
  finally {pending.value=undefined;}
}
async function upgrade(){
  const version=release.value?.version;
  const instance=memory.instance;
  if(!version || !await confirmDanger("请先暂停所有助手写入并确认更新说明允许直接升级。升级会短暂停机，自动核验独立本机备份，不会上传。","升级到 "+version+"？","确认升级")) return;
  await execute(()=>api.memory.upgrade.mutate({instance,version,confirmed:true}),"已升级并核对记忆库");
}
function detect(){
  screen.value="main";
  problem.value="";
  void memory.refresh(true);
}
if(!memory.deployment) detect();
</script>

<template>
  <div
    class="management"
    @keydown.enter.stop.prevent
  >
    <div
      v-if="memory.progress.busy && screen!=='deploy' && !showModel"
      role="status"
      class="message"
    >
      {{ memory.progress.stage }}，关闭设置后仍会继续。
    </div>
    <div
      v-if="warning && screen!=='deploy'"
      class="warning"
      role="alert"
    >
      {{ warning }}
    </div>
    <div
      v-if="configurable"
      class="model-tabs"
    >
      <ElRadioGroup
        :model-value="section"
        :disabled="busy"
        aria-label="个人记忆设置"
        @update:model-value="changeSection"
      >
        <ElRadioButton
          value="model"
          data-testid="model-tab"
        >
          记忆模型
        </ElRadioButton>
        <ElRadioButton
          value="server"
          data-testid="server-tab"
        >
          本机服务
        </ElRadioButton>
      </ElRadioGroup>
      <small
        v-if="showModel"
        class="connected"
      >Hindsight 已连接</small>
    </div>
    <MemoryModels
      v-if="showModel"
      :key="memory.instance"
    />
    <template v-else-if="screen==='deploy'">
      <ElButton
        link
        :icon="ChevronLeft"
        :disabled="busy"
        @click="memory.deployment=undefined;screen='main';problem=''"
      >
        返回接入方式
      </ElButton>
      <h3>部署 Hindsight · v{{ HINDSIGHT_VERSION }}</h3>
      <div class="row">
        <ElButton
          :icon="Box"
          :disabled="busy"
          :type="manual?'default':'primary'"
          @click="manual=false"
        >
          引导部署
        </ElButton>
        <ElButton
          :icon="SquareTerminal"
          :disabled="busy"
          :type="manual?'primary':'default'"
          @click="manual=true;memory.deployment=undefined;screen='deploy'"
        >
          自行部署
        </ElButton>
      </div>
      <div class="group">
        <label>容器名 <ElInput
          v-model="plan.name"
          :disabled="busy"
          aria-label="容器名"
        /></label>
        <label>API 端口 <ElInputNumber
          v-model="plan.api"
          :disabled="busy"
          aria-label="API 端口"
          :controls="false"
          :min="1024"
          :max="65535"
        /></label>
        <label>管理台端口 <ElInputNumber
          v-model="plan.console"
          :disabled="busy"
          aria-label="管理台端口"
          :controls="false"
          :min="1024"
          :max="65535"
        /></label>
        <ElButton
          link
          type="primary"
          :disabled="busy && pending!=='ports'"
          :loading="pending==='ports'"
          @click="freePorts"
        >
          {{ pending==='ports' ? '检测中…' : '使用空闲端口' }}
        </ElButton>
        <label>新数据卷 <code>{{ plan.name }}-data</code></label>
        <label>Ollama 模型 <ElInput
          v-model="plan.model"
          :disabled="busy"
          aria-label="Ollama 模型"
        /></label>
      </div>
      <p>仅监听 127.0.0.1。请先启动本机 Ollama，确认已下载模型且容器可通过 host.docker.internal 访问。引导部署完成后可在「记忆模型」切换到兼容 OpenAI 的服务。</p>
      <ElCheckbox
        v-model="plan.automatic"
        :disabled="busy"
      >
        随 Docker 引擎启动，手动停止后保持停止
      </ElCheckbox>
      <p
        v-if="issue"
        role="alert"
      >
        {{ issue }}
      </p>
      <template v-if="manual && command">
        <div class="row">
          <b>在终端运行</b>
          <ElButton
            :icon="Copy"
            link
            type="primary"
            @click="copy(command)"
          >
            {{ copied?'已复制':'复制命令' }}
          </ElButton>
        </div>
        <pre>{{ command }}</pre>
      </template>
      <div
        class="deployment-footer"
        :class="{guided:!manual}"
      >
        <div
          v-if="memory.progress.busy"
          class="message"
          role="status"
        >
          {{ memory.progress.stage }}，关闭设置后仍会继续。
        </div>
        <div
          v-else-if="warning"
          class="warning"
          role="alert"
        >
          {{ warning }}
        </div>
        <div class="row">
          <ElButton
            link
            @click="memory.external('https://hindsight.ai/oss/developer/installation')"
          >
            官方部署文档 <ExternalLink :size="14" />
          </ElButton>
          <ElButton
            v-if="manual"
            :disabled="busy"
            type="primary"
            @click="detect"
          >
            检测已部署容器
          </ElButton>
          <ElButton
            v-else
            :disabled="!deploying && (busy || !!issue)"
            type="primary"
            class="deploy-button"
            :loading="deploying"
            @click="deploy"
          >
            {{ deploying ? '部署中…' : '部署并启动' }}
          </ElButton>
        </div>
      </div>
    </template>
    <template v-else-if="screen==='logs'">
      <ElButton
        link
        :icon="ChevronLeft"
        @click="screen='main'"
      >
        返回容器管理
      </ElButton>
      <h3>运行日志</h3>
      <p>只显示本次会话内的容器操作和服务状态，不读取容器输出或环境变量。</p>
      <pre>{{ messages[current?.state??''] }}{{ '\n' }}{{ current?.history.join('\n') }}</pre>
    </template>
    <template v-else>
      <div
        class="row"
        :class="{'service-card':host}"
      >
        <div>
          <h3>{{ messages[current?.state??''] || '检测本机环境…' }}</h3>
          <small v-if="host">{{ host.name }} · Docker Desktop</small>
        </div>
        <ElDropdown
          v-if="host && host.running"
          trigger="click"
          :disabled="busy"
          @command="manage"
        >
          <ElButton :disabled="busy">
            管理服务 <ChevronDown :size="14" />
          </ElButton>
          <template #dropdown>
            <ElDropdownMenu>
              <ElDropdownItem
                command="restart"
                :icon="RotateCw"
              >
                <div class="service-action">
                  重启容器<small>短暂中断，随后重新连接</small>
                </div>
              </ElDropdownItem>
              <ElDropdownItem
                command="stop"
                :icon="Power"
                divided
              >
                <div class="service-action stop">
                  停止容器<small>暂停个人记忆服务，保留数据卷</small>
                </div>
              </ElDropdownItem>
            </ElDropdownMenu>
          </template>
        </ElDropdown>
        <ElButton
          v-else-if="host"
          type="primary"
          :disabled="busy"
          @click="manage('start')"
        >
          启动容器
        </ElButton>
        <ElButton
          v-if="host"
          text
          :icon="SquareTerminal"
          @click="screen='logs'"
        >
          运行日志
        </ElButton>
        <ElButton
          text
          :icon="RefreshCw"
          class="detect-button"
          :loading="memory.loading"
          :disabled="busy && !memory.loading"
          @click="detect"
        >
          {{ memory.loading ? '检测中…' : '重新检测' }}
        </ElButton>
      </div>
      <template v-if="current?.state==='missing'">
        <p>安装 Docker Desktop 后完成首次启动。Windows 请启用 Linux 容器与虚拟化支持，然后回到这里重新检测。</p>
        <ElButton
          type="primary"
          @click="memory.external('https://docs.docker.com/desktop/setup/install/')"
        >
          安装 Docker Desktop
        </ElButton>
      </template>
      <template v-else-if="current?.state==='unavailable'">
        <p>请启动 Docker Desktop，再核对绑定的原容器是否存在。不会自动新建空库。</p>
        <ElButton
          type="primary"
          :disabled="busy"
          @click="execute(()=>api.memory.desktop.mutate(),'Docker 引擎已启动')"
        >
          启动 Docker Desktop
        </ElButton>
      </template>
      <template v-else-if="current?.state==='unbound'">
        <p>接入已部署的官方容器，或新建本机服务。只检测 API 与管理台绑定到 127.0.0.1、使用独立命名卷的实例。</p>
        <div
          v-for="item in current.choices"
          :key="item.instance"
          class="group row"
        >
          <div><b>{{ item.name }}</b><p>{{ item.volume }} · {{ item.api }} / {{ item.console }}</p></div>
          <ElButton
            type="primary"
            :disabled="busy"
            @click="execute(()=>api.memory.bind.mutate({instance:item.instance}),'已接入 Hindsight')"
          >
            {{ item.running?'检测并接入':'启动并接入' }}
          </ElButton>
        </div>
        <div class="row">
          <ElButton
            :disabled="busy"
            type="primary"
            :icon="Box"
            @click="manual=false;screen='deploy'"
          >
            引导部署
          </ElButton>
          <ElButton
            :disabled="busy"
            :icon="SquareTerminal"
            @click="manual=true;screen='deploy'"
          >
            自行部署
          </ElButton>
        </div>
      </template>
      <template v-if="host">
        <h3>运行配置</h3>
        <div class="group">
          <label>容器 <b>{{ host.name }}</b></label>
          <label>镜像 <code>{{ host.image.split('@')[0] }}</code></label>
          <label>API <code>http://127.0.0.1:{{ host.api }}</code></label>
          <label>管理台 <ElButton
            link
            type="primary"
            :disabled="!host.running"
            @click="memory.external('http://127.0.0.1:'+host.console)"
          >127.0.0.1:{{ host.console }} <ExternalLink :size="14" /></ElButton></label>
          <label>数据卷 <code>{{ host.volume }}</code></label>
          <label v-if="current?.models">提取模型 <code>{{ current.models.profiles[0].model }}</code></label>
          <label>随 Docker 启动 <ElSwitch
            :model-value="host.automatic"
            :disabled="busy"
            @change="manage($event?'auto':'manual')"
          /></label>
        </div>
        <div class="row">
          <h3>版本更新</h3>
          <ElButton
            class="detect-button"
            :disabled="pending!=='check' && (busy || !memory.ready)"
            :loading="pending==='check'"
            @click="check"
          >
            {{ pending==='check' ? '检查中…' : '检查更新' }}
          </ElButton>
        </div>
        <template v-if="release">
          <p>{{ release.newer?'可升级至 '+release.version:'当前版本已是最新稳定版或更新版本' }} · 当前 {{ release.current }}</p>
          <ElButton
            link
            type="primary"
            @click="memory.external(release.url)"
          >
            更新说明
          </ElButton>
          <ElButton
            v-if="release.newer && current?.managed"
            type="primary"
            :disabled="busy"
            @click="upgrade"
          >
            升级 Hindsight
          </ElButton>
          <p v-if="release.newer && !current?.managed">
            此容器由你自行部署，请按原部署方式升级以保留配置。
          </p>
        </template>
      </template>
      <ElButton
        v-if="current?.instance"
        type="danger"
        link
        :disabled="busy"
        @click="manage('unbind')"
      >
        解除绑定
      </ElButton>
    </template>
  </div>
</template>

<style scoped>
.service-card {border:1px solid var(--separator);border-radius:var(--radius-group);padding:16px;box-sizing:border-box;}
.service-card>div:first-child {flex:1 1 160px;}
.service-card small,.service-action small {display:block;color:var(--text-secondary);font-size:var(--font-size-small);}
.service-action {padding-block:6px;line-height:1.65;}
.service-action.stop {color:var(--danger-text);}
.model-tabs :deep(.el-radio-group){flex-wrap:nowrap;}
.model-tabs :deep(.el-radio-button__inner){padding:7px 18px;font-size:var(--font-size-ui);}
.model-tabs{display:flex;align-items:center;justify-content:space-between;width:100%;}
.connected{display:flex;align-items:center;gap:6px;font-size:var(--font-size-small);color:var(--text-secondary);}
.connected::before{content:"";border-radius:50%;background:var(--success);width:7px;height:7px;}
.management {display:flex;min-height:100%;flex-direction:column;gap:14px;align-items:flex-start;padding-top:6px;line-height:1.6;}
.row,.group>label:not(.el-checkbox) {display:flex;gap:10px;align-items:center;justify-content:space-between;width:100%;flex-wrap:wrap;}
.row .el-button {margin:0;}
.deployment-footer {position:sticky;bottom:0;width:100%;display:flex;flex-direction:column;justify-content:flex-end;gap:10px;background:var(--popover-bg);padding-block:5px;}
.deployment-footer.guided {min-height:84px;box-sizing:border-box;}
.deployment-footer :is(.message,.warning) {padding:8px 10px;box-sizing:border-box;}
.deployment-footer .message {color:var(--accent-text);background:var(--accent-soft);}
.detect-button {min-width:104px;}
.deploy-button {min-width:112px;}
.group,.message,.warning,pre {padding:14px 16px;background:var(--el-fill-color-lighter);width:100%;border-radius:var(--radius-group);}
.group label+label {margin-top:12px;}
h3,p,pre {margin:0;}
pre,code {overflow-wrap:anywhere;white-space:pre-wrap;user-select:text;font-size:var(--font-size-ui);}
p,label {color:var(--el-text-color-regular);}
label code {max-width:75%;}
[role=alert] {color:var(--el-color-danger);}
.el-input {width:min(70%,280px);}
</style>
