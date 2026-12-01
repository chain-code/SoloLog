<script setup lang="ts">
import type { TreeNode } from "@sololog/core/contract";
import { ElButton, ElDialog, ElForm, ElFormItem, ElInput, ElOption, ElSelect } from "element-plus";
import { computed, ref, watch } from "vue";
import { api, messageOf } from "../../api/index.ts";
import { useNavigation } from "../../shell/navigation.ts";
import { useUiStore } from "../../stores/ui.ts";
import { useVaultStore } from "../../stores/vault.ts";

/**
 * 存为文章（A-6）：标题默认取问题（整段对话是第一个问题），目录默认收集箱（C-5），可以选别的目录。
 * 存成的文章私有；存好后提示，带「打开」。
 */
const target = defineModel<{ conversationId: string; turnId?: string; title: string } | null>("target", { required: true });

const vault = useVaultStore();
const ui = useUiStore();
const nav = useNavigation();

/** 收集箱用这个值（主进程按设置找到它，不存在就建好） */
const INBOX = "\u0000inbox";

const title = ref("");
const section = ref(INBOX);
const saving = ref(false);
const error = ref("");

function flatten(nodes: readonly TreeNode[], result: Array<{ path: string; label: string }> = [], depth = 0) {
  for (const node of nodes) {
    if (node.type === "section" && node.path) {
      result.push({ path: node.path, label: `${"　".repeat(depth)}${node.title}` });
      flatten(node.children ?? [], result, depth + 1);
    }
  }
  return result;
}

const sections = computed(() => flatten(vault.tree));

/** 默认标题：问题里的空白（换行）合成一个空格，截到 60 字（标题最长 200 字，问题可能很长） */
const DEFAULT_TITLE_CHARS = 60;

watch(target, (value) => {
  if (value) {
    title.value = [...value.title.replace(/\s+/g, " ").trim()].slice(0, DEFAULT_TITLE_CHARS).join("");
    section.value = INBOX;
    error.value = "";
  }
});

const open = computed({
  get: () => target.value !== null,
  set: (value: boolean) => {
    if (!value) {
      target.value = null;
    }
  },
});

async function save(): Promise<void> {
  const current = target.value;
  if (!current || !title.value.trim()) {
    error.value = "标题不能为空";
    return;
  }
  saving.value = true;
  error.value = "";
  try {
    const { path } = await api.ai.saveAsDoc.mutate({
      conversationId: current.conversationId,
      ...(current.turnId ? { turnId: current.turnId } : {}),
      title: title.value.trim(),
      ...(section.value !== INBOX ? { section: section.value } : {}),
    });
    target.value = null;
    // 目录树马上显示新文章（收集箱可能是这次新建的）
    await vault.loadTree(true);
    ui.success("已存为文章（私有）", { label: "打开", run: () => void nav.openDoc(path) });
  } catch (failure) {
    error.value = messageOf(failure, "存为文章失败");
  } finally {
    saving.value = false;
  }
}
</script>

<template>
  <ElDialog
    v-model="open"
    :title="target?.turnId ? '把这一条回答存为文章' : '把这个对话存为文章'"
    width="420px"
    align-center
    append-to-body
  >
    <ElForm
      label-position="top"
      @submit.prevent="save"
    >
      <ElFormItem
        label="标题"
        :error="error"
      >
        <ElInput
          v-model="title"
          maxlength="200"
        />
      </ElFormItem>
      <ElFormItem label="放在哪个目录">
        <ElSelect
          v-model="section"
          filterable
        >
          <ElOption
            label="收集箱（默认）"
            :value="INBOX"
          />
          <ElOption
            v-for="item in sections"
            :key="item.path"
            :label="item.label"
            :value="item.path"
          />
        </ElSelect>
      </ElFormItem>
      <p class="note">
        存成的文章是私有的（不会发布到博客）。问题作小标题，回答原样，引用的出处写成指向那些文章的链接。
      </p>
    </ElForm>
    <template #footer>
      <ElButton @click="open = false">
        取消
      </ElButton>
      <ElButton
        type="primary"
        :loading="saving"
        @click="save"
      >
        存为文章
      </ElButton>
    </template>
  </ElDialog>
</template>

<style scoped>
.note {
  margin: 0;
  color: var(--text-secondary);
  font-size: var(--font-size-tiny);
  line-height: 1.5;
}
</style>
