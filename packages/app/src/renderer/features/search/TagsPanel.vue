<script setup lang="ts">
import type { DocRef, TagCount } from "@sololog/core/contract";
import { ElButton, ElTag } from "element-plus";
import { ChevronLeft, Lock } from "lucide-vue-next";
import { onMounted, ref, watch } from "vue";
import { api, messageOf } from "../../api/index.ts";
import { useSearchStore } from "../../stores/search.ts";
import { ancestorTitles } from "../../stores/treeUtils.ts";
import { useVaultStore } from "../../stores/vault.ts";
import { useOpenAtSection } from "../../shell/openAtSection.ts";

/** 标签浏览（S-3）：全部标签和各自的文章数，按文章数从多到少排；点一个标签列出带这个标签的文章 */
const search = useSearchStore();
const vault = useVaultStore();
const openAtSection = useOpenAtSection();

const tags = ref<TagCount[]>([]);
const current = ref<string | null>(null);
const docs = ref<DocRef[]>([]);
const error = ref("");

async function loadTags(): Promise<void> {
  try {
    tags.value = await api.meta.tags.query();
    error.value = "";
  } catch (failure) {
    error.value = messageOf(failure, "读取标签失败");
  }
}

async function choose(tag: string | null): Promise<void> {
  current.value = tag;
  docs.value = [];
  if (!tag) {
    return;
  }
  try {
    docs.value = await api.meta.byTag.query({ tag });
  } catch (failure) {
    error.value = messageOf(failure, "读取文章失败");
  }
}

onMounted(loadTags);
// 索引重新建了（换了内容仓库）：旧仓库的标签不再显示
watch(
  () => search.status.ready,
  (ready) => {
    if (!ready) {
      tags.value = [];
      current.value = null;
      docs.value = [];
    }
  },
);
// 索引建好、更新以后重读（改了标签、外面改了文章）
watch(
  () => search.revision,
  async () => {
    await loadTags();
    if (current.value) {
      await choose(current.value);
    }
  },
);
</script>

<template>
  <div class="tags-panel">
    <p
      v-if="error"
      class="note error"
    >
      {{ error }}
    </p>
    <template v-if="current === null">
      <p
        v-if="!error && tags.length === 0"
        class="note"
      >
        {{ search.status.ready ? "还没有文章用标签。编辑模式下在文章的属性里加。" : "正在建立索引…" }}
      </p>
      <div class="tag-cloud">
        <ElTag
          v-for="item in tags"
          :key="item.tag"
          class="tag"
          effect="plain"
          round
          @click="choose(item.tag)"
        >
          {{ item.tag }}<span class="count">{{ item.count }}</span>
        </ElTag>
      </div>
    </template>
    <template v-else>
      <div class="tag-head">
        <ElButton
          text
          size="small"
          aria-label="返回全部标签"
          @click="choose(null)"
        >
          <ChevronLeft class="back-icon" />全部标签
        </ElButton>
        <span class="tag-name">{{ current }}</span>
      </div>
      <ul class="docs">
        <li
          v-for="doc in docs"
          :key="doc.path"
        >
          <button
            type="button"
            class="doc"
            @click="openAtSection(doc.path)"
          >
            <span class="doc-title">{{ doc.title }}</span>
            <Lock
              v-if="doc.private"
              class="doc-lock"
              aria-label="私有"
            />
            <span class="doc-folder">{{ ancestorTitles(vault.tree, doc.path).join(" / ") }}</span>
          </button>
        </li>
      </ul>
    </template>
  </div>
</template>

<style scoped>
.tags-panel {
  height: 100%;
  min-height: 0;
  overflow-y: auto;
  padding: 0 8px 12px;
}

.note {
  margin: 4px;
  color: var(--text-secondary);
  font-size: var(--font-size-small);
}

.note.error {
  color: var(--danger);
}

.tag-cloud {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
  padding: 4px;
}

.tag {
  cursor: pointer;
}

.count {
  margin-left: 4px;
  color: var(--text-tertiary);
}

.tag-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  margin-bottom: 4px;
}

.back-icon {
  width: 14px;
  height: 14px;
}

.tag-name {
  color: var(--text);
  font-size: var(--font-size-small);
  font-weight: 600;
}

.docs {
  margin: 0;
  padding: 0;
  list-style: none;
}

.doc {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 2px 4px;
  width: 100%;
  padding: 5px 6px;
  border: 0;
  border-radius: var(--radius-sm);
  background: transparent;
  color: inherit;
  font: inherit;
  text-align: left;
  cursor: pointer;
}

.doc:hover,
.doc:focus-visible {
  background: var(--hover);
}

.doc-title {
  color: var(--text);
  font-size: var(--font-size-ui);
}

.doc-lock {
  width: 12px;
  height: 12px;
  color: var(--text-tertiary);
}

.doc-folder {
  flex-basis: 100%;
  overflow: hidden;
  color: var(--text-tertiary);
  font-size: var(--font-size-tiny);
  text-overflow: ellipsis;
  white-space: nowrap;
}
</style>
