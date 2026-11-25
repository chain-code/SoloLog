<script setup lang="ts">
import { ElButton, ElDialog, ElInput } from "element-plus";
import { nextTick, ref } from "vue";
import { api, messageOf } from "../../api/index.ts";
import { useNavigation } from "../../shell/navigation.ts";
import { useUiStore } from "../../stores/ui.ts";
import { useVaultStore } from "../../stores/vault.ts";

/**
 * 快速记录（S-6，Ctrl+N）：一个标题框（可以不填）和一个正文框，Ctrl+Enter 保存。存成收集箱里的一篇私有文章，
 * 提示「已记到收集箱」并带「打开」；不打断正在看的文章。
 */
const ui = useUiStore();
const vault = useVaultStore();
const nav = useNavigation();

const visible = ref(false);
const title = ref("");
const body = ref("");
const saving = ref(false);
const error = ref("");
const titleInput = ref<InstanceType<typeof ElInput> | null>(null);

async function show(): Promise<void> {
  visible.value = true;
  error.value = "";
  await nextTick();
  titleInput.value?.focus();
}

async function save(): Promise<void> {
  if (saving.value) {
    return;
  }
  if (!title.value.trim() && !body.value.trim()) {
    error.value = "写点什么再保存";
    return;
  }
  saving.value = true;
  try {
    const { path } = await api.capture.save.mutate({ title: title.value, body: body.value });
    visible.value = false;
    title.value = "";
    body.value = "";
    await vault.loadTree(true);
    ui.success("已记到收集箱", { label: "打开", run: () => void nav.openDoc(path) });
  } catch (failure) {
    error.value = messageOf(failure, "保存失败");
  } finally {
    saving.value = false;
  }
}

defineExpose({ show });
</script>

<template>
  <ElDialog
    v-model="visible"
    title="快速记录"
    width="560px"
    append-to-body
    @opened="titleInput?.focus()"
  >
    <div
      class="capture"
      @keydown.ctrl.enter.prevent="save"
      @keydown.meta.enter.prevent="save"
    >
      <ElInput
        ref="titleInput"
        v-model="title"
        placeholder="标题（可以不填）"
        maxlength="200"
      />
      <ElInput
        v-model="body"
        type="textarea"
        :autosize="{ minRows: 6, maxRows: 16 }"
        placeholder="想到什么写什么；Ctrl+Enter 保存"
        aria-label="正文"
      />
      <p
        v-if="error"
        class="error"
      >
        {{ error }}
      </p>
      <p class="note">
        存进收集箱，默认私有，不会发布到博客。
      </p>
    </div>
    <template #footer>
      <ElButton @click="visible = false">
        取消
      </ElButton>
      <ElButton
        type="primary"
        :loading="saving"
        @click="save"
      >
        保存
      </ElButton>
    </template>
  </ElDialog>
</template>

<style scoped>
.capture {
  display: flex;
  flex-direction: column;
  gap: 10px;
}

.note {
  margin: 0;
  color: var(--text-tertiary);
  font-size: var(--font-size-tiny);
}

.error {
  margin: 0;
  color: var(--danger);
  font-size: var(--font-size-small);
}
</style>
