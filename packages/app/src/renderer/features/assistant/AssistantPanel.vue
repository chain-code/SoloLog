<script setup lang="ts">
import { aiEffortName, type AiSource, type AiTurn, type AiChange, type AiReview } from "@sololog/core/contract";
import { until, useClipboard } from "@vueuse/core";
import { ElAlert, ElButton, ElDialog, ElDropdown, ElDropdownItem, ElDropdownMenu, ElInput, ElOption, ElScrollbar, ElSelect } from "element-plus";
import { ArrowUp, Check, ChevronDown, Copy, LoaderCircle, Square, SquarePen, Trash2 } from "lucide-vue-next";
import { computed, nextTick, onMounted, ref, watch } from "vue";
import { confirmDanger } from "../../components/confirm.ts";
import { api, messageOf } from "../../api/index.ts";
import { useAssistantMaterials } from "../../stores/assistantMaterials.ts";
import { useAssistantStore } from "../../stores/assistant.ts";
import { findNode, hasDocument } from "../../stores/treeUtils.ts";
import { useDocStore } from "../../stores/doc.ts";
import { useResourcesStore } from "../../stores/resources.ts";
import { useNavigation } from "../../shell/navigation.ts";
import { useArticleActions } from "../../shell/useLibraryActions.ts";
import { runCommand } from "../../shell/commands.ts";
import { useUiStore } from "../../stores/ui.ts";
import { useVaultStore } from "../../stores/vault.ts";
import { useOpenAtSection } from "../../shell/openAtSection.ts";
import { markdownHtml } from "./answerHtml.ts";
import { onAnswerLinkClick } from "./answerLinks.ts";
import AnswerView from "./AnswerView.vue";
import SaveAsDocDialog from "./SaveAsDocDialog.vue";
import MaterialPicker from "./MaterialPicker.vue";

/**
 * 右边栏的「AI 助手」（A-2～A-4、A-6、A-10～A-12）：上面是对话（新建、历史、删除），中间是问答（划词的「问 AI」「AI 搜索」
 * 也在这里新开一轮），下面是输入框，用的是哪个工具、发送都在框里。Enter 发送，Shift+Enter 换行（输入法组字时的 Enter 不算）；
 * 生成中可以停止，已经生成的部分保留。鼠标移到问题上，气泡左边出现复制按钮。
 */
const assistant = useAssistantStore();
const sources = useAssistantMaterials();
const inspecting = ref<AiChange>();
const vault = useVaultStore();
const model = computed(() => vault.view?.settings.ai.model);
const ui = useUiStore();
const openAtSection = useOpenAtSection();
const nav = useNavigation();
const docs = useDocStore();
const { trashDoc } = useArticleActions();
const catalog = useResourcesStore();
const checking = ref(false);
const reviewLabel:Record<AiReview["action"],string> = {
  delete:"核对删除影响",visibility:"核对公开范围",replaceFile:"核对工具文件",batch:"逐项核对",
};

/** 只转到已选对象的原有操作界面。模型不能传入新文件、开关值或删除确认。 */
async function openReview(review:AiReview):Promise<void> {
  const { type,id,action,path,version } = review;
  const binding = catalog.binding;
  const matches = () => type === "article" ? docs.doc?.path === path : catalog.detail?.id === id && catalog.detail.type === type;
  async function verify():Promise<void> {
    const current = type === "article" ? await api.doc.read.query({ path }) : await api.library.detail.query({ binding,ref:{ type,id } });
    if (binding !== catalog.binding || current.version !== version || !matches() || sources.current?.version !== version
        || docs.dirty || catalog.editing) throw new Error("目标已变化，请重新核对");
  }
  if (checking.value || assistant.busy) return;
  checking.value = true;
  try {
    if (docs.dirty || catalog.editing) throw new Error("请先保存或取消当前编辑");
    if (action === "replaceFile" && type !== "tool") throw new Error("请指定要替换文件的工具");
    if (!matches()) {
      await nav.openResource(review);
      await until(matches).toBe(true,{ timeout:3500,throwOnTimeout:true });
    }
    await verify();
    if (type !== "article") {
      if (action !== "delete") catalog.editing = true;
      else if (!runCommand("resource.remove")) ui.error("请先打开目标资料");
    } else if (action === "delete") {
      const node = findNode(vault.tree,path);
      if (node?.type !== "article") throw new Error("首页或目录页不能作为文章删除");
      await trashDoc(node,verify);
    } else if (action === "visibility") {
      ui.closeOverlay();
      ui.inspectorVisible = true;
      ui.inspectorTab = "properties";
    }
  } catch (error) {
    ui.error(messageOf(error,"无法打开目标，请核对后重试"));
  } finally {
    checking.value = false;
  }
}

const draft = ref("");
const scroller = ref<InstanceType<typeof ElScrollbar> | null>(null);
const saveTarget = ref<{ conversationId: string; turnId?: string; title: string } | null>(null);

const title = computed(() => assistant.conversation?.title ?? "新对话");
/** 正在做什么（A-2）：思考中、查知识库、读文章、搜索网页、打开网页；工具没给关键词、路径、搜索词、网址时只写在干什么 */
const activityText = computed(() => {
  const activity = assistant.pending?.activity;
  switch (activity?.kind) {
    case "notes":
      return activity.query ? `正在查知识库：${activity.query}` : "正在查知识库…";
    case "read":
      return activity.path ? `正在读：${activity.path}` : activity.path === "" ? "正在读：首页" : "正在读文章…";
    case "search":
      return activity.query ? `正在搜索：${activity.query}` : "正在搜索…";
    case "open":
      return activity.url ? `正在打开：${activity.url}` : "正在打开网页…";
    default:
      return "思考中…";
  }
});

onMounted(() => {
  void assistant.refreshStatus();
  void assistant.loadConversations();
});

// 有新内容时滚到底
watch(
  () => [assistant.turns.length, assistant.pending?.text.length, assistant.pending?.error],
  async () => {
    await nextTick();
    const wrap = scroller.value?.wrapRef;
    if (wrap) {
      scroller.value?.setScrollTop(wrap.scrollHeight);
    }
  },
);

async function send(): Promise<void> {
  const question = draft.value.trim();
  if (!question || assistant.busy) {
    return;
  }
  if (await assistant.ask(question) && draft.value.trim() === question) draft.value = "";
}

async function skill(turn:AiTurn):Promise<void> {
  const conversationId = assistant.conversation?.id;
  if (!conversationId) return;
  try {
    const input = await api.ai.skill.query({ conversationId,turnId:turn.id });
    if (assistant.conversation?.id === conversationId) assistant.extraction = input;
  } catch (error) {
    ui.error(messageOf(error));
  }
}

async function retry():Promise<void> {
  const previous = assistant.pending?.question;
  await assistant.retry();
  if (previous === draft.value.trim() && !assistant.pending?.error) draft.value = "";
}


function onKeydown(event: Event | KeyboardEvent): void {
  if (event instanceof KeyboardEvent && event.key === "Enter" && !event.shiftKey && !event.isComposing) {
    event.preventDefault();
    void send();
  }
}

/** 以前的回答里的出处（A-3）：在中间打开那篇、滚到那个小节 */
function openSource(source: AiSource): void {
  void openAtSection(source.path, { heading: source.heading, headingNo: source.headingNo });
}

/**
 * 回答里指向文章的链接（A-3）：在中间打开那篇，带小节的按小节标题滚过去（同名的取第一个）；没有这篇时提示，
 * 不离开现在这篇（目录树还没读到时不拦，打开时自然会报原因，同 R-5）
 */
function openDoc(path: string, heading: string): void {
  if (vault.tree.length > 0 && !hasDocument(vault.tree, path)) {
    ui.error(`找不到这篇文章：${path}`);
    return;
  }
  void openAtSection(path, heading ? { heading, headingNo: 1 } : undefined);
}

/** 复制问题（A-12）：刚复制的是哪一轮（那一轮的按钮显示对勾，正在回答的一轮是 pending） */
const { copy, copied } = useClipboard({ legacy: true });
const copiedQuestion = ref<string | null>(null);

/** 复制的问题：问题原文；划词「问 AI」的，引用的那段写成引用块放在前面；AI 搜索没有问题，复制选中的那段 */
function questionText(turn: Pick<AiTurn, "question" | "quote">): string {
  const quote = turn.quote?.text ?? "";
  if (!turn.question) {
    return quote;
  }
  return quote ? `${quote.split("\n").map((line) => `> ${line}`).join("\n")}\n\n${turn.question}` : turn.question;
}

function copyQuestion(key: string, turn: Pick<AiTurn, "question" | "quote">): void {
  copiedQuestion.value = key;
  void copy(questionText(turn));
}

function questionCopied(key: string): boolean {
  return copied.value && copiedQuestion.value === key;
}

/** 存为文章的默认标题：问题；AI 搜索没有问题，取选中的文字（A-6） */
function titleOf(turn: AiTurn | undefined): string | undefined {
  return turn ? turn.question || turn.quote?.text : undefined;
}

function saveTurn(turn: AiTurn): void {
  const id = assistant.conversation?.id;
  if (id) {
    saveTarget.value = { conversationId: id, turnId: turn.id, title: titleOf(turn) ?? "" };
  }
}

function saveConversation(): void {
  const current = assistant.conversation;
  if (current) {
    // A-6：标题默认取第一个问题（对话的标题是截短了的）
    saveTarget.value = { conversationId: current.id, title: titleOf(current.turns[0]) ?? current.title };
  }
}

async function onHistory(command: string): Promise<void> {
  try {
    if (command === "new") {
      assistant.newConversation();
    } else if (command === "save") {
      saveConversation();
    } else {
      await assistant.open(command);
    }
  } catch (failure) {
    ui.error(messageOf(failure, "打开对话失败"));
  }
}

async function removeCurrent(): Promise<void> {
  const current = assistant.conversation;
  if (!current || !(await confirmDanger(`删除对话「${current.title}」？删除后找不回来。`, "删除对话", "删除"))) {
    return;
  }
  try {
    await assistant.remove(current.id);
  } catch (failure) {
    ui.error(messageOf(failure, "删除对话失败"));
  }
}

const dateFormat = new Intl.DateTimeFormat("zh-CN", { month: "numeric", day: "numeric", hour: "2-digit", minute: "2-digit" });
</script>

<template>
  <div class="assistant">
    <header class="assistant-head">
      <ElDropdown
        class="conversation-menu"
        trigger="click"
        max-height="320px"
        :disabled="assistant.busy"
        @command="onHistory"
      >
        <button
          type="button"
          class="conversation-title"
          :title="title"
        >
          <span>{{ title }}</span>
          <ChevronDown class="chevron" />
        </button>
        <template #dropdown>
          <ElDropdownMenu>
            <ElDropdownItem command="new">
              新对话
            </ElDropdownItem>
            <ElDropdownItem
              command="save"
              :disabled="!assistant.conversation"
            >
              把这个对话存为文章…
            </ElDropdownItem>
            <ElDropdownItem
              v-for="(item, index) in assistant.conversations"
              :key="item.id"
              :command="item.id"
              :divided="index === 0"
            >
              <span class="history-title">{{ item.title }}</span>
              <span class="history-time">{{ dateFormat.format(item.updatedAt) }}</span>
            </ElDropdownItem>
          </ElDropdownMenu>
        </template>
      </ElDropdown>
      <ElButton
        text
        size="small"
        aria-label="新对话"
        title="新对话"
        :disabled="assistant.busy"
        @click="assistant.newConversation()"
      >
        <SquarePen class="icon" />
      </ElButton>
      <ElButton
        text
        size="small"
        aria-label="删除这个对话"
        title="删除这个对话"
        :disabled="!assistant.conversation || assistant.busy"
        @click="removeCurrent"
      >
        <Trash2 class="icon" />
      </ElButton>
    </header>

    <ElScrollbar
      ref="scroller"
      class="messages"
    >
      <p
        v-if="assistant.turns.length === 0 && !assistant.pending"
        class="welcome"
      >
        可以用《资料标题》点名查找，或选择下方的引用。默认不附当前页面，已发送的问答仍留在本次对话。需要改动原件时，单独选择「修改资料」。
      </p>
      <article
        v-for="turn in assistant.turns"
        :key="turn.id"
        class="turn"
      >
        <div class="ask">
          <div
            v-if="turn.references?.length"
            class="record"
          >
            引用 · {{ turn.references.map(item => item.title).join("、") }}
          </div>
          <div
            v-if="turn.target"
            class="record"
          >
            修改目标 · {{ turn.target.title }}
          </div>
          <blockquote
            v-if="turn.quote"
            class="quote-ref"
            :title="turn.quote.title"
          >
            {{ turn.quote.text }}
          </blockquote>
          <div class="question-row">
            <ElButton
              text
              size="small"
              class="copy-question"
              :class="{ copied: questionCopied(turn.id) }"
              :title="questionCopied(turn.id) ? '已复制' : '复制问题'"
              :aria-label="questionCopied(turn.id) ? '已复制' : '复制问题'"
              @click="copyQuestion(turn.id, turn)"
            >
              <Check
                v-if="questionCopied(turn.id)"
                class="icon"
              />
              <Copy
                v-else
                class="icon"
              />
            </ElButton>
            <div class="question">
              <span
                v-if="turn.mode === 'search'"
                class="mode-tag"
              >AI 搜索</span>
              {{ turn.question }}
            </div>
          </div>
        </div>
        <AnswerView
          :turn="turn"
          @open-source="openSource"
          @open-doc="openDoc"
          @save="saveTurn(turn)"
          @skill="skill(turn)"
        />
        <template
          v-for="review in [sources.reviews.get(turn.id)]"
          :key="review?.id"
        >
          <ElButton
            v-if="review"
            :disabled="assistant.busy || checking"
            @click="openReview(review)"
          >
            {{ reviewLabel[review.action] }}
          </ElButton>
        </template>
        <template
          v-for="entry in [sources.outcomes.get(turn.id)]"
          :key="entry?.change.token"
        >
          <div
            v-if="entry"
            class="outcome"
            role="status"
            :class="{ failed:entry.error }"
          >
            {{ entry.status }}
            <ElButton
              link
              type="primary"
              @click="inspecting = entry.change"
            >
              查看修改
            </ElButton>
            <ElButton
              v-if="entry.undo"
              link
              type="primary"
              :disabled="assistant.busy"
              @click="sources.commit(turn.id,entry.change,true)"
            >
              撤销修改
            </ElButton>
          </div>
        </template>
      </article>
      <article
        v-if="assistant.pending"
        class="turn"
      >
        <div class="ask">
          <blockquote
            v-if="assistant.pending.quote"
            class="quote-ref"
            :title="assistant.pending.quote.title"
          >
            {{ assistant.pending.quote.text }}
          </blockquote>
          <div class="question-row">
            <ElButton
              text
              size="small"
              class="copy-question"
              :class="{ copied: questionCopied('pending') }"
              :title="questionCopied('pending') ? '已复制' : '复制问题'"
              :aria-label="questionCopied('pending') ? '已复制' : '复制问题'"
              @click="copyQuestion('pending', assistant.pending)"
            >
              <Check
                v-if="questionCopied('pending')"
                class="icon"
              />
              <Copy
                v-else
                class="icon"
              />
            </ElButton>
            <div class="question">
              <span
                v-if="assistant.pending.mode === 'search'"
                class="mode-tag"
              >AI 搜索</span>
              {{ assistant.pending.question }}
            </div>
          </div>
        </div>
        <div
          v-if="assistant.pending.error"
          class="failed"
        >
          <ElAlert
            type="error"
            :title="assistant.pending.error.message"
            :closable="false"
            show-icon
          />
          <div class="failed-actions">
            <ElButton
              size="small"
              @click="ui.openSettings('ai')"
            >
              打开设置
            </ElButton>
            <ElButton
              size="small"
              type="primary"
              @click="retry"
            >
              重试
            </ElButton>
            <ElButton
              size="small"
              text
              @click="assistant.dismissError()"
            >
              不要了
            </ElButton>
          </div>
        </div>
        <template v-else>
          <!-- 生成中的文字：markdown-it 不认 HTML，再经 DOMPurify 清理 -->
          <!-- eslint-disable vue/no-v-html -->
          <div
            v-if="assistant.pending.text"
            class="streaming markdown"
            @click="onAnswerLinkClick($event, { onDoc: openDoc })"
            v-html="markdownHtml(assistant.pending.text)"
          />
          <!-- eslint-enable vue/no-v-html -->
          <!-- 答完之前一直在：转圈和正在做什么（A-2） -->
          <p
            class="thinking"
            :title="activityText"
          >
            <LoaderCircle class="spin" />
            <span class="activity">{{ activityText }}</span>
          </p>
        </template>
      </article>
    </ElScrollbar>

    <footer class="composer">
      <MaterialPicker :busy="assistant.busy" />
      <ElInput
        v-model="draft"
        type="textarea"
        :autosize="{ minRows: 2, maxRows: 6 }"
        resize="none"
        placeholder="问知识库…（Enter 发送，Shift+Enter 换行）"
        aria-label="问题"
        @keydown="onKeydown"
      />
      <div class="composer-actions">
        <span
          class="tool-name"
          :title="assistant.toolProblem ?? model ?? '客户端默认模型'"
        >{{ model ?? (assistant.toolName ? `用 ${assistant.toolName} 回答` : "") }}{{ assistant.toolProblem ? "（没找到命令）" : "" }}</span>
        <ElSelect
          v-model="assistant.effort"
          class="effort"
          size="small"
          aria-label="本次思考强度"
          placeholder="跟随默认"
          :disabled="!assistant.levels.length"
        >
          <ElOption
            value=""
            label="跟随默认"
          />
          <ElOption
            v-for="level in assistant.levels"
            :key="level"
            :value="level"
            :label="aiEffortName(level)"
          />
        </ElSelect>
        <ElButton
          v-if="assistant.busy && !sources.saving"
          class="send"
          title="停止"
          aria-label="停止"
          @click="assistant.stop()"
        >
          <Square />
        </ElButton>
        <ElButton
          v-else
          class="send"
          type="primary"
          :title="sources.target ? '发送并修改（Enter）' : '发送（Enter）'"
          :aria-label="sources.target ? '发送并修改' : '发送'"
          :disabled="!draft.trim() || assistant.busy"
          @click="send"
        >
          <ArrowUp />
        </ElButton>
      </div>
    </footer>

    <SaveAsDocDialog v-model:target="saveTarget" />
    <ElDialog
      append-to-body
      :model-value="!!inspecting"
      title="查看修改"
      width="min(720px,85vw)"
      @close="inspecting = undefined"
    >
      <div
        v-if="inspecting"
        class="comparison"
      >
        <strong>{{ inspecting.title }} · 原内容</strong>
        <pre>{{ inspecting.original }}</pre>
        <strong>本轮修改</strong>
        <pre>{{ inspecting.proposed }}</pre>
      </div>
    </ElDialog>
  </div>
</template>

<style scoped>
.assistant {
  display: flex;
  flex-direction: column;
  height: 100%;
  min-height: 0;
}

.assistant-head {
  display: flex;
  flex: none;
  align-items: center;
  gap: 2px;
  padding-bottom: 6px;
}

/* 下拉的根元素才是这一行里的一项：占满剩下的宽度，标题太长时省略，不把右边的按钮挤出去 */
.conversation-menu {
  flex: 1;
  min-width: 0;
}

.assistant-head .el-button {
  width: 24px;
  height: 24px;
  margin-left: 0;
  padding: 0;
  color: var(--icon);
}

.conversation-title {
  display: flex;
  align-items: center;
  gap: 4px;
  min-width: 0;
  max-width: 100%;
  padding: 3px 6px;
  border: 0;
  border-radius: var(--radius);
  background: none;
  color: var(--text);
  font: inherit;
  font-size: var(--font-size-small);
  font-weight: 600;
}

.conversation-title span {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.conversation-title:hover {
  background: var(--hover);
}

.chevron {
  flex: none;
  width: 13px;
  height: 13px;
}

.icon {
  flex: none;
  width: 15px;
  height: 15px;
}

.history-title {
  overflow: hidden;
  max-width: 200px;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.history-time {
  margin-left: 12px;
  opacity: 0.65;
  font-size: var(--font-size-tiny);
}

.messages {
  flex: 1;
  min-height: 0;
}

.welcome {
  margin: 8px 4px;
  color: var(--text-secondary);
  font-size: var(--font-size-small);
  line-height: 1.6;
}

.turn {
  padding: 4px 0 12px;
}
.record, .outcome { color:var(--text-secondary); font-size:var(--font-size-small); overflow-wrap:anywhere; }
.record { text-align:right; margin-bottom:4px; }
.outcome { margin-top:6px; padding:8px; border-radius:var(--radius-small); background:var(--group-bg); }
.outcome.failed { color:var(--danger-text); }
.comparison { max-height:62vh; overflow:auto; user-select:text; }
.comparison pre { white-space:pre-wrap; overflow-wrap:anywhere; }

/* 问题：右边的蓝色气泡，左边是复制按钮（A-12） */
.question-row {
  display: flex;
  align-items: flex-end;
  justify-content: flex-end;
  gap: 4px;
  margin-bottom: 10px;
}

/* 鼠标移到问题这一块（连同引用的那段）上、用 Tab 移到按钮上、刚复制完时才看得见 */
.copy-question {
  flex: none;
  width: 22px;
  height: 22px;
  padding: 0;
  color: var(--icon);
  opacity: 0;
}

.ask:hover .copy-question,
.copy-question:focus-visible,
.copy-question.copied {
  opacity: 1;
}

/* 问题和引用的那段能选中、复制（外壳的文字不能选） */
.question {
  width: fit-content;
  min-width: 0;
  max-width: 88%;
  padding: 6px 11px;
  user-select: text;
  border-radius: var(--radius-panel) var(--radius-panel) var(--radius-small) var(--radius-panel);
  background: var(--accent);
  color: var(--text-on-accent);
  overflow-wrap: anywhere;
  white-space: pre-wrap;
}

.mode-tag {
  margin-right: 6px;
  opacity: 0.85;
  font-size: var(--font-size-tiny);
  font-weight: 600;
}

/* 划词引用的那段（A-4）：最多显示三行 */
.quote-ref {
  display: -webkit-box;
  overflow: hidden;
  margin: 0 0 6px 12%;
  padding-left: 8px;
  border-left: 3px solid var(--selected);
  color: var(--text-secondary);
  font-size: var(--font-size-tiny);
  line-height: 1.5;
  -webkit-box-orient: vertical;
  -webkit-line-clamp: 3;
  user-select: text;
  white-space: pre-wrap;
}

.thinking {
  display: flex;
  align-items: center;
  gap: 6px;
  margin: 0;
  color: var(--text-secondary);
  font-size: var(--font-size-small);
}

/* 搜索词、网址太长时一行放不下，显示省略号，鼠标停上去看全的 */
.thinking .activity {
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.thinking .spin {
  flex: none;
}

.spin {
  width: 14px;
  height: 14px;
  animation: spin 1s linear infinite;
}

.streaming {
  line-height: 1.6;
  overflow-wrap: anywhere;
}

.streaming :deep(p) {
  margin: 0 0 8px;
}

.streaming :deep(a) {
  color: var(--accent-text);
  text-decoration: none;
}

.failed-actions {
  display: flex;
  gap: 6px;
  margin-top: 6px;
}

.failed-actions .el-button {
  margin-left: 0;
}

/* 输入框：一个圆角的整体，工具名、发送都在里面 */
.composer {
  flex: none;
  margin-top: 8px;
  padding: 6px 8px 8px;
  border-radius: var(--radius-dialog);
  background: var(--control-bg);
  box-shadow: var(--shadow-field);
}

.composer:focus-within {
  box-shadow: 0 0 0 1px var(--accent) inset, var(--focus-ring);
}

.composer :deep(.el-textarea__inner),
.composer :deep(.el-textarea__inner:focus) {
  padding: 2px;
  background: transparent;
  box-shadow: none;
}

.composer-actions {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 6px;
  margin-top: 4px;
}

.tool-name {
  overflow: hidden;
  flex: 1 1 90px;
  min-width: 0;
  color: var(--text-secondary);
  font-size: var(--font-size-tiny);
  text-align: right;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.effort {
  width: 100px;
  margin-left: auto;
}

.send {
  width: 24px;
  height: 24px;
  flex: none;
  padding: 0;
  border-radius: var(--radius-pill);
}

.send svg {
  width: 14px;
  height: 14px;
}
</style>
