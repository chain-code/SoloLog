<script setup lang="ts">
import { ElButton, ElDialog, ElForm, ElFormItem, ElInput } from "element-plus";
import { computed, ref, watch } from "vue";
import { api, messageOf } from "../../api/index.ts";
import { useNavigation } from "../../shell/navigation.ts";
import { useUiStore } from "../../stores/ui.ts";
import { useWorkspaceStore } from "../../stores/workspace.ts";

/** A-6 先存一份私有待办。目标目录和链接在完成并归档时确定。 */
const target = defineModel<{ conversationId: string; turnId?: string; title: string } | null>("target", { required: true });

const inbox = useWorkspaceStore();
const ui = useUiStore();
const nav = useNavigation();

const title = ref("");
const saving = ref(false);
const error = ref("");

/** 默认标题：问题里的空白（换行）合成一个空格，截到 60 字（标题最长 200 字，问题可能很长） */
const DEFAULT_TITLE_CHARS = 60;

watch(target, (value) => {
  if (value) {
    title.value = [...value.title.replace(/\s+/g, " ").trim()].slice(0, DEFAULT_TITLE_CHARS).join("");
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
    if (!await inbox.enable()) {
      error.value = inbox.list.problem ?? "";
      return;
    }
    const { binding } = inbox.list;
    const draft = await api.ai.article.query({
      conversationId:current.conversationId,turnId:current.turnId,title:title.value.trim(),
    });
    const { id } = await api.workspace.save.mutate({ binding,draft });
    target.value = null;
    await inbox.refresh();
    ui.success("已存入收集箱（私有文章）", { label:"打开", run:() => void nav.openDraft(id) });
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
      <p class="note">
        先存入收集箱，可继续编辑。归档时再选目录并调整文章链接。原对话只留在本机，所选内容按私有待办随库上传。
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
