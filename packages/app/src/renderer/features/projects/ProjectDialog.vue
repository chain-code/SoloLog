<script setup lang="ts">
import { ElButton, ElDialog, ElInput } from "element-plus";
import { ref } from "vue";
import { api, messageOf } from "../../api/index.ts";
import { useNavigation } from "../../shell/navigation.ts";
import { useProjectsStore } from "../../stores/projects.ts";
import { useUiStore } from "../../stores/ui.ts";

const projects = useProjectsStore();
const nav = useNavigation();
const ui = useUiStore();
const visible = ref(false);
const name = ref("");
const choice = ref<{ ticket:string; path:string }>();
const busy = ref<"select"|"bind">();
const problem = ref("");

function show() {
  visible.value = true;
  name.value = "";
  choice.value = undefined;
  problem.value = "";
}

async function select() {
  if (busy.value) return;
  busy.value = "select";
  problem.value = "";
  try {
    const folder = await api.projects.select.mutate();
    if (!folder) return;
    choice.value = folder;
    name.value = folder.name;
  } catch (error) {
    problem.value = messageOf(error);
  } finally {
    busy.value = undefined;
  }
}

async function bind() {
  if (!choice.value || busy.value) return;
  busy.value = "bind";
  problem.value = "";
  try {
    const {id} = await api.projects.bind.mutate({ticket:choice.value.ticket,name:name.value.trim()});
    await projects.refresh();
    visible.value = false;
    ui.closeOverlay();
    await nav.openProject(id);
  } catch (error) {
    problem.value = messageOf(error);
  } finally {
    busy.value = undefined;
  }
}

defineExpose({show});
</script>

<template>
  <ElDialog
    v-model="visible"
    title="接入本机项目"
    width="420px"
    append-to-body
    :show-close="!busy"
    :close-on-click-modal="!busy"
    :close-on-press-escape="!busy"
  >
    <p>选择已有的代码目录，仅在这台电脑上只读提炼。项目不随资料库同步或发布。</p>
    <ElButton
      :disabled="busy==='bind'"
      :loading="busy==='select'"
      @click="select"
    >
      选择目录
    </ElButton>
    <p class="path">
      {{ choice?.path }}
    </p>
    <ElInput
      v-model="name"
      aria-label="项目名称"
      placeholder="项目名称"
      maxlength="80"
      :disabled="!!busy"
    />
    <p
      v-if="problem"
      role="alert"
    >
      {{ problem }}
    </p>
    <template #footer>
      <ElButton
        :disabled="!!busy"
        @click="visible = false"
      >
        取消
      </ElButton>
      <ElButton
        type="primary"
        class="confirm-bind"
        :disabled="busy==='select' || !choice || !name.trim()"
        :loading="busy==='bind'"
        @click="bind"
      >
        {{ busy==="bind" ? "接入中…" : "确认接入" }}
      </ElButton>
    </template>
  </ElDialog>
</template>

<style scoped>
.confirm-bind { min-width:100px; }
.path { color: var(--text-secondary); overflow-wrap: anywhere; }
[role="alert"] { color: var(--danger-text); }
</style>
