<script setup lang="ts">
import type { AiSource, AiTurn } from "@sololog/core/contract";
import { ElAlert, ElButton, ElDropdown, ElDropdownItem, ElDropdownMenu, ElInput, ElOption, ElScrollbar, ElSelect } from "element-plus";
import { ArrowUp, ChevronDown, LoaderCircle, Square, SquarePen, Trash2 } from "lucide-vue-next";
import { computed, nextTick, onMounted, ref, watch } from "vue";
import { confirmDanger } from "../../components/confirm.ts";
import { messageOf } from "../../api/index.ts";
import { useAssistantStore } from "../../stores/assistant.ts";
import { useDocStore } from "../../stores/doc.ts";
import { useUiStore } from "../../stores/ui.ts";
import { useOpenAtSection } from "../../shell/openAtSection.ts";
import { markdownHtml } from "./answerHtml.ts";
import { onAnswerLinkClick } from "./answerLinks.ts";
import AnswerView from "./AnswerView.vue";
import SaveAsDocDialog from "./SaveAsDocDialog.vue";

/**
 * 右边栏的「AI 助手」（A-2～A-4、A-6、A-10、A-11）：上面是对话（新建、历史、删除），中间是问答（划词的「问 AI」「AI 搜索」
 * 也在这里新开一轮），下面是输入框，范围、用的是哪个工具、发送都在框里。Enter 发送，Shift+Enter 换行（输入法组字时的 Enter 不算）；
 * 生成中可以停止，已经生成的部分保留。
 */
const assistant = useAssistantStore();
const docs = useDocStore();
const ui = useUiStore();
const openAtSection = useOpenAtSection();

const draft = ref("");
const scroller = ref<InstanceType<typeof ElScrollbar> | null>(null);
const saveTarget = ref<{ conversationId: string; turnId?: string; title: string } | null>(null);

/** 当前打开的文章（「当前文章」范围用）：目录页也算，首页不算 */
const docPath = computed(() => (docs.doc && docs.doc.kind !== "home" ? docs.doc.path : null));
const title = computed(() => assistant.conversation?.title ?? "新对话");
const scopeOptions = computed(() => [
  { label: "整个知识库", value: "vault", disabled: false },
  { label: "当前文章", value: "doc", disabled: !docPath.value },
]);

onMounted(() => {
  void assistant.refreshStatus();
  void assistant.loadConversations();
});

// 没有打开文章时「当前文章」不可用，落回整个知识库
watch(docPath, (path) => {
  if (!path && assistant.scope === "doc") {
    assistant.scope = "vault";
  }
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
  draft.value = "";
  keepTab();
  await assistant.ask(question, docPath.value);
}

/**
 * 首页只有「AI」一个页签，显示它不等于选了它：在这里提问、点出处以后，把「AI」记成选中的页签，
 * 换到别的文章时右边栏还停在对话上（不然会落回「大纲」）
 */
function keepTab(): void {
  ui.inspectorTab = "assistant";
}

function onKeydown(event: Event | KeyboardEvent): void {
  if (event instanceof KeyboardEvent && event.key === "Enter" && !event.shiftKey && !event.isComposing) {
    event.preventDefault();
    void send();
  }
}

function openSource(source: AiSource): void {
  keepTab();
  void openAtSection(source.path, { heading: source.heading, headingNo: source.headingNo });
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
        问知识库里的内容：「整个知识库」先检索相关的片段再回答，回答里标出引用的出处；「当前文章」把正在看的这篇整篇交给 AI。在正文里选中一段文字，还可以「问 AI」「AI 搜索」。
      </p>
      <article
        v-for="turn in assistant.turns"
        :key="turn.id"
        class="turn"
      >
        <blockquote
          v-if="turn.quote"
          class="quote-ref"
          :title="turn.quote.title"
        >
          {{ turn.quote.text }}
        </blockquote>
        <div class="question">
          <span
            v-if="turn.mode === 'search'"
            class="mode-tag"
          >AI 搜索</span>
          {{ turn.question }}
          <span
            v-if="turn.scope === 'doc'"
            class="scope-tag"
          >当前文章</span>
        </div>
        <AnswerView
          :turn="turn"
          @open-source="openSource"
          @save="saveTurn(turn)"
        />
      </article>
      <article
        v-if="assistant.pending"
        class="turn"
      >
        <blockquote
          v-if="assistant.pending.quote"
          class="quote-ref"
          :title="assistant.pending.quote.title"
        >
          {{ assistant.pending.quote.text }}
        </blockquote>
        <div class="question">
          <span
            v-if="assistant.pending.mode === 'search'"
            class="mode-tag"
          >AI 搜索</span>
          {{ assistant.pending.question }}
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
              @click="assistant.retry()"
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
        <p
          v-else-if="!assistant.pending.text"
          class="thinking"
        >
          <LoaderCircle class="spin" />
          思考中…
        </p>
        <!-- 生成中的文字：markdown-it 不认 HTML，再经 DOMPurify 清理 -->
        <!-- eslint-disable vue/no-v-html -->
        <div
          v-else
          class="streaming markdown"
          @click="onAnswerLinkClick"
          v-html="markdownHtml(assistant.pending.text)"
        />
        <!-- eslint-enable vue/no-v-html -->
      </article>
    </ElScrollbar>

    <footer class="composer">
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
        <ElSelect
          v-model="assistant.scope"
          class="scope"
          aria-label="范围"
          :disabled="assistant.busy"
          :fit-input-width="false"
        >
          <ElOption
            v-for="option in scopeOptions"
            :key="option.value"
            :value="option.value"
            :label="option.label"
            :disabled="option.disabled"
          />
        </ElSelect>
        <span
          class="tool-name"
          :title="assistant.toolProblem ?? undefined"
        >{{ assistant.toolName ? `用 ${assistant.toolName} 回答` : "" }}{{ assistant.toolProblem ? "（没找到命令）" : "" }}</span>
        <ElButton
          v-if="assistant.busy"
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
          title="发送（Enter）"
          aria-label="发送"
          :disabled="!draft.trim()"
          @click="send"
        >
          <ArrowUp />
        </ElButton>
      </div>
    </footer>

    <SaveAsDocDialog v-model:target="saveTarget" />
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

/* 问题：右边的蓝色气泡 */
.question {
  width: fit-content;
  max-width: 88%;
  margin: 0 0 10px auto;
  padding: 6px 11px;
  border-radius: var(--radius-panel) var(--radius-panel) var(--radius-small) var(--radius-panel);
  background: var(--accent);
  color: var(--text-on-accent);
  overflow-wrap: anywhere;
  white-space: pre-wrap;
}

.scope-tag {
  margin-left: 6px;
  opacity: 0.8;
  font-size: var(--font-size-tiny);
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

/* 输入框：一个圆角的整体，范围、工具名、发送都在里面 */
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
  align-items: center;
  gap: 6px;
  margin-top: 4px;
}

.scope {
  width: 92px;
  flex: none;
}

.scope :deep(.el-select__wrapper),
.scope :deep(.el-select__wrapper.is-focused) {
  min-height: 22px;
  padding: 0 6px;
  background: var(--hover);
  box-shadow: none;
  font-size: var(--font-size-small);
  line-height: 20px;
}

.tool-name {
  overflow: hidden;
  flex: 1;
  min-width: 0;
  color: var(--text-secondary);
  font-size: var(--font-size-tiny);
  text-align: right;
  text-overflow: ellipsis;
  white-space: nowrap;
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
