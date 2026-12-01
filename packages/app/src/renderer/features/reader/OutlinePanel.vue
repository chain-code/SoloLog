<script setup lang="ts">
import { ElAnchor, ElAnchorLink } from "element-plus";
import { CONTENT_SCROLLER } from "../../shell/layout.ts";
import { anchorHref, useOutlineStore } from "../../stores/outline.ts";

/**
 * R-3 大纲：ElAnchor 负责点了平滑滚过去、随滚动高亮当前所在的标题（滚动的是正文区）。
 * 点击时只把锚点交出去记进地址（R-9）。正文里标题的 id 由 readerPlugin.ts 加上（anchorHref 带同样的前缀）。
 */
const emit = defineEmits<{ select: [id: string] }>();
const outline = useOutlineStore();

function onClick(event: MouseEvent, href?: string): void {
  // 不让 <a href="#…"> 改掉 hash 路由
  event.preventDefault();
  const item = outline.items.find((entry) => anchorHref(entry.id) === href);
  if (item) {
    emit("select", item.id);
  }
}
</script>

<template>
  <div class="outline">
    <ElAnchor
      v-if="outline.items.length > 0"
      class="outline-anchor"
      :container="CONTENT_SCROLLER"
      :offset="12"
      :bound="24"
      :marker="false"
      select-scroll-top
      @click="onClick"
    >
      <ElAnchorLink
        v-for="item in outline.items"
        :key="item.id"
        :class="`lv-${item.level}`"
        :href="anchorHref(item.id)"
        :title="item.text"
      />
    </ElAnchor>
    <p
      v-else
      class="empty"
    >
      当前文章没有标题
    </p>
  </div>
</template>

<style scoped>
.empty {
  margin: 24px 0;
  color: var(--text-secondary);
  font-size: var(--font-size-small);
  text-align: center;
}

/* 每一项一行，放不下省略；当前的是蓝字浅蓝底 */
.outline-anchor {
  --el-anchor-font-size: var(--font-size-small);
  --el-anchor-color: var(--text-secondary);
  --el-anchor-active-color: var(--accent-text);
  --el-anchor-padding-indent: 0;
  background: transparent;
}

.outline-anchor :deep(.el-anchor__list .el-anchor__item a) {
  display: block;
  padding: 3px 8px;
  border-radius: var(--radius);
}

.outline-anchor :deep(.el-anchor__link:hover) {
  background: var(--hover);
  color: var(--text);
}

.outline-anchor :deep(.el-anchor__link.is-active) {
  background: var(--accent-soft);
  color: var(--accent-text);
  font-weight: 600;
}

.lv-3 :deep(a.el-anchor__link) {
  padding-left: 22px;
}

.lv-4 :deep(a.el-anchor__link) {
  padding-left: 36px;
}
</style>
