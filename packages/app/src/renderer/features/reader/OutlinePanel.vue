<script setup lang="ts">
import { ElAnchor, ElAnchorLink } from "element-plus";
import { ref } from "vue";
import { CONTENT_SCROLLER } from "../../shell/layout.ts";
import { anchorHref, useOutlineStore } from "../../stores/outline.ts";

/**
 * R-3 大纲：ElAnchor 负责点了平滑滚过去、随滚动高亮当前所在的标题（滚动的是正文区）。
 * 点击时只把锚点交出去记进地址（R-9）。正文里标题的 id 由 readerPlugin.ts 加上（anchorHref 带同样的前缀）。
 * 第几层由 stores/outline.ts 算好，这里按层缩进、画参考线（architecture.md 1.7 节）。
 */
const emit = defineEmits<{ select: [id: string] }>();
const outline = useOutlineStore();
const root = ref<HTMLElement | null>(null);

function onClick(event: MouseEvent, href?: string): void {
  // 不让 <a href="#…"> 改掉 hash 路由
  event.preventDefault();
  const item = outline.items.find((entry) => anchorHref(entry.id) === href);
  if (item) {
    emit("select", item.id);
  }
}

/**
 * 高亮换了：ElAnchor 只滚正文，那一项在大纲栏里看不见时由这里把它滚出来。只滚大纲栏这一层（container），
 * 不然窄窗口的抽屉滑进来时，外面的遮罩（overflow: hidden 也会被脚本滚动）会被横着滚，抽屉跳一下
 */
function onChange(href: string): void {
  const links = Array.from(root.value?.querySelectorAll<HTMLElement>(".el-anchor__link") ?? []);
  links
    .find((link) => link.getAttribute("href") === href)
    ?.scrollIntoView({ block: "nearest", container: "nearest", behavior: "smooth" });
}
</script>

<template>
  <div
    ref="root"
    class="outline"
  >
    <ElAnchor
      v-if="outline.items.length > 0"
      class="outline-anchor"
      :container="CONTENT_SCROLLER"
      :offset="12"
      :bound="24"
      :marker="false"
      select-scroll-top
      @click="onClick"
      @change="onChange"
    >
      <ElAnchorLink
        v-for="item in outline.items"
        :key="item.id"
        :class="`depth-${item.depth}`"
        :href="anchorHref(item.id)"
      >
        <span
          class="outline-text"
          :title="item.text"
        >{{ item.text }}</span>
      </ElAnchorLink>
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

/* 每一项最多两行，再长省略（全文在 title 里）；当前的是蓝字浅蓝底 */
.outline-anchor {
  --el-anchor-font-size: var(--font-size-small);
  --el-anchor-line-height: 18px;
  --el-anchor-color: var(--text-secondary);
  --el-anchor-active-color: var(--accent-text);
  --el-anchor-padding-indent: 0;
  background: transparent;
}

.outline-anchor :deep(.el-anchor__list .el-anchor__item a) {
  display: block;
  padding: 3px 8px;
  border-radius: var(--radius);
  white-space: normal;
}

.outline-text {
  display: -webkit-box;
  overflow: hidden;
  -webkit-box-orient: vertical;
  -webkit-line-clamp: 2;
  overflow-wrap: anywhere;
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

/* 层级（R-3）：第 1 层字大一号、加粗，第 2 层主要色，第 3 层次要色（.outline-anchor 上的默认色） */
.depth-1 :deep(.el-anchor__link) {
  color: var(--text);
  font-size: var(--font-size-ui);
  font-weight: 600;
}

.depth-2 :deep(.el-anchor__link) {
  color: var(--text);
}

/*
 * 每深一层缩进 12px。参考线由每一项自己画：第几层画几减一条，对着上一层文字的开头（往左 2px），
 * 一项接一项连起来就是同一节；当前项旁边那一段（上一层的那条）用强调色
 */
.depth-2,
.depth-3 {
  --near-guide: var(--guide);
  --near-guide-width: 1px;
  background-repeat: no-repeat;
}

.depth-2 {
  padding-left: 12px;
  background-image: linear-gradient(var(--near-guide), var(--near-guide));
  background-position: 6px 0;
  background-size: var(--near-guide-width) 100%;
}

.depth-3 {
  padding-left: 24px;
  background-image: linear-gradient(var(--guide), var(--guide)), linear-gradient(var(--near-guide), var(--near-guide));
  background-position:
    6px 0,
    18px 0;
  background-size:
    1px 100%,
    var(--near-guide-width) 100%;
}

.outline-anchor :deep(.el-anchor__item:has(> .is-active)) {
  --near-guide: var(--accent);
  --near-guide-width: 2px;
}
</style>
