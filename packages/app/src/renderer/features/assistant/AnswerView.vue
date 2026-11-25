<script setup lang="ts">
import type { AiSource, AiTurn } from "@sololog/core/contract";
import { ElAlert, ElButton } from "element-plus";
import { Lock } from "lucide-vue-next";
import { computed } from "vue";
import { answerHtml } from "./answerHtml.ts";
import { onAnswerLinkClick } from "./answerLinks.ts";

/**
 * 一轮的回答（A-2、A-3、A-10）：Markdown 排版，引用画成上标的编号；下面列出处（文章、小节、被引用的原文、私有标记），
 * 点出处（或者文字里的编号）在中间打开那篇文章、滚到那个小节；最后是这次的 token 数。
 */
const props = defineProps<{ turn: AiTurn }>();
const emit = defineEmits<{ openSource: [source: AiSource]; save: [] }>();

const html = computed(() => answerHtml(props.turn.answer));
const formatter = new Intl.NumberFormat("zh-CN");

/** 用量（A-10）分成几段，每段不断行：窄的右边栏里放不下时整段换行 */
const usage = computed<string[]>(() => {
  const value = props.turn.usage;
  if (!value) {
    return [];
  }
  const input = value.input + value.cacheRead + value.cacheWrite;
  const cached = value.cacheRead > 0 ? `（缓存读取 ${formatter.format(value.cacheRead)}）` : "";
  // 中途停止的一轮还没收到最后的计数：输出的 token 数不准，不显示
  const output = props.turn.stopped ? "输出不完整（已停止）" : `输出 ${formatter.format(value.output)} token`;
  return [`输入 ${formatter.format(input)}${cached}`, output];
});

/** 被安全策略拒绝后由服务端换了模型答的（A-2）：回答的模型和这一轮请求的不一样，标出是哪个 */
const otherModel = computed(() =>
  props.turn.requestedModel && props.turn.model && props.turn.model !== props.turn.requestedModel ? props.turn.model : "",
);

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
          v-for="(quote, index) in source.quotes"
          :key="index"
          class="quote"
        >
          {{ quote }}
        </blockquote>
      </li>
    </ol>
    <footer class="meta">
      <span class="usage">
        <span
          v-for="(part, index) in [...usage, ...(otherModel ? [`由 ${otherModel} 回答`] : [])]"
          :key="index"
          class="usage-part"
        >{{ index > 0 ? `· ${part}` : part }}</span>
      </span>
      <ElButton
        size="small"
        text
        @click="emit('save')"
      >
        存为文章
      </ElButton>
    </footer>
  </div>
</template>

<style scoped>
.answer {
  font-size: var(--font-size-ui);
}

.no-context {
  margin-bottom: 8px;
}

.markdown {
  line-height: 1.65;
  overflow-wrap: anywhere;
  user-select: text;
}

.markdown :deep(p) {
  margin: 0 0 8px;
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
  border-radius: 4px;
  background: var(--control-bg);
  font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
  font-size: var(--font-size-small);
}

.markdown :deep(pre) {
  overflow-x: auto;
  margin: 0 0 8px;
  padding: 8px 10px;
  border-radius: var(--radius-sm);
  background: var(--control-bg);
}

.markdown :deep(pre code) {
  padding: 0;
  background: none;
}

.markdown :deep(blockquote) {
  margin: 0 0 8px;
  padding-left: 10px;
  border-left: 3px solid var(--separator);
  color: var(--text-secondary);
}

.markdown :deep(sup.cite a) {
  margin-left: 1px;
  padding: 0 4px;
  border-radius: 8px;
  background: var(--accent-soft);
  color: var(--accent);
  font-size: var(--font-size-tiny);
  text-decoration: none;
}

.stopped {
  margin: 0 0 8px;
  color: var(--text-tertiary);
  font-size: var(--font-size-small);
}

.sources {
  margin: 8px 0 0;
  padding: 8px 0 0;
  border-top: 1px solid var(--separator);
  list-style: none;
}

.sources li + li {
  margin-top: 6px;
}

.source-link {
  display: flex;
  align-items: center;
  gap: 6px;
  color: var(--text);
  font-size: var(--font-size-small);
  text-decoration: none;
}

.source-link:hover .source-title {
  color: var(--accent);
}

.source-n {
  flex: none;
  min-width: 18px;
  padding: 0 4px;
  border-radius: 8px;
  background: var(--accent-soft);
  color: var(--accent);
  font-size: var(--font-size-tiny);
  text-align: center;
}

.source-title {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.lock {
  flex: none;
  width: 12px;
  height: 12px;
  color: var(--text-tertiary);
}

.quote {
  margin: 2px 0 0 24px;
  padding-left: 8px;
  border-left: 2px solid var(--separator);
  color: var(--text-secondary);
  font-size: var(--font-size-small);
  line-height: 1.5;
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
  color: var(--text-tertiary);
  font-size: var(--font-size-tiny);
}
</style>
