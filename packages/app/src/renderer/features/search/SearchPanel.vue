<script setup lang="ts">
import type { SearchHit, SearchSection } from "@sololog/core/contract";
import { watchDebounced } from "@vueuse/core";
import { ElInput, ElProgress } from "element-plus";
import { Lock, Search } from "lucide-vue-next";
import { computed, nextTick, onMounted, ref, watch } from "vue";
import { api, messageOf } from "../../api/index.ts";
import { useSearchStore } from "../../stores/search.ts";
import { ancestorTitles } from "../../stores/treeUtils.ts";
import { useVaultStore } from "../../stores/vault.ts";
import { useOpenAtSection } from "../../shell/openAtSection.ts";

/**
 * 全文搜索（S-1）：在全部文章的标题和正文里搜，结果按相关度排；每条是文章标题、所在目录、命中的小节和一段上下文（关键字高亮），
 * 私有文章带锁。点一条打开那篇文章，滚到命中的小节。索引建好之前提示「正在建立索引」。
 */
const search = useSearchStore();
const vault = useVaultStore();
const openAtSection = useOpenAtSection();

function find(query: string, limit: number): Promise<SearchHit[]> {
  return api.search.fulltext.query({ q: query, limit });
}

const input = ref<InstanceType<typeof ElInput> | null>(null);
const hits = ref<SearchHit[]>([]);
const searching = ref(false);
const error = ref("");
let sequence = 0;
/** hits 是按哪个查询搜出来的 */
let searched = "";

async function run(): Promise<void> {
  const query = search.query.trim();
  const current = ++sequence;
  if (!query) {
    hits.value = [];
    error.value = "";
    searched = "";
    return;
  }
  searching.value = true;
  try {
    const result = await find(query, 30);
    if (current === sequence) {
      hits.value = result;
      error.value = "";
      searched = query;
    }
  } catch (failure) {
    if (current === sequence) {
      error.value = messageOf(failure, "搜索失败");
    }
  } finally {
    if (current === sequence) {
      searching.value = false;
    }
  }
}

watchDebounced(() => search.query, run, { debounce: 120 });
// 索引建好、更新以后，按现在的字重搜一次
watch(() => search.revision, run);
// 索引重新建了（换了内容仓库）：旧仓库的结果不再显示
watch(
  () => search.status.ready,
  (ready) => {
    if (!ready) {
      sequence += 1;
      hits.value = [];
      searched = "";
    }
  },
);

/**
 * 回车打开第一条。列表就是按框里的字搜出来的，打开它的第一条；不然（刚打完字、结果还没回来）按框里的字搜一次，
 * 打开这次的第一条。用自己这次的结果，不等列表：去抖又触发的那次搜索会把等着的结果顶掉（M4 复核发现的）
 */
async function openFirst(): Promise<void> {
  const query = search.query.trim();
  if (!query) {
    return;
  }
  if (query === searched) {
    const first = hits.value[0];
    if (first) {
      open(first);
    }
    return;
  }
  try {
    const [first] = await find(query, 1);
    if (first) {
      open(first);
    }
  } catch (failure) {
    error.value = messageOf(failure, "搜索失败");
  }
}
async function focus(): Promise<void> {
  await nextTick();
  input.value?.focus();
}

// 页签一出现就能输入，框里留着上次的字时把结果也搜出来；已经在这个页签时再按 Ctrl+Shift+F 也把焦点放回来
onMounted(() => {
  void focus();
  if (search.query.trim()) {
    void run();
  }
});
watch(() => search.focusSearch, focus);

const progress = computed(() => (search.status.total > 0 ? Math.round((search.status.done / search.status.total) * 100) : 0));

function folderOf(path: string): string {
  return ancestorTitles(vault.tree, path).join(" / ");
}

/** 上下文按关键字的位置切成几段，命中的段高亮 */
function pieces(section: SearchSection): Array<{ text: string; mark: boolean }> {
  const result: Array<{ text: string; mark: boolean }> = [];
  let at = 0;
  for (const [start, end] of section.ranges) {
    if (start > at) {
      result.push({ text: section.snippet.slice(at, start), mark: false });
    }
    result.push({ text: section.snippet.slice(start, end), mark: true });
    at = end;
  }
  if (at < section.snippet.length) {
    result.push({ text: section.snippet.slice(at), mark: false });
  }
  return result;
}

function open(hit: SearchHit, section?: SearchSection): void {
  void openAtSection(hit.path, section ?? hit.sections[0]);
}
</script>

<template>
  <div class="search-panel">
    <ElInput
      ref="input"
      v-model="search.query"
      class="search-field search-input"
      clearable
      placeholder="搜索标题和正文"
      aria-label="全文搜索"
      @keydown.enter="openFirst"
    >
      <template #prefix>
        <Search />
      </template>
    </ElInput>

    <div
      v-if="!search.status.ready"
      class="indexing"
    >
      <span>正在建立索引{{ search.status.total > 0 ? `（${search.status.done}/${search.status.total}）` : "" }}</span>
      <ElProgress
        :percentage="progress"
        :show-text="false"
        :stroke-width="3"
      />
    </div>
    <p
      v-else-if="search.status.error"
      class="note error"
    >
      建立索引时出错：{{ search.status.error }}
    </p>

    <p
      v-if="error"
      class="note error"
    >
      {{ error }}
    </p>
    <p
      v-else-if="!search.query.trim()"
      class="note"
    >
      输入关键字，在全部文章的标题和正文里搜；多个词之间用空格隔开，都要包含。
    </p>
    <p
      v-else-if="!searching && hits.length === 0 && search.status.ready"
      class="note"
    >
      没有找到相关文章
    </p>

    <ul class="hits">
      <li
        v-for="hit in hits"
        :key="hit.path"
        class="hit"
      >
        <button
          type="button"
          class="hit-head"
          @click="open(hit)"
        >
          <span class="hit-title">{{ hit.title }}</span>
          <Lock
            v-if="hit.private"
            class="hit-lock"
            aria-label="私有"
          />
        </button>
        <span
          v-if="folderOf(hit.path)"
          class="hit-folder"
        >{{ folderOf(hit.path) }}</span>
        <template
          v-for="(section, sectionNo) in hit.sections"
          :key="sectionNo"
        >
          <button
            v-if="section.heading || section.snippet"
            type="button"
            class="hit-section"
            @click="open(hit, section)"
          >
            <span
              v-if="section.heading"
              class="section-heading"
            >{{ section.heading }}</span>
            <span
              v-if="section.snippet"
              class="snippet"
            ><template
              v-for="(piece, index) in pieces(section)"
              :key="index"
            ><mark v-if="piece.mark">{{ piece.text }}</mark><template v-else>{{ piece.text }}</template></template></span>
          </button>
        </template>
      </li>
    </ul>
  </div>
</template>

<style scoped>
.search-panel {
  display: flex;
  flex-direction: column;
  min-height: 0;
  height: 100%;
}

.search-input {
  flex: none;
  width: auto;
  margin: 0 12px 8px;
}

.indexing {
  display: flex;
  flex-direction: column;
  gap: 4px;
  margin: 0 18px 8px;
  color: var(--text-secondary);
  font-size: var(--font-size-tiny);
}

.note {
  margin: 4px 18px;
  color: var(--text-secondary);
  font-size: var(--font-size-small);
}

.note.error {
  color: var(--danger-text);
}

.hits {
  flex: 1;
  min-height: 0;
  margin: 0;
  overflow-y: auto;
  padding: 0 5px 12px 10px;
  list-style: none;
}

/* 一条结果一张圆角卡片 */
.hit {
  display: flex;
  flex-direction: column;
  gap: 1px;
  margin-bottom: 2px;
  padding: 7px 3px 5px;
  border-radius: var(--radius-group);
}

.hit:hover {
  background: var(--hover);
}

.hit-head,
.hit-section {
  border: 0;
  border-radius: var(--radius-small);
  background: transparent;
  color: inherit;
  font: inherit;
  text-align: left;
}

.hit-head {
  display: flex;
  align-items: center;
  gap: 5px;
  padding: 0 5px;
}

.hit-head:hover .hit-title,
.hit-head:focus-visible .hit-title {
  color: var(--accent-text);
}

.hit-title {
  overflow: hidden;
  font-weight: 600;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.hit-lock {
  flex: none;
  width: 11px;
  height: 11px;
  color: var(--text-secondary);
}

.hit-folder {
  overflow: hidden;
  padding: 0 5px;
  color: var(--text-secondary);
  font-size: var(--font-size-tiny);
  text-overflow: ellipsis;
  white-space: nowrap;
}

.hit-section {
  display: flex;
  flex-direction: column;
  gap: 1px;
  padding: 3px 5px;
}

.hit-section:hover,
.hit-section:focus-visible {
  background: var(--fill);
}

.section-heading {
  color: var(--text-secondary);
  font-size: var(--font-size-tiny);
  font-weight: 500;
}

.snippet {
  display: -webkit-box;
  overflow: hidden;
  font-size: var(--font-size-small);
  line-height: 1.45;
  -webkit-box-orient: vertical;
  -webkit-line-clamp: 3;
}

.snippet mark {
  background: var(--mark);
  color: inherit;
}
</style>
