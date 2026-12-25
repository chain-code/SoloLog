<script setup lang="ts">
import type { CommandArgs, DraftInput, RemovalImpact, ResourceDetail, SkillFile } from "@sololog/core/contract";
import { ElAlert, ElButton, ElDialog, ElInput } from "element-plus";
import { computed, ref, toRaw, watch, watchEffect } from "vue";
import { useRouter } from "vue-router";
import { api, errorField, messageOf } from "../../api/index.ts";
import { confirmDanger } from "../../components/confirm.ts";
import CardDetail from "./CardDetail.vue";
import ResourceForm from "../../components/ResourceForm.vue";
import { focusInvalidField } from "../../components/focusInvalidField.ts";
import VisibilitySwitch from "../../components/VisibilitySwitch.vue";
import { editableFiles, libraryKey, resourceLabels } from "../../stores/resourceUtils.ts";
import { useResourcesStore } from "../../stores/resources.ts";
import { firstResource } from "../../stores/treeUtils.ts";
import { useUiStore } from "../../stores/ui.ts";
import { type Attachment, readData, useWorkspaceStore } from "../../stores/workspace.ts";

const catalog = useResourcesStore();
const workspace = useWorkspaceStore();
const router = useRouter();
const ui = useUiStore();
const current = computed(() => catalog.detail);
// 依据保存前的入口判定格式，清空文本时仍保留原文编辑框。
const customSkill = computed(() => current.value?.type === "skill" && !!current.value.draft?.body);
const draft = ref<DraftInput>();
const inline = computed(() => current.value?.type === "tool" || current.value?.type === "bookmark");
const card = ref<InstanceType<typeof CardDetail>>();
const folder = ref("");
const own = ref(true);
const attachments = ref<Attachment[]>([]);
const removed = ref<string[]>([]);
const files = ref<SkillFile[]>([]);
const error = ref("");
const impact = ref<RemovalImpact>();
const inspect = ref(false);
const editor = ref<HTMLElement>();

watch(() => catalog.editing, editing => {
  if (!editing || !current.value || inline.value) return;
  const item = current.value;
  draft.value = structuredClone(toRaw(item.draft));
  folder.value = item.folder;
  own.value = item.private;
  files.value = item.draft ? editableFiles(item.draft.type, item.files) : [];
  attachments.value = [];
  removed.value = [];
  error.value = "";
});

// AI-01 仅为主动引用保留同一份编辑中文字，不传附件、授权或本机出处。
watchEffect(() => {
  if (inline.value) return;
  const item = draft.value;
  catalog.editPreview = catalog.editing && item ? JSON.stringify({ title:item.title, content:item.type === "article" ? item.body : item[item.type] }) : "";
});

function removeFile(path: string): void {
  if (current.value?.files.some(file => file.path === path)) removed.value.push(path);
  files.value = files.value.filter(file => file.path !== path);
  attachments.value = attachments.value.filter(file => file.path !== path);
}

async function attach(file: File, path: string, purpose: string): Promise<boolean> {
  catalog.busy = true;
  try {
    const base64 = await readData(file);
    removeFile(path);
    removed.value = removed.value.filter(name => name !== path);
    attachments.value.push({ path, purpose, base64 });
    files.value.push({ path, purpose, size: file.size, digest: "" });
    return true;
  } catch (failure) {
    error.value = messageOf(failure);
    return false;
  } finally {
    catalog.busy = false;
  }
}

async function update(input:CommandArgs<"library.update">, title:string): Promise<ResourceDetail | undefined> {
  try {
    return await api.library.update.mutate(input);
  } catch (failure) {
    if (errorField(failure) !== "confirmPublic") throw failure;
    if (await confirmDanger(messageOf(failure) + "：" + title, "确认公开范围", "确认公开")) {
      return api.library.update.mutate({ ...input, confirmPublic:true });
    }
  }
}

async function save(): Promise<boolean> {
  if (card.value) return card.value.save();
  const item = current.value;
  if (!item || !draft.value || catalog.busy) return false;
  error.value = "";
  catalog.busy = true;
  try {
    const result = await update({
      ...catalog.current(item),
      draft: { ...structuredClone(toRaw(draft.value)), folder:folder.value, private:own.value },
      attachments:toRaw(attachments.value), removeFiles:[...removed.value],
    },item.title);
    if (!result) return false;
    catalog.accept(result);
    await Promise.all([catalog.refresh(), workspace.refresh()]);
    ui.success(!item.private && result.private ? "已设为私有，已上线的旧版仍需撤下" : "修改已保存");
    return true;
  } catch (failure) {
    error.value = messageOf(failure);
    void focusInvalidField(editor.value, errorField(failure));
    return false;
  } finally {
    catalog.busy = false;
  }
}

async function showImpact(): Promise<void> {
  if (!current.value || catalog.busy) return;
  catalog.busy = true;
  try {
    impact.value = await api.library.impact.mutate(catalog.current(current.value));
    inspect.value = true;
  } catch (failure) {
    ui.error(messageOf(failure));
  } finally {
    catalog.busy = false;
  }
}

async function remove(): Promise<void> {
  if (!impact.value || !current.value || catalog.busy || impact.value.blocked) return;
  const type = current.value.type;
  catalog.busy = true;
  try {
    await api.library.remove.mutate({ binding: catalog.binding, token: impact.value.token, confirmed: true });
    inspect.value = false;
    catalog.close();
    await Promise.all([catalog.refresh(), workspace.refresh()]);
    await router.replace({ name: libraryKey(type) });
    if (!catalog.detail && type !== "bookmark" && type !== "tool") await catalog.open(firstResource(catalog.items.filter(row => row.type === type)));
    ui.success(impact.value.public ? "已删除，已上线的旧版仍需撤下" : "已删除");
  } catch (failure) {
    inspect.value = false;
    ui.error(messageOf(failure));
  } finally {
    catalog.busy = false;
  }
}
defineExpose({ showImpact, save });
</script>

<template>
  <CardDetail
    v-if="inline && current"
    :key="current.id"
    ref="card"
    :item="current"
    :update="update"
  >
    <slot />
  </CardDetail>
  <article
    v-else-if="catalog.editing && current"
    ref="editor"
    class="sb-skill edit"
  >
    <h1>编辑{{ resourceLabels[current.type] }}</h1>
    <div :inert="catalog.busy">
      <template v-if="draft">
        <template v-if="!customSkill">
          <h2>名称</h2>
          <ElInput
            v-model="draft.title"
            data-field="title"
            aria-label="名称"
            maxlength="200"
          />
        </template>
        <ResourceForm
          v-model="draft"
          :custom-skill="customSkill"
          :file-defined="!!current.executionFiles"
          :files="files"
          :attach="attach"
          formal
          @remove="removeFile"
        />
      </template>
      <h2>所在目录</h2>
      <ElInput
        v-model="folder"
        data-field="folder"
        aria-label="所在目录"
        placeholder="目录，可用 / 分级"
      />
    </div>
    <footer>
      <ElAlert
        v-if="error"
        :title="error"
        type="error"
        :closable="false"
      />
      <VisibilitySwitch
        v-model="own"
        :inherited="current.inherited && current.folder === folder"
        :disabled="catalog.busy"
      />
      <ElButton
        text
        :disabled="catalog.busy"
        @click="catalog.editing = false"
      >
        取消
      </ElButton>
      <ElButton
        type="primary"
        :loading="catalog.busy"
        @click="save"
      >
        保存修改
      </ElButton>
    </footer>
  </article>
  <ElDialog
    v-model="inspect"
    title="删除前核对"
    width="min(540px, 90vw)"
    :close-on-click-modal="false"
  >
    <template v-if="impact">
      <h2>{{ current?.title }}</h2>
      <p>引用 · {{ impact.links.length ? "" : "无" }}</p>
      <p
        v-for="(link, i) in impact.links"
        :key="i"
      >
        {{ link.title }} · {{ link.path }}
      </p>
      <p>已安装副本 · {{ impact.installations.join("、") || "无" }}，不会删除已安装文件。</p>
      <p v-if="impact.public === null">
        上版发布状态待核实，请核对线上是否仍有旧版。
      </p>
      <p v-else>
        {{ impact.public ? "上次发布的旧版需要撤下。" : "上版发布清单未包含此项。" }}
      </p>
      <ElAlert
        v-if="impact.blocked"
        type="warning"
        title="请先替换或解除运行依赖"
        :closable="false"
      />
      <p v-else>
        确认后删除原件，普通引用将显示为已失效。
      </p>
    </template>
    <template #footer>
      <ElButton @click="inspect = false">
        取消
      </ElButton>
      <ElButton
        type="danger"
        :disabled="impact?.blocked"
        :loading="catalog.busy"
        @click="remove"
      >
        确认删除
      </ElButton>
    </template>
  </ElDialog>
</template>

<style scoped>
h2 { margin:20px 0 8px; font-size:var(--font-size-title); }
footer {
  position:sticky; bottom:0; padding:16px 0; margin-top:18px; display:flex; gap:10px; flex-wrap:wrap;
  border-top:1px solid var(--separator); background:var(--window-bg);
}
footer :first-child:not(.el-alert), footer .el-alert + * { margin-right:auto; }
</style>
