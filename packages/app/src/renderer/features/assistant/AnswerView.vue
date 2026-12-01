<script setup lang="ts">
import { AI_TOOL_INFO, type AiSource, type AiTurn } from "@sololog/core/contract";
import { ElAlert, ElButton } from "element-plus";
import { Lock } from "lucide-vue-next";
import { computed } from "vue";
import { answerHtml } from "./answerHtml.ts";
import { onAnswerLinkClick, openWebLink } from "./answerLinks.ts";

/**
 * 一轮的回答（A-2～A-4、A-10）：Markdown 排版，引用画成上标的编号；下面列出处（文章、小节、被引用的原文、私有标记），
 * 点出处（或者文字里的编号）在中间打开那篇文章、滚到那个小节；AI 搜索的网上出处是网址，点了用系统浏览器打开；
 * 最后是哪个工具答的、这次的 token 数。
 */
const props = defineProps<{ turn: AiTurn }>();
const emit = defineEmits<{ openSource: [source: AiSource]; save: [] }>();

const html = computed(() => answerHtml(props.turn.answer));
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
  onAnswerLinkClick(event, (n) => {
    const source = props.turn.sources.find((item) => item.n === n);
    if (source) {
      emit("openSource", source);
    }
  });
}
</script>

<template>
  <div class="answer">
    <ElAlert
      v-if="turn.scope === 'vault' && turn.contextCount === 0"
      class="no-context"
      type="info"
      title="知识库里没有找到相关内容，以下是模型自己的回答"
      :closable="false"
    />
    <!-- markdown-it 不认 HTML，再经 DOMPurify 清理（answerHtml.ts） -->
    <!-- eslint-disable vue/no-v-html -->
    <div
      class="markdown"
      @click="onClick"
      v-html="html"
    />
    <!-- eslint-enable vue/no-v-html -->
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
      <span class="usage">
        <span
          v-for="(part, index) in usage"
          :key="index"
          class="usage-part"
        >{{ index > 0 ? `· ${part}` : part }}</span>
      </span>
      <ElButton
        size="small"
        type="primary"
        link
        @click="emit('save')"
      >
        存为文章
      </ElButton>
    </footer>
  </div>
</template>

<style scoped>
.no-context {
  margin-bottom: 8px;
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
</style>
