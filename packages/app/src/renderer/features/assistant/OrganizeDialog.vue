<script setup lang="ts">
import type { DocPropsPatch, OrganizeSuggestion, TreeNode } from "@sololog/core/contract";
import { ElAlert, ElButton, ElCheckbox, ElDialog, ElTag } from "element-plus";
import { LoaderCircle } from "lucide-vue-next";
import { computed, reactive, ref, watch } from "vue";
import { api, errorCode, messageOf } from "../../api/index.ts";
import { useDocStore } from "../../stores/doc.ts";
import { useUiStore } from "../../stores/ui.ts";
import { useLibraryActions } from "../../shell/useLibraryActions.ts";

/**
 * 整理建议（A-5）：为这篇文章建议标题、标签、摘要和目录；四项各列现在的值和建议的值，逐项勾选，「应用」后
 * 标题、标签、摘要按 E-7 写入（只动这几个字段），目录按 L-9 移动。不勾的不动。建议的目录不是已有的目录时那一项不能勾。
 */
const docPath = defineModel<string | null>("docPath", { required: true });

const docs = useDocStore();
const ui = useUiStore();
const library = useLibraryActions({ move: ref(null), sectionProps: ref(null) });

const loading = ref(false);
const applying = ref(false);
const error = ref("");
const failedCode = ref<string | undefined>(undefined);
const suggestion = ref<OrganizeSuggestion | null>(null);
const picked = reactive({ title: false, tags: false, description: false, section: false });
/** 这次是哪一篇：窗口标题里写明 */
const docTitle = ref("");
/** 每次加载加一：关掉窗口、换了一篇以后，上一次晚到的结果不要（不然会盖到另一篇的窗口里，「应用」就写进了那一篇） */
let sequence = 0;

const sameTags = (a: readonly string[], b: readonly string[]) => a.length === b.length && a.every((tag, index) => tag === b[index]);

const changed = computed(() => {
  const value = suggestion.value;
  return {
    title: Boolean(value && value.title.suggested !== value.title.current),
    tags: Boolean(value && !sameTags(value.tags.suggested, value.tags.current)),
    description: Boolean(value && value.description.suggested !== value.description.current),
    section: Boolean(value && value.section.suggested !== null && value.section.suggested !== value.section.current),
  };
});

async function load(path: string): Promise<void> {
  const mine = ++sequence;
  loading.value = true;
  error.value = "";
  failedCode.value = undefined;
  suggestion.value = null;
  docTitle.value = docs.doc?.path === path ? docs.doc.title : path;
  try {
    const result = await api.ai.organize.mutate({ docPath: path });
    if (mine !== sequence || docPath.value !== path) {
      return;
    }
    suggestion.value = result;
    Object.assign(picked, changed.value);
  } catch (failure) {
    if (mine !== sequence) {
      return;
    }
    failedCode.value = errorCode(failure);
    error.value = messageOf(failure, "生成建议失败");
  } finally {
    if (mine === sequence) {
      loading.value = false;
    }
  }
}

watch(docPath, (path) => {
  if (path) {
    void load(path);
  } else {
    // 关掉了：进行中的那次回来也不要
    sequence += 1;
  }
});

const open = computed({
  get: () => docPath.value !== null,
  set: (value: boolean) => {
    if (!value) {
      docPath.value = null;
    }
  },
});

const formatter = new Intl.NumberFormat("zh-CN");
const usageText = computed(() => {
  const usage = suggestion.value?.usage;
  return usage ? `输入 ${formatter.format(usage.input + usage.cacheRead + usage.cacheWrite)} · 输出 ${formatter.format(usage.output)} token` : "";
});

async function apply(): Promise<void> {
  const path = docPath.value;
  const value = suggestion.value;
  if (!path || !value) {
    return;
  }
  applying.value = true;
  try {
    const patch: DocPropsPatch = {
      ...(picked.title ? { title: value.title.suggested } : {}),
      // 复制一份：响应式的数组过不了 IPC（An object could not be cloned）
      ...(picked.tags ? { tags: [...value.tags.suggested] } : {}),
      ...(picked.description ? { description: value.description.suggested } : {}),
    };
    if (Object.keys(patch).length > 0) {
      const applied = {
        ...(patch.title ? { title: patch.title } : {}),
        ...(patch.tags ? { tags: patch.tags } : {}),
        ...(patch.description !== undefined && patch.description !== null ? { description: patch.description } : {}),
      };
      await docs.writeProps(
        path,
        async (version) => api.doc.setProps.mutate({ path, patch, version: version ?? (await api.doc.read.query({ path })).version }),
        applied,
        patch.title ?? undefined,
      );
    }
    const section = picked.section ? value.section.suggested : null;
    docPath.value = null;
    if (section !== null && section !== value.section.current) {
      const node: TreeNode = { key: path, type: "article", title: patch.title ?? value.title.current, path };
      const target: TreeNode = { key: section, type: "section", title: section, path: section };
      await library.moveDoc(node, target);
    } else if (Object.keys(patch).length > 0) {
      ui.success("已应用整理建议");
    }
  } catch (failure) {
    ui.error(messageOf(failure, "应用整理建议失败"));
  } finally {
    applying.value = false;
  }
}
</script>

<template>
  <ElDialog
    v-model="open"
    :title="docTitle ? `AI 整理建议 · ${docTitle}` : 'AI 整理建议'"
    width="560px"
    align-center
    append-to-body
  >
    <div
      v-if="loading"
      class="loading"
    >
      <LoaderCircle class="spin" />
      生成建议中…
    </div>
    <template v-else-if="error">
      <ElAlert
        type="error"
        :title="error"
        :closable="false"
        show-icon
      />
      <ElButton
        v-if="failedCode === 'not_configured'"
        class="settings-link"
        size="small"
        @click="ui.settingsOpen = true"
      >
        打开设置
      </ElButton>
    </template>
    <table
      v-else-if="suggestion"
      class="rows"
    >
      <thead>
        <tr>
          <th />
          <th>现在</th>
          <th>建议</th>
        </tr>
      </thead>
      <tbody>
        <tr>
          <td>
            <ElCheckbox
              v-model="picked.title"
              :disabled="!changed.title"
            >
              标题
            </ElCheckbox>
          </td>
          <td>{{ suggestion.title.current }}</td>
          <td>{{ suggestion.title.suggested }}</td>
        </tr>
        <tr>
          <td>
            <ElCheckbox
              v-model="picked.tags"
              :disabled="!changed.tags"
            >
              标签
            </ElCheckbox>
          </td>
          <td>
            <ElTag
              v-for="tag in suggestion.tags.current"
              :key="tag"
              size="small"
              type="info"
            >
              {{ tag }}
            </ElTag>
            <span
              v-if="suggestion.tags.current.length === 0"
              class="empty"
            >（没有）</span>
          </td>
          <td>
            <ElTag
              v-for="tag in suggestion.tags.suggested"
              :key="tag"
              size="small"
            >
              {{ tag }}
            </ElTag>
          </td>
        </tr>
        <tr>
          <td>
            <ElCheckbox
              v-model="picked.description"
              :disabled="!changed.description"
            >
              摘要
            </ElCheckbox>
          </td>
          <td>{{ suggestion.description.current || "（没有）" }}</td>
          <td>{{ suggestion.description.suggested }}</td>
        </tr>
        <tr>
          <td>
            <ElCheckbox
              v-model="picked.section"
              :disabled="!changed.section"
            >
              目录
            </ElCheckbox>
          </td>
          <td>{{ suggestion.section.current || "（根层）" }}</td>
          <td>{{ suggestion.section.suggested ?? "（没有合适的已有目录）" }}</td>
        </tr>
      </tbody>
    </table>
    <p
      v-if="suggestion"
      class="usage"
    >
      {{ usageText }}
    </p>
    <template #footer>
      <ElButton @click="open = false">
        取消
      </ElButton>
      <ElButton
        type="primary"
        :loading="applying"
        :disabled="!suggestion || !(picked.title || picked.tags || picked.description || picked.section)"
        @click="apply"
      >
        应用
      </ElButton>
    </template>
  </ElDialog>
</template>

<style scoped>
.loading {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 24px 0;
  color: var(--text-secondary);
}

.spin {
  width: 16px;
  height: 16px;
  animation: spin 1s linear infinite;
}

@keyframes spin {
  to {
    transform: rotate(360deg);
  }
}

.rows {
  width: 100%;
  border-collapse: collapse;
  font-size: var(--font-size-ui);
}

.rows th {
  padding: 4px 8px;
  color: var(--text-secondary);
  font-size: var(--font-size-small);
  font-weight: 500;
  text-align: left;
}

.rows td {
  padding: 8px;
  border-top: 1px solid var(--separator);
  vertical-align: top;
  overflow-wrap: anywhere;
}

.rows td:first-child {
  width: 80px;
}

.rows :deep(.el-tag) {
  margin: 0 4px 4px 0;
}

.empty,
.usage {
  color: var(--text-tertiary);
  font-size: var(--font-size-small);
}

.usage {
  margin: 8px 0 0;
}

.settings-link {
  margin-top: 8px;
}
</style>
