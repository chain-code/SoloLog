<script setup lang="ts">
import type { AiSource, AiTurn } from "@sololog/core/contract";
import { ElAlert, ElButton, ElDropdown, ElDropdownItem, ElDropdownMenu, ElInput, ElScrollbar, ElSegmented } from "element-plus";
import { ChevronDown, LoaderCircle, SquarePen, Trash2 } from "lucide-vue-next";
import { computed, nextTick, onMounted, ref, watch } from "vue";
import { confirmDanger } from "../../components/confirm.ts";
import { messageOf } from "../../api/index.ts";
import { PRIVATE_BLOCKED_REASON, useAssistantStore } from "../../stores/assistant.ts";
import { useDocStore } from "../../stores/doc.ts";
import { useUiStore } from "../../stores/ui.ts";
import { useOpenAtSection } from "../../shell/openAtSection.ts";
import { markdownHtml } from "./answerHtml.ts";
import { onAnswerLinkClick } from "./answerLinks.ts";
import AnswerView from "./AnswerView.vue";
import SaveAsDocDialog from "./SaveAsDocDialog.vue";

/**
 * 右边栏的「AI 助手」（A-2、A-3、A-6、A-10、A-11）：上面是对话（新建、历史、删除），中间是问答，下面是范围和输入框。
 * Enter 发送，Shift+Enter 换行（输入法组字时的 Enter 不算）；生成中可以停止，已经生成的部分保留。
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
const needsKey = computed(() => assistant.status !== null && !assistant.status.keys.anthropic);
const title = computed(() => assistant.conversation?.title ?? "新对话");
const scopeOptions = computed(() => [
  { label: "整个知识库", value: "vault" },
  { label: "当前文章", value: "doc", disabled: !docPath.value || assistant.privateDocBlocked },
]);

onMounted(() => {
  void assistant.refreshStatus();
  void assistant.loadConversations();
});

// 没有打开文章、这篇是私有的而设置里不让 AI 读（A-9）时「当前文章」不可用，落回整个知识库
watch([docPath, () => assistant.privateDocBlocked], ([path, blocked]) => {
  if ((!path || blocked) && assistant.scope === "doc") {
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

function saveTurn(turn: AiTurn): void {
  const id = assistant.conversation?.id;
  if (id) {
    saveTarget.value = { conversationId: id, turnId: turn.id, title: turn.question };
  }
}

function saveConversation(): void {
  const current = assistant.conversation;
  if (current) {
    // A-6：标题默认取第一个问题（对话的标题是截短了的）
    saveTarget.value = { conversationId: current.id, title: current.turns[0]?.question ?? current.title };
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

    <ElAlert
      v-if="needsKey"
      class="need-key"
      type="info"
      :closable="false"
      title="还没有填 Anthropic 的 API 密钥"
    >
      <ElButton
        size="small"
        @click="ui.settingsOpen = true"
      >
        打开设置
      </ElButton>
    </ElAlert>

    <ElScrollbar
      ref="scroller"
      class="messages"
    >
      <p
        v-if="assistant.turns.length === 0 && !assistant.pending"
        class="welcome"
      >
        问知识库里的内容：「整个知识库」先检索相关的片段再回答，回答里标出引用的出处；「当前文章」把正在看的这篇整篇交给模型。
      </p>
      <article
        v-for="turn in assistant.turns"
        :key="turn.id"
        class="turn"
      >
        <div class="question">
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
        <div class="question">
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
              v-if="assistant.pending.error.code === 'not_configured'"
              size="small"
              @click="ui.settingsOpen = true"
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
      <ElSegmented
        v-model="assistant.scope"
        size="small"
        :options="scopeOptions"
        :disabled="assistant.busy"
      />
      <p
        v-if="docPath && assistant.privateDocBlocked"
        class="scope-note"
      >
        「当前文章」不可用：{{ PRIVATE_BLOCKED_REASON }}
      </p>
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
        <ElButton
          v-if="assistant.busy"
          size="small"
          @click="assistant.stop()"
        >
          停止
        </ElButton>
        <ElButton
          v-else
          size="small"
          type="primary"
          :disabled="!draft.trim()"
          @click="send"
        >
          发送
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

.scope-note {
  margin: 0;
  color: var(--text-tertiary);
  font-size: var(--font-size-tiny);
  line-height: 1.5;
}

.assistant-head {
  display: flex;
  flex: none;
  align-items: center;
  gap: 2px;
  padding: 0 4px 6px;
}

/* 下拉的根元素才是这一行里的一项：占满剩下的宽度，标题太长时省略，不把右边的按钮挤出去 */
.conversation-menu {
  flex: 1;
  min-width: 0;
}

.assistant-head .el-button + .el-button {
  margin-left: 0;
}

.conversation-title {
  display: flex;
  flex: 1;
  align-items: center;
  gap: 4px;
  min-width: 0;
  padding: 2px 4px;
  border: 0;
  border-radius: var(--radius-sm);
  background: none;
  color: var(--text);
  font: inherit;
  font-size: var(--font-size-ui);
  font-weight: 600;
  cursor: pointer;
}

.conversation-title span {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.conversation-title:hover {
  background: var(--hover);
}

.chevron,
.icon {
  flex: none;
  width: 14px;
  height: 14px;
}

.history-title {
  overflow: hidden;
  max-width: 200px;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.history-time {
  margin-left: 12px;
  color: var(--text-tertiary);
  font-size: var(--font-size-tiny);
}

.need-key {
  flex: none;
  margin: 0 4px 8px;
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
  padding: 8px 4px 12px;
}

.turn + .turn {
  border-top: 1px solid var(--separator);
}

.question {
  margin-bottom: 8px;
  padding: 6px 10px;
  border-radius: var(--radius);
  background: var(--accent-soft);
  font-size: var(--font-size-ui);
  overflow-wrap: anywhere;
  white-space: pre-wrap;
}

.scope-tag {
  margin-left: 6px;
  color: var(--text-secondary);
  font-size: var(--font-size-tiny);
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

@keyframes spin {
  to {
    transform: rotate(360deg);
  }
}

.streaming {
  line-height: 1.65;
  font-size: var(--font-size-ui);
  overflow-wrap: anywhere;
}

.streaming :deep(p) {
  margin: 0 0 8px;
}

.failed-actions {
  display: flex;
  gap: 6px;
  margin-top: 6px;
}

.composer {
  display: flex;
  flex: none;
  flex-direction: column;
  gap: 6px;
  padding: 8px 4px 0;
  border-top: 1px solid var(--separator);
}

.composer-actions {
  display: flex;
  justify-content: flex-end;
}
</style>
