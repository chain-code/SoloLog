<script setup lang="ts">
import { aiEffortName, AI_TOOL_INFO, type AiSource, type AiTurn } from "@sololog/core/contract";
import { useClipboard } from "@vueuse/core";
import { ElButton } from "element-plus";
import { Check, Copy, Lock } from "lucide-vue-next";
import { computed, ref, shallowRef } from "vue";
import { api, messageOf } from "../../api/index.ts";
import { useAssistantStore } from "../../stores/assistant.ts";
import { useUiStore } from "../../stores/ui.ts";
import { answerHtml } from "./answerHtml.ts";
import { onAnswerLinkClick, openWebLink } from "./answerLinks.ts";

/**
 * 一轮的回答（A-2～A-4、A-10、A-12）：Markdown 排版；回答里指向文章的链接点了在中间打开那篇（A-3），网址用系统浏览器打开；
 * 最后是哪个工具答的、这次的 token 数，「复制」「存为文章」。以前的对话里引用画成上标的编号，下面列出处（文章、小节、
 * 被引用的原文、私有标记）和网上的出处，照旧能点。鼠标所在的代码块右上角浮出复制按钮。
 */
const props = defineProps<{ turn: AiTurn }>();
const emit = defineEmits<{ openSource: [source: AiSource]; openDoc: [path: string, heading: string]; save: []; skill:[] }>();

const assistant = useAssistantStore();
const ui = useUiStore();
const html = computed(() => answerHtml(props.turn.answer));
const root = ref<HTMLElement | null>(null);

/** 复制回答、复制代码块（A-12）：各自闪一下「已复制」（VueUse 默认 1.5 秒）；剪贴板接口不行时它自己退回 execCommand */
const { copy: copyAnswerText, copied: answerCopied } = useClipboard({ legacy: true });
const { copy: copyCodeText, copied: codeJustCopied } = useClipboard({ legacy: true });

/** 鼠标所在的代码块：复制按钮浮在它的右上角（相对 .answer 定位）；copiedCode 是刚复制的那一块 */
const hoveredCode = shallowRef<HTMLElement | null>(null);
const copiedCode = shallowRef<HTMLElement | null>(null);
const codeCorner = ref({ top: 0, right: 0 });
const codeCopied = computed(() => codeJustCopied.value && copiedCode.value === hoveredCode.value);

/** 回答的 Markdown 由 core 按存为文章的写法给（图片写成链接、HTML 当文字，X-6） */
async function copyAnswer(): Promise<void> {
  const conversationId = assistant.conversation?.id;
  if (!conversationId) {
    return;
  }
  try {
    await copyAnswerText(await api.ai.answerMarkdown.query({ conversationId, turnId: props.turn.id }));
  } catch (failure) {
    ui.error(messageOf(failure, "复制失败"));
  }
}

function onPointerOver(event: MouseEvent): void {
  const target = event.target;
  // 移到按钮上时还是那一块
  if (!(target instanceof Element) || target.closest(".code-copy")) {
    return;
  }
  const pre = target.closest<HTMLElement>(".markdown pre");
  hoveredCode.value = pre;
  if (pre && root.value) {
    codeCorner.value = { top: pre.offsetTop + 4, right: root.value.clientWidth - pre.offsetLeft - pre.offsetWidth + 4 };
  }
}

/** 只复制代码：去掉 markdown-it 排版时留在最后的换行 */
function copyCode(): void {
  const pre = hoveredCode.value;
  if (pre) {
    copiedCode.value = pre;
    void copyCodeText((pre.textContent ?? "").replace(/\n$/, ""));
  }
}
const formatter = new Intl.NumberFormat("zh-CN");

/** 用量（A-10）：哪个工具答的，工具给了 token 数才写；分成几段，每段不断行，窄的右边栏里放不下时整段换行 */
const usage = computed<string[]>(() => {
  const parts = [AI_TOOL_INFO[props.turn.tool].name];
  const value = props.turn.usage;
  if (value) {
    parts.push(`输入 ${formatter.format(value.input)}`, `输出 ${formatter.format(value.output)} token`);
  }
  return parts;
});

function onClick(event: MouseEvent): void {
  onAnswerLinkClick(event, {
    onDoc: (path, heading) => emit("openDoc", path, heading),
    onCite: (n) => {
      const source = props.turn.sources.find((item) => item.n === n);
      if (source) {
        emit("openSource", source);
      }
    },
  });
}
</script>

<template>
  <div
    ref="root"
    class="answer"
    @mouseover="onPointerOver"
    @mouseleave="hoveredCode = null"
  >
    <!-- markdown-it 不认 HTML，再经 DOMPurify 清理（answerHtml.ts） -->
    <!-- eslint-disable vue/no-v-html -->
    <div
      class="markdown"
      @click="onClick"
      v-html="html"
    />
    <!-- eslint-enable vue/no-v-html -->
    <!-- A-12：鼠标所在的代码块右上角，复制这一块的代码 -->
    <ElButton
      v-if="hoveredCode"
      class="code-copy"
      size="small"
      :style="{ top: `${codeCorner.top}px`, right: `${codeCorner.right}px` }"
      :title="codeCopied ? '已复制' : '复制代码'"
      :aria-label="codeCopied ? '已复制' : '复制代码'"
      @click="copyCode"
    >
      <Check
        v-if="codeCopied"
        class="copy-icon"
      />
      <Copy
        v-else
        class="copy-icon"
      />
    </ElButton>
    <p
      v-if="turn.stopped"
      class="stopped"
    >
      （已停止，以上是停止前生成的部分）
    </p>
    <ol
      v-if="turn.sources.length > 0"
      class="sources"
      aria-label="出处"
    >
      <li
        v-for="source in turn.sources"
        :key="source.n"
      >
        <a
          href="#"
          class="source-link"
          @click.prevent="emit('openSource', source)"
        >
          <span class="source-n">{{ source.n }}</span>
          <span class="source-title">{{ source.title }}<template v-if="source.heading"> › {{ source.heading }}</template></span>
          <Lock
            v-if="source.private"
            class="lock"
            aria-label="私有"
          />
        </a>
        <blockquote
          class="quote"
        >
          {{ source.quote }}
        </blockquote>
      </li>
    </ol>
    <template v-if="turn.webSources.length > 0">
      <p class="web-heading">
        网上的出处
      </p>
      <ul
        class="web-sources"
        aria-label="网上的出处"
      >
        <li
          v-for="source in turn.webSources"
          :key="source.url"
        >
          <a
            :href="source.url"
            class="web-link"
            :title="source.url"
            @click.prevent="openWebLink(source.url)"
          >{{ source.title }}</a>
        </li>
      </ul>
    </template>
    <footer class="meta">
      <span v-if="turn.model">{{ turn.model }}{{ turn.effort ? ` · ${aiEffortName(turn.effort)}` : "" }}</span>
      <span class="usage">
        <span
          v-for="(part, index) in usage"
          :key="index"
          class="usage-part"
        >{{ index > 0 ? `· ${part}` : part }}</span>
      </span>
      <span class="actions">
        <ElButton
          class="copy-answer"
          size="small"
          type="primary"
          link
          @click="copyAnswer"
        >
          {{ answerCopied ? "已复制" : "复制" }}
        </ElButton>
        <ElButton
          size="small"
          type="primary"
          link
          @click="emit('save')"
        >
          存为文章
        </ElButton>
        <ElButton
          size="small"
          type="primary"
          link
          @click="emit('skill')"
        >
          提炼 Skill
        </ElButton>
      </span>
    </footer>
  </div>
</template>

<style scoped>
/* 代码块的复制按钮按它定位 */
.answer {
  position: relative;
}

/* A-12：浮在代码块右上角的小方块按钮，白底压住下面的代码 */
.code-copy {
  position: absolute;
  width: 24px;
  height: 24px;
  padding: 0;
  color: var(--icon);
}

.copy-icon {
  width: 14px;
  height: 14px;
}

.markdown {
  line-height: 1.6;
  overflow-wrap: anywhere;
  user-select: text;
}

.markdown :deep(p) {
  margin: 0 0 8px;
}

.markdown :deep(a) {
  color: var(--accent-text);
  text-decoration: none;
}

.markdown :deep(a:hover) {
  text-decoration: underline;
}

.markdown :deep(h1),
.markdown :deep(h2),
.markdown :deep(h3),
.markdown :deep(h4) {
  margin: 12px 0 6px;
  font-size: var(--font-size-ui);
  font-weight: 600;
}

.markdown :deep(ul),
.markdown :deep(ol) {
  margin: 0 0 8px;
  padding-left: 20px;
}

.markdown :deep(code) {
  padding: 1px 4px;
  border-radius: var(--radius-small);
  background: var(--hover);
  font-family: var(--font-mono);
  font-size: var(--font-size-small);
}

.markdown :deep(pre) {
  overflow-x: auto;
  margin: 0 0 8px;
  padding: 8px 10px;
  border-radius: var(--radius-group);
  background: var(--hover);
}

.markdown :deep(pre code) {
  padding: 0;
  background: none;
}

.markdown :deep(blockquote) {
  margin: 0 0 8px;
  padding-left: 8px;
  border-left: 3px solid var(--selected);
  color: var(--text-secondary);
}

.markdown :deep(sup.cite a) {
  margin-left: 1px;
  font-size: var(--font-size-tiny);
  font-weight: 600;
  text-decoration: none;
}

.stopped {
  margin: 0 0 8px;
  color: var(--text-secondary);
  font-size: var(--font-size-small);
}

.sources {
  margin: 8px 0 0;
  padding: 0;
  list-style: none;
}

/* 出处：小卡片 */
.sources li {
  padding: 6px 9px;
  border-radius: var(--radius-group);
  background: var(--control-bg);
  box-shadow: 0 0 0 1px var(--separator) inset;
}

.sources li:hover {
  box-shadow: 0 0 0 1px var(--accent) inset;
}

.sources li + li {
  margin-top: 5px;
}

.source-link {
  display: flex;
  align-items: center;
  gap: 7px;
  color: var(--text);
  font-size: var(--font-size-small);
  text-decoration: none;
}

.source-n {
  display: grid;
  width: 16px;
  height: 16px;
  flex: none;
  place-items: center;
  border-radius: var(--radius-pill);
  background: var(--accent-soft);
  color: var(--accent-text);
  font-size: var(--font-size-tiny);
  font-weight: 700;
}

.source-title {
  overflow: hidden;
  font-weight: 500;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.lock {
  flex: none;
  width: 11px;
  height: 11px;
  color: var(--text-secondary);
}

/* 片段的原文可能很长：最多显示两行 */
.quote {
  display: -webkit-box;
  overflow: hidden;
  margin: 2px 0 0 23px;
  color: var(--text-secondary);
  font-size: var(--font-size-tiny);
  line-height: 1.5;
  -webkit-box-orient: vertical;
  -webkit-line-clamp: 2;
}

.web-heading {
  margin: 8px 0 4px;
  color: var(--text-secondary);
  font-size: var(--font-size-small);
}

.web-sources {
  margin: 0;
  padding-left: 18px;
  font-size: var(--font-size-small);
}

.web-link {
  color: var(--accent-text);
  overflow-wrap: anywhere;
  text-decoration: none;
}

.web-link:hover {
  text-decoration: underline;
}

.usage-part {
  white-space: nowrap;
}

.usage-part + .usage-part {
  margin-left: 4px;
}

.meta {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 2px 8px;
  margin-top: 6px;
  color: var(--text-secondary);
  font-size: var(--font-size-tiny);
}

/* 「复制」「存为文章」：换到下一行时也靠右 */
.actions {
  display: inline-flex;
  align-items: center;
  margin-left: auto;
}

/* 先占好「已复制」三个字的宽，换字时页脚不跳 */
.copy-answer {
  min-width: 3em;
  justify-content: flex-end;
}
</style>
