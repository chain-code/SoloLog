<script setup lang="ts">
import type { PrivateCheckResult } from "@sololog/core/contract";
import { ElButton, ElTag } from "element-plus";
import { computed } from "vue";

/**
 * P-5 私有检查没通过：列出还在部署仓库里的私有文章和文件，分「这次构建生成的」「以前留下的」。
 * 只有以前留下的时，给「删除这些旧文件后重新发布」。
 */
const props = defineProps<{ check: PrivateCheckResult; busy: boolean }>();
const emit = defineEmits<{ deleteStale: [files: string[]] }>();

const hasFresh = computed(() => props.check.findings.some((finding) => finding.files.some((file) => file.fresh)));
/** 这次构建生成的里面，有的是因为文章在私有目录里（目录页私有，文章本身没设私有，Hugo 照样发布） */
const inPrivateSection = computed(() =>
  props.check.findings.some((finding) => finding.reason === "section" && finding.files.some((file) => file.fresh)),
);
const draftsBuilt = computed(() =>
  props.check.findings.some((finding) => finding.reason === "draft" && finding.files.some((file) => file.fresh)),
);
const staleFiles = computed(() => [
  ...new Set(props.check.findings.flatMap((finding) => finding.files.filter((file) => !file.fresh).map((file) => file.file))),
]);
</script>

<template>
  <section class="findings">
    <div
      v-for="finding in check.findings"
      :key="finding.source || finding.title"
      class="finding"
    >
      <div class="finding-title">
        <span class="title">{{ finding.title }}</span>
        <ElTag
          v-if="finding.reason === 'section'"
          size="small"
          type="info"
          disable-transitions
        >
          在私有目录里
        </ElTag>
        <span class="source">{{ finding.source }}</span>
      </div>
      <ul class="files">
        <li
          v-for="file in finding.files"
          :key="file.file"
        >
          <ElTag
            size="small"
            :type="file.fresh ? 'danger' : 'warning'"
            disable-transitions
          >
            {{ file.fresh ? "这次构建生成的" : "以前留下的" }}
          </ElTag>
          <span class="kind">{{ file.type === "search" ? "搜索数据" : "页面" }}</span>
          <code class="file">{{ file.file }}</code>
        </li>
      </ul>
    </div>

    <template v-if="hasFresh">
      <p
        v-if="inPrivateSection"
        class="hint"
      >
        标了「在私有目录里」的文章：目录页是私有的，但文章本身没设私有，Hugo 照样会发布它们。请把这些文章也设为私有（或者移出这个目录），再重新发布。
      </p>
      <p
        v-if="draftsBuilt"
        class="hint"
      >
        这次构建生成了私有文章的页面：Hugo 配置里可能开了构建草稿（buildDrafts），请先检查 Hugo 配置，再重新发布。
      </p>
    </template>
    <template v-else>
      <p class="hint">
        这些是文章以前公开时发布出去的旧文件：Hugo 构建时不删旧文件，它们一直留在部署仓库里。
      </p>
      <p class="hint">
        部署仓库是公开的：删掉以后，这些文件仍然在部署仓库的 git 历史里。
      </p>
      <ElButton
        type="danger"
        :loading="busy"
        @click="emit('deleteStale', staleFiles)"
      >
        删除这些旧文件后重新发布
      </ElButton>
    </template>
  </section>
</template>

<style scoped>
.findings {
  margin: 10px 0 14px;
}

.finding {
  padding: 8px 12px;
  border-radius: var(--radius-group);
  background: var(--group-bg);
  box-shadow: var(--shadow-group);
}

.finding + .finding {
  margin-top: 6px;
}

.finding-title {
  display: flex;
  align-items: baseline;
  gap: 8px;
}

.title {
  font-weight: 600;
}

.source {
  overflow: hidden;
  color: var(--text-secondary);
  font-size: var(--font-size-tiny);
  text-overflow: ellipsis;
  white-space: nowrap;
}

.files {
  margin: 4px 0 0;
  padding: 0;
  list-style: none;
}

.files li {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 2px 0;
  font-size: var(--font-size-small);
}

.kind {
  flex: none;
  color: var(--text-secondary);
}

.file {
  overflow: hidden;
  font-family: var(--font-mono);
  font-size: var(--font-size-tiny);
  text-overflow: ellipsis;
  white-space: nowrap;
  user-select: text;
}

.hint {
  margin: 8px 0;
  color: var(--text-secondary);
  font-size: var(--font-size-small);
}
</style>
