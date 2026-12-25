<script setup lang="ts">
import {
  aiEffortName, AI_TOOL_INFO,
  type ProjectPlan, type ProjectReceipt, type ProjectTurn,
} from "@sololog/core/contract";
import { ElButton, ElCollapse, ElCollapseItem, ElInput, ElOption, ElSelect, ElSwitch } from "element-plus";
import { ArrowUp, ChevronDown, ChevronUp, History, MessagesSquare, Sparkles } from "lucide-vue-next";
import { storeToRefs } from "pinia";
import { computed, nextTick, onMounted, ref, watch } from "vue";
import { api, messageOf } from "../../api/index.ts";
import { useNavigation } from "../../shell/navigation.ts";
import { useAssistantStore } from "../../stores/assistant.ts";
import { projectLookup, projectSummary, useProjectsStore, type ProjectFilter, type ProjectSummary } from "../../stores/projects.ts";
import { installIntent, type Filter } from "../../stores/install.ts";
import { useResourcesStore } from "../../stores/resources.ts";
import { resourceLabels } from "../../stores/resourceUtils.ts";
import { useVaultStore } from "../../stores/vault.ts";
import { useWorkspaceStore } from "../../stores/workspace.ts";
import ProjectEvidence from "./ProjectEvidence.vue";

const props = defineProps<{ id:string; reading:boolean; current?:ProjectSummary }>();
const emit = defineEmits<{ install:[intent:Filter]; locate:[target:ProjectFilter] }>();
const projects = useProjectsStore();

const chat = projects.conversation(props.id);
const workspace = useWorkspaceStore();
const library = useResourcesStore();
const nav = useNavigation();
const vault = useVaultStore();
const ai = computed(()=>vault.view!.settings.ai);
const { levels } = storeToRefs(useAssistantStore());
const effortHint = computed(() => {
  if (!levels.value.length) return "强度不可选";
  const { effort } = ai.value;
  if (!effort) return "默认强度";
  return levels.value.includes(effort) ? "默认 · " + aiEffortName(effort) : "请重新选择默认强度";
});
const recipient = (options: ProjectPlan | ProjectTurn) => AI_TOOL_INFO[options.tool].name + " · " + (options.model || "客户端默认模型");
const stageText = {reading:"正在本机定位相关代码…",thinking:"正在依据片段提炼…",collecting:"正在核对收集结果…"};
const busy = computed(()=>!!chat.stage);
const expanded=ref(false);
const historyOpen=ref(!!chat.turns.length || !!chat.pending);
watch(()=>props.reading,()=>expanded.value=false);
const input = ref<InstanceType<typeof ElInput>>();
const history = ref<HTMLElement>();

watch(levels, available => {
  if (chat.effort && !available.includes(chat.effort)) chat.effort = undefined;
}, { immediate: true });

watch(()=>JSON.stringify(ai.value), fingerprint=>{
  if (chat.model === fingerprint) return;
  chat.model = fingerprint;
  chat.effort = undefined;
  if (chat.pending && !busy.value) void stop();
},{immediate:true});

function focusTurn() {
  historyOpen.value=true;
  void nextTick(()=>history.value?.lastElementChild?.scrollIntoView({block:"start",container:"nearest"}));
}

async function stop() {
  const plan = chat.pending;
  if (!plan) return;
  chat.pending = undefined;
  chat.question = plan.question;
  try {
    await api.projects.cancel.mutate({ticket:plan.ticket});
    input.value?.focus();
  } catch (error) {
    chat.problem = messageOf(error);
  }
}

async function send(plan: ProjectPlan, approved: boolean) {
  chat.stage = "thinking";
  try {
    const turn = await api.projects.send.mutate({ticket:plan.ticket,approved});
    chat.turns.push(turn);
    chat.pending = undefined;
    focusTurn();
  } catch (error) {
    chat.question = plan.question;
    chat.pending = undefined;
    chat.problem = messageOf(error);
  } finally {
    chat.stage = undefined;
  }
}

async function prepare() {
  const question = chat.question.trim();
  if (!question || busy.value || chat.pending) return;
  const intent = installIntent(question);
  if (intent) {
    chat.problem = "";
    chat.question = "";
    emit("install",intent);
    return;
  }
  const target=projectLookup(question,chat.inventory);
  let message=projectSummary(question,props.current);
  if (target) {
    const count=chat.inventory.filter(row=>!row.subproject && row.type===target.type).length;
    message=target.query ? "已定位到 "+target.query+"，点击名称可查看项目原件。" : "当前项目找到 "+count+" 项"+resourceLabels[target.type]+"。";
    emit("locate",target);
  }
  if (message) {
    chat.turns.push({id:crypto.randomUUID(),local:true,question,message,previews:[],tool:ai.value.tool});
    chat.question="";
    chat.problem="";
    focusTurn();
    return;
  }
  historyOpen.value=true;
  chat.stage = "reading";
  chat.problem = "";
  try {
    const plan = await api.projects.prepare.mutate({projectId:props.id,question,effort:chat.effort});
    chat.question = "";
    if (plan.clarification) {
      chat.turns.push({...plan,id:plan.ticket,message:plan.clarification,previews:[]});
    } else {
      chat.pending = plan;
      if (!plan.consent.length) await send(plan,false);
    }
    focusTurn();
  } catch (error) {
    chat.problem = messageOf(error);
  } finally {
    chat.stage = undefined;
  }
}

function onEnter(event: KeyboardEvent | Event) {
  if (!(event instanceof KeyboardEvent)) return;
  if (event.isComposing || event.keyCode === 229 || event.shiftKey) return;
  event.preventDefault();
  void prepare();
}

function update(receipts: ProjectReceipt[]) {
  for (const row of receipts) chat.receipts[row.requestId] = row;
}

async function status(turnId: string) {
  update(await api.projects.status.query({projectId:props.id,turnId}));
}

onMounted(async ()=>{
  try {
    for (const turn of chat.turns) {
      if (turn.previews.some(item=>chat.receipts[item.requestId]?.result)) await status(turn.id);
    }
  } catch (error) {
    chat.problem = messageOf(error);
  }
});

function canCollect(key: string) {
  const state = chat.receipts[key]?.result?.status;
  return !state || state === "unknown";
}

async function collect(turnId: string, requestId?: string) {
  if (busy.value) return;
  chat.stage = "collecting";
  chat.problem = "";
  try {
    if (!await workspace.enable()) {
      chat.problem = workspace.list.problem;
      return;
    }
    update(await api.projects.collect.mutate({projectId:props.id,turnId,requestId,origin:!!chat.origin[turnId]}));
    await workspace.refresh();
  } catch (error) {
    chat.problem = messageOf(error);
  } finally {
    chat.stage = undefined;
  }
}

async function locate(turnId: string, key: string) {
  try {
    await status(turnId);
    const result = chat.receipts[key]?.result;
    if (result?.status==="pending") {
      await workspace.refresh();
      await nav.openDraft(result.draftId);
    } else if (result?.target) {
      await library.refresh(workspace.list.binding);
      const item = library.lookup(result.target);
      if (item) await nav.openResource(item);
      else chat.problem = "正式条目已失效";
    }
  } catch (error) {
    chat.problem = messageOf(error);
  }
}
</script>

<template>
  <ElButton
    v-if="reading && !expanded"
    class="chatbar"
    text
    @click="expanded=true; nextTick(()=>input?.focus())"
  >
    <MessagesSquare :size="16" />
    <b>项目对话</b>
    <span>{{ chat.question || "询问这个项目或继续提炼…" }}</span>
    <ChevronUp :size="16" />
  </ElButton>
  <section
    v-else
    class="project-chat"
  >
    <div class="actions chathead">
      <MessagesSquare :size="16" />
      <b>项目对话</b>
      <ElButton
        text
        size="small"
        :icon="historyOpen ? ChevronDown : History"
        @click="historyOpen=!historyOpen"
      >
        {{ historyOpen ? '收起对话' : '最近对话' }}
      </ElButton>
      <ElButton
        v-if="reading"
        text
        size="small"
        @click="expanded=false"
      >
        收起面板
      </ElButton>
    </div>
    <div
      v-show="historyOpen"
      ref="history"
      class="history"
    >
      <small v-if="!chat.turns.length && !chat.pending">可以查找已有资源，或从代码中提炼新内容。</small>
      <article
        v-for="turn in chat.turns"
        :key="turn.id"
      >
        <p class="question">
          {{ turn.question }}
        </p>
        <small v-if="!turn.local">{{ recipient(turn) }}<template v-if="turn.effort"> · 思考强度 {{ aiEffortName(turn.effort) }}</template></small>
        <p class="reply">
          {{ turn.message }}
        </p>
        <template v-if="turn.previews.length">
          <div
            v-if="turn.previews.some(item=>canCollect(item.requestId))"
            class="actions collect"
          >
            <ElButton
              type="primary"
              :disabled="busy"
              @click="collect(turn.id)"
            >
              全部存入
            </ElButton>
            <ElSwitch
              v-model="chat.origin[turn.id]"
              :disabled="busy"
              aria-label="保留相对出处和取证版本"
            />
            保留相对出处和取证版本
            <small>默认私有</small>
          </div>
          <div
            v-for="item in turn.previews"
            :key="item.requestId"
            class="preview"
          >
            <ElCollapse>
              <ElCollapseItem>
                <template #title>
                  <b>{{ resourceLabels[item.draft.type] }} · {{ item.draft.title }}</b>
                </template>
                <slot
                  name="preview"
                  :item="item.draft"
                />
                <p v-if="item.file">
                  将核对并复制工具原件 {{ item.file.path }}，不执行。
                </p>
                <h3>取证依据</h3>
                <p>推断 · {{ item.judgment }}</p>
                <small>实查文件，未运行项目或实测结果。</small>
                <ProjectEvidence :items="item.sources" />
              </ElCollapseItem>
            </ElCollapse>
            <div class="actions result">
              <ElButton
                v-if="canCollect(item.requestId)"
                link
                type="primary"
                :disabled="busy"
                @click="collect(turn.id,item.requestId)"
              >
                {{ chat.receipts[item.requestId]?.error ? '重试存入' : '单独存入' }}
              </ElButton>
              <span v-else-if="chat.receipts[item.requestId]?.result?.status==='expired'">成果已失效</span>
              <ElButton
                v-else
                link
                type="primary"
                @click="locate(turn.id,item.requestId)"
              >
                {{ chat.receipts[item.requestId]?.result?.status==='archived' ? '查看正式条目' : '查看待办' }}
              </ElButton>
              <span class="problem">{{ chat.receipts[item.requestId]?.error || chat.receipts[item.requestId]?.warning }}</span>
            </div>
          </div>
        </template>
      </article>
      <article v-if="chat.pending">
        <p class="question">
          {{ chat.pending.question }}
        </p>
        <template v-if="chat.pending.consent.length && !busy">
          <h3>核对交给 {{ recipient(chat.pending) }} 的材料</h3>
          <p>本次新增范围为 {{ chat.pending.consent.join('、') }}。问题、本轮沿用的主题和下列必要片段可能发往模型服务。本机按项目和接收方记住这次许可。</p>
          <ProjectEvidence :items="chat.pending.evidence" />
          <ElButton
            type="primary"
            @click="send(chat.pending,true)"
          >
            允许并发送
          </ElButton>
          <ElButton @click="stop">
            不发送
          </ElButton>
        </template>
      </article>
    </div>
    <div class="composer">
      <p
        v-if="chat.stage"
        role="status"
      >
        {{ stageText[chat.stage] }}
      </p>
      <p
        v-if="chat.problem"
        class="problem"
        role="alert"
      >
        {{ chat.problem }}
      </p>
      <ElInput
        ref="input"
        v-model="chat.question"
        aria-label="项目提炼"
        type="textarea"
        maxlength="4000"
        resize="none"
        :autosize="{ minRows: 2, maxRows: 4 }"
        :disabled="busy || !!chat.pending"
        :placeholder="current ? '询问 '+current.title+'，或从项目中提炼新内容…':'问这个项目，或从代码中提炼新的 Skill、Agent 和工作流…'"
        @keydown.enter="onEnter"
      />
      <div class="actions">
        <Sparkles :size="14" />
        <span>{{ AI_TOOL_INFO[ai.tool].name }} · {{ ai.model || '客户端默认模型' }}</span>
        <span>思考强度</span>
        <ElSelect
          v-model="chat.effort"
          aria-label="思考强度"
          :placeholder="effortHint"
          :disabled="busy || !!chat.pending || !levels.length"
          clearable
        >
          <ElOption
            v-for="level in levels"
            :key="level"
            :label="aiEffortName(level)"
            :value="level"
          />
        </ElSelect>
        <small class="hint">Enter 发送</small>
        <ElButton
          v-if="chat.stage==='thinking'"
          @click="stop"
        >
          停止
        </ElButton>
        <ElButton
          v-else
          type="primary"
          :disabled="busy || !!chat.pending || !chat.question.trim()"
          :icon="ArrowUp"
          aria-label="发送"
          circle
          @click="prepare"
        />
      </div>
    </div>
  </section>
</template>

<style scoped>
.project-chat { display:flex; flex-direction:column; flex:none; max-height:52%; padding:10px 0 20px; }
.chatbar { flex:none; width:100%; height:52px; padding:0; border-radius:0; border-top:1px solid var(--separator); }
.chatbar :deep(> span) { display:flex; width:100%; gap:9px; align-items:center; }
.chatbar span span { overflow:hidden; text-overflow:ellipsis; color:var(--text-secondary); }
.chatbar :deep(svg:last-child) { margin-left:auto; }
.chathead { margin-bottom:6px; }
.chathead b { margin-right:auto; color:var(--text); }
.actions {
  display: flex;
  align-items: center;
  gap: 10px;
  flex-wrap: wrap;
  font-size: var(--font-size-ui);
  color: var(--text-secondary);
}
.history { min-height:0; max-height:35vh; overflow-y:auto; overscroll-behavior:contain; }
article { padding-block: 16px; }
.question {
  background: var(--accent-soft);
  padding: 10px 14px;
  border-radius: var(--radius-dialog);
  width: fit-content;
  max-width: 85%;
  margin: 0 0 20px auto;
  white-space: pre-wrap;
}
.reply { white-space:pre-line; }
small { font-size: var(--font-size-small); color: var(--text-secondary); }
.problem { color: var(--warning-text); }
.collect { margin: 14px 0; }
.preview {
  border: 1px solid var(--separator);
  border-radius: var(--radius-group);
  padding: 0 14px;
  margin-top: 10px;
}
.el-collapse { border: none; }
.result { padding-block: 8px; }
.composer { padding:10px 14px; border-radius:var(--radius-dialog); border:1px solid var(--control-border); }
.composer:focus-within { border-color:var(--accent); }
.composer :deep(.el-textarea__inner) { padding:0; box-shadow:none; font-size:var(--font-size-lead); }
.composer .hint { margin-left:auto; color:var(--text-secondary); }
.composer .actions { font-size:var(--font-size-small); }
.composer .actions { margin-top: 10px; }
.el-select { width: 110px; }
@media (max-height:780px) {
  .project-chat { padding-block:5px 10px; }
  .composer { padding-block:6px; }
  .composer .actions { margin-top:4px; }
}
@container (max-width:620px) { .composer .hint { font-size:0; } }
</style>
