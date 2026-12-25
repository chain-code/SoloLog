<script lang="ts">
import { BookMarked, BookOpen, Boxes, Code, FileText, Globe, HardDrive, Layers, Library, PencilRuler, Video } from "lucide-vue-next";
import { resourceCard, type ResourceSummary } from "@sololog/core/contract";

export const cardIcons = { BookMarked, BookOpen, Boxes, Code, FileText, Globe, HardDrive, Layers, Library, PencilRuler, Video };

export function cardRow(item: ResourceSummary) {
  const mark = item.bookmark;
  const repository = !!mark && mark.kind !== "link";
  const url = mark?.url || item.tool?.url;
  const stars = repository && mark.fetchedAt ? mark.stars : undefined;
  const card = resourceCard({
    type:mark ? "bookmark" : "tool", title:item.title, url, repository, stars, platform:item.tool?.platform,
  });
  const source = item.tool?.kind === "file" ? item.fileNames.find(path => path !== "tool.yaml") : undefined;
  return { item, url, card, repository, source:source || card.source, title:item.title, added:item.added,
    stars, pushedAt:mark?.pushedAt, summary:mark?.description || item.tool?.purpose || item.description };
}
</script>

<script setup lang="ts">
import { BOOKMARK_SORT, TOOL_SORT, bookmarkOrder } from "@sololog/core/contract";
import { ElButton, ElOption, ElSelect } from "element-plus";
import { ArrowUpRight, Clock3, Ellipsis, Folder, LockKeyhole, Star } from "lucide-vue-next";
import { computed } from "vue";
import { useRoute } from "vue-router";
import { openResourceLink } from "../../shell/useLibraryPages.ts";
import { useNavigation } from "../../shell/navigation.ts";
import { checkedState, dragResource, endResourceDrag, movedId, resourceMenu } from "../../shell/resourceActions.ts";
import { useResourcesStore } from "../../stores/resources.ts";
import { inFolder } from "../../stores/resourceUtils.ts";

const catalog = useResourcesStore();
const nav = useNavigation();
const route = useRoute();
const tools = computed(() => route.name === "tools");
const folder = computed(() => typeof route.query.folder === "string" ? route.query.folder : "");
const rows = computed(() => catalog.items
  .filter(item => item.type === (tools.value ? "tool" : "bookmark") && inFolder(item.folder, folder.value))
  .map(cardRow)
  .sort((a,b) => bookmarkOrder(catalog.reading.order, a, b)));
const repos = computed(() => rows.value.filter(row => row.repository).length);

</script>

<template>
  <section class="sb-gallery">
    <header>
      <h1>{{ folder.split("/").at(-1) || (tools ? "全部工具" : "全部收藏") }}</h1>
      <span class="sb-card-total">{{ rows.length }}</span>
      <small v-if="!tools && !folder">{{ repos }} 个仓库 · {{ rows.length - repos }} 个阅读链接</small>
      <ElSelect
        v-model="catalog.reading.order"
        :aria-label="tools ? '工具排序' : '收藏排序'"
      >
        <ElOption
          v-for="option in tools ? TOOL_SORT : BOOKMARK_SORT"
          :key="option.key"
          :value="option.key"
          :label="option.title"
        />
      </ElSelect>
      <slot />
    </header>
    <div class="sb-bookmarks">
      <article
        v-for="row in rows"
        :key="row.item.id"
        :data-id="row.item.id"
        class="sb-bookmark"
        :class="{ moved: movedId === row.item.id }"
        draggable="true"
        @dragstart="dragResource($event,row.item)"
        @dragend="endResourceDrag"
        @contextmenu.prevent="resourceMenu($event,row.item)"
        @click="nav.openResource(row.item)"
      >
        <div class="sb-card-head">
          <span
            class="sb-card-icon"
            :class="row.card.tone"
          >
            <component
              :is="cardIcons[row.card.icon]"
              :size="23"
            />
          </span>
          <div>
            <ElButton
              class="sb-bookmark-title"
              :title="row.title"
              text
            >
              {{ row.title }}
            </ElButton>
            <span
              class="sb-card-source"
              :title="row.url || row.source"
            >{{ row.source }}</span>
          </div>
          <ElButton
            v-if="row.url"
            class="sb-bookmark-link"
            :icon="ArrowUpRight"
            text
            :title="row.url"
            aria-label="打开原链接"
            @click.stop="openResourceLink(row.url)"
          />
          <HardDrive
            v-else
            :size="17"
          />
        </div>
        <p>{{ row.summary || "暂无简介" }}</p>
        <div class="sb-card-kind">
          <span>{{ row.card.kind }}</span>
          <LockKeyhole
            v-if="row.item.private || row.item.inherited"
            :size="13"
            aria-label="私有"
          />
          <span
            v-if="checkedState.get(row.item.id) === 'error' || row.item.missing.length"
            class="bad"
          >未能核验</span>
          <ElButton
            text
            :icon="Ellipsis"
            aria-label="更多操作"
            @click.stop="resourceMenu($event,row.item)"
          />
        </div>
        <div class="sb-bookmark-meta">
          <span :title="row.item.folder">
            <Folder :size="14" />
            {{ row.item.folder.split('/').at(-1) || "未分类" }}
          </span>
          <template v-if="row.repository">
            <span
              v-if="row.card.stars"
              class="sb-card-stars"
              :title="row.stars + ' Star'"
            >
              <Star :size="14" />
              {{ row.card.stars }}
            </span>
            <span
              v-else
              title="未取得仓库数据，可在页首刷新收藏"
            ><Clock3 :size="13" />待补全</span>
            <span
              v-if="row.item.bookmark?.language"
              class="sb-card-lang"
            >{{ row.item.bookmark.language }}</span>
          </template>
          <span v-else-if="checkedState.get(row.item.id) === 'ok'">已检查</span>
          <span v-else>{{ row.item.fileSize !== undefined ? row.item.fileSize.toLocaleString() + " B" : row.card.foot }}</span>
        </div>
      </article>
    </div>
    <p v-if="!rows.length">
      暂无{{ tools ? "工具" : "收藏" }}。点击目录旁的「＋」添加。
    </p>
  </section>
</template>

<style scoped>
header .el-select { width:120px; margin-left:auto; }
.sb-bookmark { cursor:pointer; }
.sb-bookmark.moved { border-color:var(--accent); box-shadow:var(--focus-ring); }
.sb-card-kind .el-button { margin-left:auto; padding:4px; height:24px; opacity:0; }
.sb-bookmark:is(:hover,:focus-within) .sb-card-kind .el-button { opacity:1; }
.sb-bookmark .el-button.is-text { background:none; }
.bad { color:var(--danger-text); }
</style>
