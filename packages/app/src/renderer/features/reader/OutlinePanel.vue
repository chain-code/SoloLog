<script setup lang="ts">
import { ElAnchor, ElAnchorLink, ElEmpty } from "element-plus";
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
    <ElEmpty
      v-else
      description="当前文章没有标题"
      :image-size="48"
    />
  </div>
</template>

<style scoped>
.outline-anchor {
  --el-anchor-font-size: var(--font-size-small);
  --el-anchor-color: var(--text-secondary);
  --el-anchor-active-color: var(--accent);
  background: transparent;
}

.outline-anchor :deep(.el-anchor__link) {
  line-height: 1.4;
  white-space: normal;
}

.lv-3 {
  padding-left: 12px;
}

.lv-4 {
  padding-left: 24px;
}
</style>
