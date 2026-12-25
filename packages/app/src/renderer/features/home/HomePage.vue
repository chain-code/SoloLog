<script setup lang="ts">
import { LIBRARIES } from "@sololog/core/contract";
import { ElButton, ElTooltip } from "element-plus";
import { ChevronRight, FileText, Inbox, Search } from "lucide-vue-next";
import { useResourcesStore } from "../../stores/resources.ts";
import { firstResource } from "../../stores/treeUtils.ts";
import { resourceType, resourceLabels } from "../../stores/resourceUtils.ts";
import { computed } from "vue";
import { keysOf, runCommand } from "../../shell/commands.ts";
import { LIBRARY_ICONS, useNavigation } from "../../shell/navigation.ts";
import { useVaultStore } from "../../stores/vault.ts";
import { draftLabel, useWorkspaceStore } from "../../stores/workspace.ts";

const vault = useVaultStore();
const workspace = useWorkspaceStore();
const recent = computed(() => workspace.list.drafts[0]);
const resources = useResourcesStore();
const suggestions = computed(() => LIBRARIES.slice(1).flatMap(item => {
  const entry = firstResource(resources.items.filter(row => row.type === resourceType(item.key)));
  return entry ? [{ entry, icon: item.icon }] : [];
}));
const nav = useNavigation();
// WS-05：每个有内容的库取第一条。旧文库只有文章，不把同名文章目录当成待办。
const recommendation = computed(() => vault.treeError ? undefined : vault.articles[0]);
</script>

<template>
  <section class="sb-home">
    <h1>我的资料</h1>
    <p>文章、开源项目、工具和可复用的经验。</p>
    <ElButton
      class="sb-search"
      text
      aria-label="全局搜索"
      @click="runCommand('search.global')"
    >
      <Search :size="19" />搜索六库名称和说明
      <kbd>{{ keysOf('search.global') }}</kbd>
    </ElButton>
    <h2>资源库</h2>
    <div class="sb-cards">
      <ElTooltip
        v-for="item in LIBRARIES"
        :key="item.key"
        :content="item.description"
        :trigger="['hover', 'focus']"
        :show-after="400"
      >
        <ElButton
          class="sb-card"
          text
          :data-library="item.key"
          @click="nav.openPage(item.key)"
        >
          <span class="sb-badge">
            <component
              :is="LIBRARY_ICONS[item.icon]"
              :size="21"
            />
          </span>
          <span class="sb-caption">
            <b>{{ item.title }}</b>
            <small>{{ item.kind }}</small>
          </span>
          <ChevronRight :size="15" />
        </ElButton>
      </ElTooltip>
    </div>
    <template v-if="recent">
      <h2>继续整理</h2>
      <ElButton
        class="sb-recommend"
        text
        @click="nav.openDraft(recent.id)"
      >
        <Inbox :size="18" />
        <b>{{ draftLabel(recent) }}</b>
        <small>收集箱 · {{ resourceLabels[recent.type] }}</small>
        <ChevronRight :size="15" />
      </ElButton>
    </template>
    <template v-if="recommendation || suggestions.length">
      <h2>推荐资料</h2>
      <ElButton
        v-if="recommendation"
        class="sb-recommend"
        text
        @click="nav.openDoc(recommendation.path)"
      >
        <FileText :size="18" />
        <b>{{ recommendation.title }}</b>
        <small>{{ recommendation.folder || vault.vaultName }}</small>
        <ChevronRight :size="15" />
      </ElButton>
      <ElButton
        v-for="{ entry, icon } in suggestions"
        :key="entry.type"
        class="sb-recommend"
        text
        @click="nav.openResource(entry)"
      >
        <component
          :is="LIBRARY_ICONS[icon]"
          :size="18"
        />
        <b>{{ entry.title }}</b>
        <small>{{ entry.folder || resourceLabels[entry.type] }}</small>
        <ChevronRight :size="15" />
      </ElButton>
    </template>
  </section>
</template>

<style scoped>
.sb-home {
  background: url("/sky.svg") no-repeat right 5% top 30px / 30% auto;
}
</style>
