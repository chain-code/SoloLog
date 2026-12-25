<script setup lang="ts">
import { onClickOutside, useEventListener } from "@vueuse/core";
import { ElButton, ElInput, ElOption, ElPopover, ElSelect, type InputInstance } from "element-plus";
import { ChevronLeft, FilePlus2, FolderPlus } from "lucide-vue-next";
import { computed, nextTick, ref, watch } from "vue";
import { useRoute } from "vue-router";
import { messageOf } from "../api/index.ts";
import { useResourcesStore } from "../stores/resources.ts";
import { resourceType } from "../stores/resourceUtils.ts";
import { createResourceFolder } from "./folderActions.ts";
import { folders, libraryNodes, resourceChoices, skillTree } from "../stores/treeUtils.ts";
import { useVaultStore } from "../stores/vault.ts";
import { useWorkspaceStore } from "../stores/workspace.ts";
import { useNavigation } from "./navigation.ts";
import { useDocumentCreation } from "./useLibraryActions.ts";

const props = defineProps<{ anchor: HTMLElement; row?: string }>();
const emit = defineEmits<{ create: [folder: string]; close: [] }>();
const panel = ref<HTMLElement>();
const input = ref<InputInstance>();
const route = useRoute();
const nav = useNavigation();
const vault = useVaultStore();
const catalog = useResourcesStore();
const workspace = useWorkspaceStore();
const createDocument = useDocumentCreation();
const names = { article:"新建文章", bookmark:"添加收藏", tool:"新建工具", skill:"新建 Skill", agent:"新建 Agent", workflow:"新建工作流" };
const type = resourceType(nav.library.value!.key);
const choices = computed(() => type === "article"
  ? folders(libraryNodes(vault.tree))
  : resourceChoices(skillTree(catalog.items.filter(item => item.type === type), catalog.folders.filter(row => row.type === type))));
const current = type === "article" ? nav.currentPath.value.split("/").slice(0,-1).join("/")
  : typeof route.query.folder === "string" ? route.query.folder : catalog.detail?.folder;
const selected = ref(props.row ?? choices.value.find(item => item.path === current)?.path ?? "");
const mode = ref<"article" | "folder">();
const label = computed(() => mode.value === "article" ? "文章标题" : "目录名称");
const name = ref("");
const error = ref("");
const busy = ref(false);
watch(() => route.fullPath, () => emit("close"));
onClickOutside(panel, () => { if (!busy.value) emit("close"); }, { ignore: [props.anchor] });
useEventListener(document, "keydown", event => {
  if (event.key === "Escape" && !event.isComposing && !busy.value) emit("close");
});

function start(action?: "article" | "folder") {
  name.value = error.value = "";
  mode.value = action;
  void nextTick(() => input.value?.focus());
}

function add() {
  if (type === "article") return start("article");
  emit("close");
  emit("create", selected.value);
}

async function makeFolder(parent: string, title: string) {
  if (type === "article") return;
  if (!await workspace.enable()) {
    error.value = workspace.list.problem ?? "";
    return;
  }
  await createResourceFolder(type,parent,title);
  emit("close");
}

async function create() {
  if (busy.value || !mode.value) return;
  const title = name.value.trim();
  if (!title) return error.value = "请填写名称";
  if (/[\\/:*?"<>|]/.test(title) || /^\.{1,2}$/.test(title)) return error.value = "名称不能包含路径符号";
  const parent = props.row ?? selected.value;
  if (mode.value === "article" && !parent) return error.value = "请先选择文章所在目录";
  busy.value = true;
  try {
    if (type !== "article") return await makeFolder(parent, title);
    await createDocument(mode.value, parent, title);
    emit("close");
  } catch (failure) {
    error.value = messageOf(failure, "请确认名称后再试");
  } finally {
    busy.value = false;
  }
}
</script>

<template>
  <ElPopover
    :visible="true"
    :virtual-ref="anchor"
    virtual-triggering
    placement="bottom-end"
    :offset="6"
    :show-arrow="false"
    :width="row && !mode ? 174 : 270"
  >
    <div
      ref="panel"
      class="folder-menu"
    >
      <template v-if="!row">
        <span>新建位置</span>
        <ElSelect
          v-model="selected"
          aria-label="新建位置"
          :empty-values="[null,undefined]"
          :disabled="busy"
          :teleported="false"
          @change="error = ''"
        >
          <ElOption
            value=""
            :label="nav.library.value?.title + ' · 根目录'"
          />
          <ElOption
            v-for="option in choices"
            :key="option.path"
            :value="option.path"
            :label="option.label"
          />
        </ElSelect>
      </template>
      <template v-if="!mode">
        <ElButton
          text
          :icon="FilePlus2"
          :disabled="type === 'article' && !selected"
          @click="add"
        >
          {{ names[type] }}
        </ElButton>
        <ElButton
          text
          :icon="FolderPlus"
          @click="start('folder')"
        >
          {{ selected ? '新建子目录' : '新建目录' }}
        </ElButton>
        <span v-if="!selected && type === 'article'">请选择已有目录，或先创建一级目录。</span>
        <span v-if="!selected && type === 'bookmark'">未指定目录时，按仓库用途自动归类。</span>
      </template>
      <form
        v-else
        @submit.prevent="create"
      >
        <span>{{ label }}</span>
        <ElInput
          ref="input"
          v-model="name"
          :aria-label="label"
          :placeholder="'输入' + label"
          :disabled="busy"
          @input="error = ''"
        />
        <span
          v-if="error"
          role="alert"
        >{{ error }}</span>
        <div class="actions">
          <ElButton
            text
            :icon="ChevronLeft"
            :disabled="busy"
            @click="start()"
          >
            返回
          </ElButton>
          <ElButton
            type="primary"
            :loading="busy"
            native-type="submit"
          >
            创建
          </ElButton>
        </div>
      </form>
    </div>
  </ElPopover>
</template>

<style scoped>
.folder-menu, form { display: grid; gap: 6px; grid-template-columns: minmax(0, 1fr); }
.folder-menu > span, form > span { font-size: var(--font-size-small); color: var(--text-secondary); }
.folder-menu > .el-button { margin: 0; justify-content: flex-start; padding: 0 8px; }
.actions { display: flex; justify-content: space-between; margin-top: 4px; }
form > span[role=alert] { color: var(--el-color-danger); overflow-wrap: anywhere; }
</style>
