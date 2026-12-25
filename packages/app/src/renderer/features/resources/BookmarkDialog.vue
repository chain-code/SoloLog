<script setup lang="ts">
import { cardAddress, type BookmarkCandidate, type DraftInput, type ResourceSummary } from "@sololog/core/contract";
import { ElAlert, ElAutocomplete, ElButton, ElDialog, ElInput } from "element-plus";
import { computed, ref } from "vue";
import { useRouter } from "vue-router";
import BookmarkCandidateRow from "./BookmarkCandidateRow.vue";
import { api, messageOf } from "../../api/index.ts";
import CardSummary from "../../components/CardSummary.vue";
import ResourceForm from "../../components/ResourceForm.vue";
import VisibilitySwitch from "../../components/VisibilitySwitch.vue";
import { focusInvalidField } from "../../components/focusInvalidField.ts";
import { useNavigation } from "../../shell/navigation.ts";
import { folderPaths } from "../../stores/treeUtils.ts";
import { useResourcesStore } from "../../stores/resources.ts";
import { useUiStore } from "../../stores/ui.ts";
import { useWorkspaceStore } from "../../stores/workspace.ts";

const catalog = useResourcesStore();
const workspace = useWorkspaceStore();
const nav = useNavigation();
const router = useRouter();
const ui = useUiStore();
const visible = ref(false);
const importing = ref(false);
const busy = ref(false);
const generating = ref(false);
const fixed = ref(false);
const tool = ref(false);
const editor = ref<HTMLElement>();
const mark = ref({title:"",description:"",url:"",folder:"",private:true});
const form = computed(() => tool.value && workspace.form ? workspace.form : mark.value);
const url = computed(() => (tool.value ? workspace.form?.tool?.url : mark.value.url)?.trim());
const heading = computed(() => tool.value ? "新建工具" : importing.value ? "从旧收藏页导入" : "添加收藏");
const error = ref("");
interface Candidate extends BookmarkCandidate { checked: boolean; original: string }
const candidates = ref<Candidate[]>([]);
let serial = 0;

const duplicate = computed(() => {
  if (!url.value) return;
  const key = cardAddress(url.value);
  return key && catalog.items.find(item => {
    const target = tool.value ? item.tool?.url : item.bookmark?.url;
    return target && cardAddress(target) === key;
  });
});

function suggest(text: string, show: (items: {value:string}[]) => void) {
  const type = tool.value ? "tool" : "bookmark";
  const paths = [...catalog.folders, ...catalog.items].filter(item => item.type === type)
    .flatMap(item => folderPaths(item.folder));
  show([...new Set(paths)].filter(path => path.includes(text)).map(value => ({value})));
}

function add(candidate: BookmarkCandidate): void {
  candidates.value.push({ ...candidate, checked:!!candidate.url, original:candidate.folder });
}

async function show(legacy = false, target = "", locked = !!target): Promise<void> {
  const key = ++serial;
  tool.value = false;
  visible.value = true;
  importing.value = legacy;
  error.value = "";
  fixed.value = locked;
  mark.value = {title:"",description:"",url:"",folder:target,private:true};
  candidates.value = [];
  if (!legacy) return;
  busy.value = true;
  try {
    const list = await api.library.imports.query({ binding: catalog.binding });
    if (key === serial) list.forEach(add);
  } catch (failure) {
    error.value = messageOf(failure);
  } finally {
    busy.value = false;
  }
}

function showTool(input: DraftInput, locked: boolean) {
  tool.value = true;
  importing.value = false;
  error.value = "";
  fixed.value = locked;
  workspace.start(input);
  visible.value = true;
}

async function close() {
  if (tool.value) {
    if (!await workspace.flushBeforeLeave()) return;
    workspace.reset();
  }
  visible.value = false;
}

async function gallery(name: "tools"|"bookmarks", folder:string) {
  await catalog.refresh();
  visible.value = false;
  await router.push({ name, query:folder ? {folder} : {} });
}

async function locate(item:ResourceSummary) {
  if (tool.value && !await workspace.discard()) return;
  visible.value = false;
  await nav.openResource(item);
  ui.success("已定位已有条目，保留原分类与备注");
}

async function archive() {
  const folder = form.value.folder;
  const result = await workspace.archive();
  if (!result) return focusInvalidField(editor.value, workspace.problemField);
  await gallery("tools", folder);
  ui.success("已归档到工具库");
}

async function submit(): Promise<void> {
  if (busy.value || generating.value) return;
  if (duplicate.value) return locate(duplicate.value);
  if (tool.value) return archive();
  const rows = importing.value ? candidates.value.filter(item => item.checked) : [mark.value];
  if (!rows.length) return;
  busy.value = true;
  error.value = "";
  try {
    if (!await workspace.enable()) {
      error.value = workspace.list.problem ?? "";
      return;
    }
    let last;
    for (const row of rows) {
      last = await api.library.bookmark.mutate({
        binding:catalog.binding, url:row.url.trim(), folder:row.folder.trim() || undefined, private:mark.value.private,
        ...("checked" in row ? {} : { title:row.title.trim() || undefined, description:row.description.trim() }),
      });
      if ("checked" in row) row.checked = false;
    }
    if (!last) return;
    if (last.duplicate) return await locate(last);
    await gallery("bookmarks", last.folder);
    ui.success("已加入收藏");
  } catch (failure) {
    error.value = messageOf(failure);
    await catalog.refresh();
  } finally {
    busy.value = false;
  }
}
defineExpose({ show, showTool });
</script>

<template>
  <ElDialog
    v-model="visible"
    :title="heading"
    :width="importing ? 'min(760px,90vw)' : 'min(530px,90vw)'"
    :close-on-click-modal="false"
    :show-close="!busy && !workspace.busy"
    :close-on-press-escape="!busy && !workspace.busy"
    :before-close="close"
    destroy-on-close
    align-center
  >
    <div
      v-if="visible"
      ref="editor"
      class="card-form"
      :inert="busy || workspace.busy"
    >
      <template v-if="importing">
        <p>核对链接和原分类，只导入勾选项。原文章与已有收藏保持不变。</p>
        <p v-if="!candidates.length">
          {{ busy ? "正在识别文章中的链接…" : "未找到链接" }}
        </p>
        <BookmarkCandidateRow
          v-for="(row, i) in candidates"
          :key="i"
          :model-value="row"
          :index="i+1"
          @update:model-value="candidates[i] = $event"
        />
        <ElButton
          text
          @click="add({ url:'', folder:'', label:'' })"
        >
          补充链接
        </ElButton>
      </template>
      <template v-else>
        <p v-if="fixed">
          {{ tool ? "将放入" : "收藏到" }}「{{ form.folder.replaceAll("/", " / ") }}」
        </p>
        <ResourceForm
          v-if="tool && workspace.form"
          v-model="workspace.form"
          v-model:generating="generating"
          :duplicate="!!duplicate"
          :files="workspace.files"
          :attach="workspace.upload"
          @remove="workspace.removeFile"
        >
          <template #heading>
            <label>名称</label>
            <ElInput
              v-model="form.title"
              data-field="title"
              aria-label="名称"
              maxlength="200"
              placeholder="工具名称，也可从来源识别"
            />
          </template>
        </ResourceForm>
        <template v-else-if="!tool">
          <label>收藏链接</label>
          <ElInput
            v-model="mark.url"
            aria-label="收藏链接"
            placeholder="粘贴仓库、图书、PDF 或网页地址"
          />
          <label>名称</label>
          <ElInput
            v-model="mark.title"
            aria-label="名称"
            maxlength="200"
            placeholder="根据链接自动识别，可直接修改"
          />
          <CardSummary
            v-model="mark.description"
            v-model:title="mark.title"
            v-model:busy="generating"
            type="bookmark"
            :url="mark.url"
            :duplicate="!!duplicate"
          />
        </template>
        <template v-if="!fixed">
          <label>目录</label>
          <ElAutocomplete
            v-model="form.folder"
            :fetch-suggestions="suggest"
            aria-label="归档目录"
            data-field="folder"
            :placeholder="tool ? '目录，可用 / 分级' : '留空自动归类'"
          />
        </template>
        <p v-if="duplicate">
          已有同一链接，定位到「{{ duplicate.folder || '根目录' }}」的{{ duplicate.title }}。
        </p>
      </template>
      <ElAlert
        v-if="error || (tool && workspace.problem)"
        :title="error || workspace.problem"
        type="error"
        :closable="false"
      />
    </div>
    <template #footer>
      <div class="actions">
        <VisibilitySwitch
          v-model="form.private"
          :inherited="tool && workspace.inherited"
          :disabled="busy || workspace.busy"
        />
        <ElButton
          text
          :disabled="busy || workspace.busy"
          @click="close"
        >
          {{ tool ? "留在收集箱" : "取消" }}
        </ElButton>
        <ElButton
          type="primary"
          :loading="busy || workspace.busy"
          :disabled="importing ? !candidates.some(item => item.checked) : generating || (!tool && !duplicate && (!url || !mark.description.trim()))"
          @click="submit"
        >
          {{ duplicate ? "定位已有条目" : importing ? "确认导入" : tool ? "完成并归档" : "加入收藏" }}
        </ElButton>
      </div>
    </template>
  </ElDialog>
</template>

<style scoped>
.card-form { max-height:calc(90vh - 130px); padding:0 4px 6px; overflow:auto; color:var(--text); }
.card-form label:not(.el-radio-button) { display:block; margin:12px 0 6px; }
.card-form .el-autocomplete { width:100%; }
.card-form :deep(.el-input__wrapper) { min-height:34px; }
.card-form :deep(.el-textarea__inner) { min-height:80px; }
.card-form p { color:var(--text-secondary); margin:10px 0; }
.el-alert { margin-top:14px; }
.actions { display:flex; align-items:center; gap:8px; flex-wrap:wrap; }
.actions :first-child { margin-right:auto; }
.actions .el-button { margin:0; }
</style>
