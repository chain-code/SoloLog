<script setup lang="ts">
import { ElAlert, ElButton, ElDialog } from "element-plus";
import { computed, ref, watch } from "vue";
import DiffView from "../../components/DiffView.vue";
import { textPatch } from "../../components/textPatch.ts";
import { useDocStore } from "../../stores/doc.ts";

/**
 * E-6 保存冲突：文件在别处被改过。三个选择：查看差异、用我的版本覆盖、放弃我的修改；
 * 不选就关掉时这篇先不自动保存，工具栏的「有冲突」再打开这个窗口（docs/architecture.md 3.8 节）。
 * 差异由 jsdiff 生成、diff2html 并排显示。
 */
const docs = useDocStore();
const showDiff = ref(false);

const open = computed({
  get: () => docs.conflictOpen && docs.conflict !== null,
  set: (value) => {
    docs.conflictOpen = value;
  },
});

watch(open, (value) => {
  if (!value) {
    showDiff.value = false;
  }
});

const patch = computed(() =>
  showDiff.value && docs.conflict ? textPatch("文件里现在的版本", "我的版本", docs.conflict.body, docs.draft) : "",
);
</script>

<template>
  <ElDialog
    v-model="open"
    title="保存冲突"
    :width="showDiff ? '90vw' : '480px'"
    align-center
  >
    <ElAlert
      type="warning"
      title="这篇文章在外部被改过"
      description="可能是在 Typora 里改了，或者拉取了别处的修改。选一种处理方式；直接关掉窗口的话这篇先不自动保存，你的修改还在，点工具栏的「有冲突」再处理。"
      :closable="false"
      show-icon
    />
    <ElAlert
      v-if="docs.conflictError"
      class="conflict-error"
      type="error"
      :title="docs.conflictError"
      :closable="false"
      show-icon
    />
    <DiffView
      v-if="showDiff"
      class="conflict-diff"
      :patch="patch"
      layout="side-by-side"
      :labels="['文件里现在的版本', '我的版本']"
    />
    <template #footer>
      <ElButton
        class="toggle-diff"
        @click="showDiff = !showDiff"
      >
        {{ showDiff ? "收起差异" : "查看差异" }}
      </ElButton>
      <ElButton
        type="danger"
        :loading="docs.status === 'saving'"
        @click="docs.overwriteWithMine()"
      >
        用我的版本覆盖
      </ElButton>
      <ElButton
        type="primary"
        @click="docs.discardMine()"
      >
        放弃我的修改
      </ElButton>
    </template>
  </ElDialog>
</template>

<style scoped>
.conflict-error {
  margin-top: 12px;
}

/* 「查看差异」在左边，两个选择在右边 */
.toggle-diff {
  float: left;
}

.conflict-diff {
  max-height: 60vh;
  margin-top: 12px;
}
</style>
