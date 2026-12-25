<script setup lang="ts">
import { ElButton, ElButtonGroup, ElDropdown, ElDropdownItem, ElDropdownMenu } from "element-plus";
import { ChevronDown, RefreshCw } from "lucide-vue-next";
import { computed } from "vue";
import { useRoute } from "vue-router";
import { useResourcesStore } from "../stores/resources.ts";
import { resourceType } from "../stores/resourceUtils.ts";
import { useNavigation } from "./navigation.ts";
import { refreshItems, refreshing, requested } from "./resourceActions.ts";

const nav = useNavigation();
const catalog = useResourcesStore();
const route = useRoute();
const type = computed(() => resourceType(nav.library.value!.key));
const name = computed(() => type.value==="bookmark" ? "收藏" : nav.library.value?.title);
const selected = computed(() => type.value==="article" ? nav.currentPath.value : catalog.detail?.id);
const folder = computed(() => type.value==="article"
  ? nav.currentPath.value.split("/").slice(0,-1).join("/")
  : catalog.detail?.folder || String(route.query.folder ?? ""));
const missing = computed(() => refreshItems(catalog.items,type.value,{scope:"missing"}).length);
const hints = {
  article:"重读文章和目录，更新搜索索引",
  bookmark:"更新仓库统计，检查网页与 PDF 链接。保留简介和备注",
  tool:"核对网址和原件的大小、校验值。不执行工具，不改用途",
  skill:"核对技能入口、说明和配套文件",
  agent:"核对角色、权限声明和引用的资源",
  workflow:"核对步骤、输入输出和执行者",
};
</script>

<template>
  <ElButtonGroup class="library-refresh">
    <ElButton
      :title="hints[type]"
      :disabled="refreshing"
      :icon="RefreshCw"
      @click="requested = {scope:'all'}"
    >
      刷新{{ name }}
    </ElButton>
    <ElDropdown
      trigger="click"
      placement="bottom-end"
      :disabled="refreshing"
    >
      <ElButton
        :disabled="refreshing"
        aria-label="刷新范围"
        :icon="ChevronDown"
      />
      <template #dropdown>
        <ElDropdownMenu>
          <ElDropdownItem @click="requested = {scope:'all'}">
            刷新全部{{ name }}
          </ElDropdownItem>
          <ElDropdownItem
            v-if="type==='bookmark'"
            :disabled="!missing"
            @click="requested = {scope:'missing'}"
          >
            只补缺失的仓库数据 · {{ missing }}
          </ElDropdownItem>
          <ElDropdownItem
            v-if="folder"
            @click="requested = {scope:'folder',folder}"
          >
            只刷新「{{ folder.split('/').at(-1) }}」
          </ElDropdownItem>
          <ElDropdownItem
            v-if="selected"
            @click="requested = {scope:'one',id:selected}"
          >
            只刷新当前条目
          </ElDropdownItem>
          <div class="scope-info">
            {{ hints[type] }}。刷新不调用 AI，不拉取 Git。
          </div>
        </ElDropdownMenu>
      </template>
    </ElDropdown>
  </ElButtonGroup>
</template>

<style scoped>
.library-refresh { display:inline-flex; flex:none; white-space:nowrap; align-items:center; }
.library-refresh :deep(.el-dropdown .el-button) { border-radius: 0 var(--radius) var(--radius) 0; padding: 0 8px; margin-left:-1px; }
.scope-info { width:248px; margin:6px 12px; padding-top:8px; border-top:1px solid var(--border); color:var(--text-secondary); line-height:1.6; font-size:var(--font-size-small); }
</style>
