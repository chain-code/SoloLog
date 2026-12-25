<script setup lang="ts">
import { needsUploadConfirmation, type ChangeEntry, type FileDiff, type UploadApproval, type UploadReview } from "@sololog/core/contract";
import { ElAlert, ElButton, ElCheckbox, ElDialog, ElRadio, ElRadioGroup, ElSkeleton, ElTag } from "element-plus";
import { computed, ref, watch } from "vue";
import { api, messageOf } from "../../api/index.ts";
import DiffView from "../../components/DiffView.vue";
import { textPatch } from "../../components/textPatch.ts";
import { useDocStore } from "../../stores/doc.ts";
import { useWorkspaceStore } from "../../stores/workspace.ts";

/**
 * P-3 未上传的改动：内容仓库里还没提交的文件，新增、修改、删除、改名各有标记；点一个看差异（新增的显示全文）。
 * reloadKey 变了就重新读（上传结束后）。外部工具、AI 改了什么也在这里看（M-5）。
 */
const props = defineProps<{ reloadKey: string }>();

const KINDS: Record<ChangeEntry["kind"], { label: string; type: "success" | "warning" | "danger" | "info" }> = {
  added: { label: "新增", type: "success" },
  modified: { label: "修改", type: "warning" },
  deleted: { label: "删除", type: "danger" },
  renamed: { label: "改名", type: "info" },
  conflicted: { label: "冲突", type: "danger" },
};

const view = ref<UploadReview | null>(null);
const loading = ref(false);
const error = ref("");
const access = ref<UploadApproval["access"]>();
const confirmedWarnings = ref(false);
const needsConfirmation = computed(() => view.value && needsUploadConfirmation(view.value, access.value));
const approval = computed<UploadApproval | undefined>(() => {
  if (loading.value || !access.value || !view.value?.token || view.value.problems.length) return;
  if (needsConfirmation.value && !confirmedWarnings.value) return;
  return { token: view.value.token, access: access.value, confirmedWarnings: confirmedWarnings.value };
});
watch(access, () => { confirmedWarnings.value = false; });
defineExpose({ approval });

async function load(): Promise<void> {
  loading.value = true;
  access.value = undefined;
  confirmedWarnings.value = false;
  view.value = null;
  try {
    if (!await useWorkspaceStore().flush() || !await useDocStore().flushBeforeLeave()) {
      error.value = "请先保存编辑内容，再刷新上传清单";
      return;
    }
    view.value = await api.git.changes.query();
    error.value = "";
  } catch (failure) {
    view.value = null;
    error.value = messageOf(failure, "读取未上传的改动失败");
  } finally {
    loading.value = false;
  }
}

watch(() => props.reloadKey, load, { immediate: true });

const diffOpen = ref(false);
const diffTitle = ref("");
const diff = ref<FileDiff | null>(null);
const diffError = ref("");

async function showDiff(entry: ChangeEntry): Promise<void> {
  diffOpen.value = true;
  diffTitle.value = entry.from ? `${entry.from} → ${entry.path}` : entry.path;
  diff.value = null;
  diffError.value = "";
  try {
    diff.value = await api.git.diff.query({ path: entry.path, scope: entry.scope ?? "worktree" });
  } catch (failure) {
    diffError.value = messageOf(failure, "读取差异失败");
  }
}

/** 已跟踪的文件直接用 git diff 的补丁；新增的用全文生成一份「全是新增」的补丁，好用同一个视图显示 */
const patch = computed(() => {
  const current = diff.value;
  if (!current) {
    return "";
  }
  if (current.patch !== undefined) {
    return current.patch;
  }
  return current.content !== undefined ? textPatch("/dev/null", current.path, "", current.content) : "";
});
</script>

<template>
  <section class="changes">
    <p
      v-if="view?.remote"
      class="note target"
    >
      {{ view.branch }} → {{ view.remote }} · {{ view.destination }}
    </p>
    <header class="changes-head">
      <span class="changes-title">
        未上传的改动<template v-if="view">（{{ view.entries.length }} 个）</template>
      </span>
      <ElButton
        text
        size="small"
        :loading="loading"
        @click="load"
      >
        刷新
      </ElButton>
    </header>
    <ElSkeleton
      v-if="loading && !view && !error"
      :rows="2"
      animated
    />
    <p
      v-else-if="error"
      class="note error"
    >
      {{ error }}
    </p>
    <p
      v-else-if="view && view.entries.length === 0"
      class="note"
    >
      没有未上传的改动
    </p>
    <ul
      v-else-if="view"
      class="entries"
    >
      <li
        v-for="entry in view.entries"
        :key="entry.scope + ':' + entry.path"
      >
        <button
          type="button"
          class="entry"
          @click="showDiff(entry)"
        >
          <ElTag
            size="small"
            :type="KINDS[entry.kind].type"
            disable-transitions
          >
            {{ KINDS[entry.kind].label }}
          </ElTag>
          <span class="path">{{ entry.from ? `${entry.from} → ${entry.path}` : entry.path }}</span>
          <span class="scope">{{ entry.scope === 'index' ? '已暂存' : '工作区' }}</span>
        </button>
      </li>
    </ul>
    <p
      v-if="view && view.ahead > 0"
      class="note"
    >
      另有 {{ view.ahead }} 个提交还没推送，上传时一起推送
    </p>
    <div
      v-if="view?.pending.length"
      class="pending"
    >
      <details
        v-for="item in view.pending"
        :key="item.commit"
      >
        <summary>{{ item.commit.slice(0, 12) }} · {{ item.paths.length }} 个文件</summary>
        <p
          v-for="file in item.paths"
          :key="file"
          class="note"
        >
          {{ file }}
        </p>
      </details>
    </div>
    <p
      v-if="view?.problems.length"
      class="note error"
    >
      {{ view.problems.join("、") }}
    </p>
    <template v-else-if="view?.token">
      <p class="note">
        请核实本次地址、分支与待推范围。无法确认时请停止上传。
      </p>
      <ElRadioGroup
        v-model="access"
        aria-label="源仓库访问范围"
      >
        <ElRadio value="private">
          已核实仅本人或授权人员可访问
        </ElRadio>
        <ElRadio value="public">
          已核实为公开仓库
        </ElRadio>
      </ElRadioGroup>
      <p
        v-if="access === 'public'"
        class="note"
      >
        任何人都能从公开 Git 仓库读取私有文章及其提交历史。文章的私有标记只限制 Hugo 发布。
      </p>
      <p
        v-if="access === 'public' && view.sensitive.length"
        class="note error"
      >
        以下资料和历史可能包含私有内容，上传后将公开。{{ view.sensitive.join("、") }}
      </p>
      <div
        v-if="view.credentials.length"
        class="pending"
      >
        <p class="note error">
          发现疑似凭据，上传后仓库访问者可读取相关内容。请先核对以下位置。
        </p>
        <p
          v-for="item in view.credentials"
          :key="item"
          class="note"
        >
          {{ item }}
        </p>
      </div>
      <ElCheckbox
        v-if="needsConfirmation"
        v-model="confirmedWarnings"
        :disabled="!access"
      >
        我已核对以上提示，确认继续上传
      </ElCheckbox>
    </template>
  </section>

  <ElDialog
    v-model="diffOpen"
    :title="diffTitle"
    width="80vw"
    append-to-body
    align-center
  >
    <ElAlert
      v-if="diffError"
      type="error"
      :title="diffError"
      :closable="false"
      show-icon
    />
    <ElSkeleton
      v-else-if="!diff"
      :rows="6"
      animated
    />
    <section
      v-else-if="diff.binary"
      class="note"
    >
      二进制只比较版本、大小和 SHA-256。上传会包含文件本体。
      <p
        v-for="(record, i) in [diff.before, diff.after]"
        :key="i"
        class="target"
      >
        {{ i ? "变更后" : "变更前" }} · {{ record ? record.version + ' · ' + record.size + ' 字节 · ' + record.digest : '无文件' }}
      </p>
    </section>
    <p
      v-else-if="diff.tooLarge"
      class="note"
    >
      改动太大，不显示差异
    </p>
    <p
      v-else-if="!patch"
      class="note"
    >
      没有可以显示的差异
    </p>
    <DiffView
      v-else
      class="diff"
      :patch="patch"
    />
  </ElDialog>
</template>

<style scoped>
.changes {
  margin-bottom: 12px;
  max-height: 39vh;
  overflow: auto;
}

.target, .note.error, .pending {
  overflow-wrap: anywhere;
  user-select: text;
}

.pending, .scope {
  color: var(--text-secondary);
  font-size: var(--font-size-small);
}

.pending summary {
  cursor: pointer;
}

.scope {
  flex: none;
  margin-left: auto;
}

.changes-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  margin: 0 2px 4px;
}

.changes-title {
  color: var(--text-secondary);
  font-size: var(--font-size-small);
  font-weight: 600;
}

.note {
  margin: 6px 2px;
  color: var(--text-secondary);
  font-size: var(--font-size-small);
}

.note.error {
  color: var(--danger-text);
}

.entries {
  max-height: 168px;
  margin: 0;
  overflow-y: auto;
  padding: 4px;
  border-radius: var(--radius-group);
  background: var(--group-bg);
  box-shadow: var(--shadow-group);
  list-style: none;
}

.entry {
  display: flex;
  align-items: center;
  gap: 8px;
  width: 100%;
  padding: 4px 8px;
  border: 0;
  border-radius: var(--radius);
  background: transparent;
  color: var(--text);
  font: inherit;
  font-size: var(--font-size-small);
  text-align: left;
}

.entry:hover,
.entry:focus-visible {
  background: var(--fill);
}

.path {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.diff {
  max-height: 70vh;
}
</style>
