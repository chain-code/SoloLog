<script setup lang="ts">
import type { DocLinks, DocRef } from "@sololog/core/contract";
import { Lock } from "lucide-vue-next";
import { ref, watch } from "vue";
import { api, messageOf } from "../../api/index.ts";
import { useSearchStore } from "../../stores/search.ts";
import { ancestorTitles } from "../../stores/treeUtils.ts";
import { useVaultStore } from "../../stores/vault.ts";
import { useOpenAtSection } from "../../shell/openAtSection.ts";

/** 链接（S-4）：正文里链到当前文章的其他文章，以及当前文章链到的文章；点一项打开 */
const props = defineProps<{ path: string }>();
const search = useSearchStore();
const vault = useVaultStore();
const openAtSection = useOpenAtSection();

const links = ref<DocLinks>({ incoming: [], outgoing: [] });
const error = ref("");

async function load(): Promise<void> {
  if (!props.path) {
    links.value = { incoming: [], outgoing: [] };
    return;
  }
  try {
    links.value = await api.meta.links.query({ path: props.path });
    error.value = "";
  } catch (failure) {
    error.value = messageOf(failure, "读取链接失败");
  }
}

watch(() => [props.path, search.revision], load, { immediate: true });
// 索引重新建了（换了内容仓库）：旧的链接不再显示
watch(
  () => search.status.ready,
  (ready) => {
    if (!ready) {
      links.value = { incoming: [], outgoing: [] };
    }
  },
);

const groups: Array<{ key: keyof DocLinks; title: string; empty: string }> = [
  { key: "incoming", title: "链到这篇的", empty: "还没有文章链到这篇" },
  { key: "outgoing", title: "这篇链到的", empty: "正文里没有链到别的文章" },
];

function folder(doc: DocRef): string {
  return ancestorTitles(vault.tree, doc.path).join(" / ");
}
</script>

<template>
  <div class="links-panel">
    <p
      v-if="error"
      class="note error"
    >
      {{ error }}
    </p>
    <section
      v-for="group in groups"
      :key="group.key"
      class="group"
    >
      <h3 class="group-title">
        {{ group.title }}<span class="count">{{ links[group.key].length }}</span>
      </h3>
      <p
        v-if="links[group.key].length === 0"
        class="note"
      >
        {{ group.empty }}
      </p>
      <button
        v-for="doc in links[group.key]"
        :key="doc.path"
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
        <span
          v-if="folder(doc)"
          class="doc-folder"
        >{{ folder(doc) }}</span>
      </button>
    </section>
  </div>
</template>

<style scoped>
.links-panel {
  padding: 0 4px;
}

.group + .group {
  margin-top: 14px;
}

.group-title {
  margin: 0 0 4px;
  padding: 0 4px;
  color: var(--text-secondary);
  font-size: var(--font-size-tiny);
  font-weight: 600;
}

.count {
  margin-left: 6px;
  color: var(--text-tertiary);
  font-weight: 400;
}

.note {
  margin: 2px 4px;
  color: var(--text-tertiary);
  font-size: var(--font-size-small);
}

.note.error {
  color: var(--danger);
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
  font-size: var(--font-size-small);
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
