<script setup lang="ts">
import { Check, Trash2, FolderInput } from "lucide-vue-next";
import { ElAutocomplete, ElButton, ElEmpty, ElInput, ElOption, ElSelect } from "element-plus";
import { LIBRARIES } from "@sololog/core/contract";
import { computed, ref } from "vue";
import { useRouter } from "vue-router";
import { useInboxActions } from "./useInboxActions.ts";
import VisibilitySwitch from "../../components/VisibilitySwitch.vue";
import { useNavigation } from "../../shell/navigation.ts";
import { folderPaths, folders, libraryNodes, privateParent } from "../../stores/treeUtils.ts";
import { useVaultStore } from "../../stores/vault.ts";
import { draftOrigin, useWorkspaceStore } from "../../stores/workspace.ts";
import ResourceForm from "../../components/ResourceForm.vue";
import { focusInvalidField } from "../../components/focusInvalidField.ts";
import { useResourcesStore } from "../../stores/resources.ts";
import { libraryKey, resourceLabels } from "../../stores/resourceUtils.ts";

const workspace = useWorkspaceStore();
const resources = useResourcesStore();
const vault = useVaultStore();
const nav = useNavigation();
const router = useRouter();
const preview = ref(false);
const generating = ref(false);
const editor = ref<HTMLElement>();
const form = computed({ get: () => workspace.form, set: value => { workspace.form = value; } });
const target = computed(() => LIBRARIES.find(item => form.value && item.key === libraryKey(form.value.type))?.title);
const article = computed(() => form.value?.type === "article");
const options = computed(() => folders(libraryNodes(vault.tree)));
function suggestFolders(text: string, show: (items: {value:string}[]) => void) {
  const paths = new Set<string>();
  for (const item of [...resources.folders, ...resources.items]) {
    if (item.type !== form.value?.type || !item.folder) continue;
    for (const folder of folderPaths(item.folder)) paths.add(folder);
  }
  show(Array.from(paths).filter(value => value.toLowerCase().includes(text.toLowerCase())).map(value => ({value})));
}
const inherited = computed(() => article.value ? privateParent(vault.tree, form.value?.folder + "/") : workspace.inherited);

async function togglePreview(): Promise<void> {
  if (preview.value || await workspace.flush()) preview.value = !preview.value;
}

const {discard}=useInboxActions();

async function archive(): Promise<void> {
  const result = await workspace.archive();
  if (!result) {
    preview.value = false;
    return focusInvalidField(editor.value, workspace.problemField);
  }
  await resources.refresh(workspace.list.binding);
  if (result.type === "article") {
    await vault.loadTree(true);
    await nav.replaceDoc(result.path);
  } else {
    await router.replace({ name: libraryKey(result.type), query: { [result.type]: result.id } });
  }
}
</script>

<template>
  <ElEmpty
    v-if="workspace.noMatches"
    description="没有匹配的待办"
  >
    <ElButton @click="workspace.clearFilter()">
      查看全部待办
    </ElButton>
  </ElEmpty>
  <ElEmpty
    v-else-if="!form"
    :description="workspace.problem || workspace.list.problem || '暂无待办'"
  />
  <section
    v-else
    ref="editor"
    class="draft"
  >
    <div
      class="draft-body"
      :inert="workspace.busy"
    >
      <header>
        <span>{{ resourceLabels[form.type] }}草稿 · {{ draftOrigin(form) }}</span>
        <span
          role="status"
          :class="{ problem: workspace.problem, saved: workspace.status === '已自动暂存' }"
        >
          <Check
            v-if="workspace.status === '已自动暂存'"
            :size="14"
          />
          {{ workspace.status }}
        </span>
        <ElButton
          v-if="!article"
          text
          @click="togglePreview"
        >
          {{ preview ? "继续编辑" : "阅读预览" }}
        </ElButton>
        <ElButton
          text
          type="danger"
          :icon="Trash2"
          :disabled="workspace.busy"
          @click="discard(form.id)"
        >
          删除
        </ElButton>
      </header>
      <slot
        v-if="preview"
        name="preview"
      />
      <div v-show="!preview">
        <ElInput
          v-model="form.title"
          data-field="title"
          class="name"
          :class="{ article }"
          :aria-label="article ? '标题' : '名称'"
          :placeholder="article ? '文章标题' : resourceLabels[form.type] + '名称'"
          maxlength="200"
        />
        <p
          v-if="form.source"
          class="source"
        >
          来源
          <ElButton
            v-if="form.source.path"
            link
            type="primary"
            @click="nav.openDoc(form.source.path)"
          >
            {{ form.source.path }}
          </ElButton>
          <span v-else>文章已失效</span>
          · 版本 {{ form.source.version }}
        </p>
        <div
          v-if="article"
          data-field="body"
        >
          <slot name="article" />
        </div>
        <ResourceForm
          v-else
          v-model="form"
          v-model:generating="generating"
          :files="workspace.files"
          :attach="workspace.upload"
          @remove="workspace.removeFile"
        />
      </div>
    </div>
    <footer>
      <div
        class="target"
        data-field="folder"
      >
        <FolderInput :size="16" />归档至 {{ target }}
        <ElSelect
          v-if="article"
          v-model="form.folder"
          aria-label="归档目录"
          placeholder="选择已有目录"
          filterable
          :disabled="workspace.busy"
        >
          <ElOption
            v-for="option in options"
            :key="option.path"
            :value="option.path"
            :label="option.label"
          />
        </ElSelect>
        <ElAutocomplete
          v-else
          v-model="form.folder"
          :fetch-suggestions="suggestFolders"
          aria-label="归档目录"
          placeholder="目录，可用 / 分级，留空为根目录"
          :disabled="workspace.busy"
        />
        <VisibilitySwitch
          v-model="form.private"
          :inherited="inherited"
          :disabled="workspace.busy"
        />
      </div>
      <div class="actions">
        <ElButton
          v-if="workspace.problem && workspace.dirty"
          text
          @click="workspace.flush()"
        >
          重试
        </ElButton>
        <ElButton
          v-if="workspace.failedFile"
          :disabled="workspace.busy || workspace.saving"
          text
          @click="workspace.cancelFile()"
        >
          放弃此次附件更改
        </ElButton>
        <ElButton
          type="primary"
          :icon="Check"
          :loading="workspace.busy"
          :disabled="generating"
          @click="archive"
        >
          完成并归档
        </ElButton>
      </div>
    </footer>
  </section>
</template>

<style scoped>
.draft {
  max-width: var(--resource-width);
  margin: auto;
  display: flex;
  flex-direction: column;
  min-height: 100%;
}

.draft-body {
  padding: 26px clamp(18px, 4vw, 44px);
  flex: 1;
}

header,
.target,
.actions {
  display: flex;
  align-items: center;
  gap: 10px;
  font-size: var(--font-size-ui);
  color: var(--text-secondary);
}

header {
  flex-wrap: wrap;
  min-height: 34px;
}

.name {
  margin-top: 12px;
  font-size: var(--resource-title-size);
}

.name.article {
  display: flex;
  max-width: var(--reading-width);
  margin: 14px auto 0;
  padding: 0 48px;
}
.name :deep(.el-input__wrapper) {
  padding: 8px 0;
  box-shadow: none;
}

.name :deep(input) {
  font-weight: 600;
  color: var(--text);
}

.source {
  overflow-wrap: anywhere;
  color: var(--text-secondary);
  font-size: var(--font-size-small);
}

header [role=status] {
  display: flex;
  align-items: center;
  margin-left: auto;
  gap: 4px;
  overflow-wrap: anywhere;
}
.saved { color: var(--success-text); }
footer {
  display: flex;
  align-items: center;
  gap: 10px;
  flex-wrap: wrap;
  position: sticky;
  bottom: 0;
  z-index: 2;
  padding: 12px clamp(14px, 3vw, 36px);
  background: var(--window-bg);
  border-top: 1px solid var(--separator);
}

.target { flex: 1 1 365px; flex-wrap: wrap; }
.target > :is(.el-autocomplete, .el-select) {
  width: clamp(156px, 19vw, 268px);
  min-width: 0;
  margin-right: auto;
  overflow-wrap: anywhere;
}

.actions {
  margin-left: auto;
}

.actions .el-button { margin: 0; }
.problem { color: var(--danger-text); }
</style>
