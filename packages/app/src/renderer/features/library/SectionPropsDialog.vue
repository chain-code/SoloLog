<script setup lang="ts">
import type { DocProps, DocPropsPatch, TreeNode } from "@sololog/core/contract";
import { ElButton, ElDialog, ElForm, ElFormItem, ElInput, ElInputNumber, ElSwitch } from "element-plus";
import { reactive, ref } from "vue";
import { api, messageOf } from "../../api/index.ts";
import { useDocStore } from "../../stores/doc.ts";
import { useUiStore } from "../../stores/ui.ts";
import { useVaultStore } from "../../stores/vault.ts";
import { privateParent } from "../../stores/treeUtils.ts";
import { confirmExposure } from "../../components/confirm.ts";
import VisibilitySwitch from "../../components/VisibilitySwitch.vue";

/**
 * 目录属性（L-12）：标题、排序、默认展开、默认折叠、私有。只改目录页里这几个字段；没有目录页时新建一个。
 */
const vault = useVaultStore();
const ui = useUiStore();
const docs = useDocStore();

const open = ref(false);
const saving = ref(false);
const section = ref<TreeNode | null>(null);
const form = reactive({ title: "", weight: undefined as number | undefined, flat: false, collapse: false, private: false });
const initial = { ...form };

async function show(node: TreeNode): Promise<void> {
  section.value = node;
  Object.assign(form, { title: node.title, weight: node.weight, flat: node.flat ?? false, collapse: false, private: node.private ?? false });
  if (node.indexPath) {
    try {
      const doc = await api.doc.read.query({ path: node.indexPath });
      Object.assign(form, {
        title: doc.props.title ?? node.title,
        weight: doc.props.weight,
        flat: doc.props.flat,
        collapse: doc.props.collapse,
        private: doc.props.private,
      });
    } catch {
      // 读不出就用目录树里的
    }
  }
  Object.assign(initial, form);
  open.value = true;
}

async function save(): Promise<void> {
  const node = section.value;
  if (!node) {
    return;
  }
  const patch: DocPropsPatch = {};
  if (form.title.trim() !== initial.title) patch.title = form.title.trim() || null;
  if (form.weight !== initial.weight) patch.weight = form.weight ?? null;
  if (form.flat !== initial.flat) patch.flat = form.flat;
  if (form.collapse !== initial.collapse) patch.collapse = form.collapse;
  if (form.private !== initial.private) patch.private = form.private;
  if (Object.keys(patch).length === 0) {
    open.value = false;
    return;
  }
  saving.value = true;
  try {
    const sectionPath = node.path ?? "";
    if (patch.private === false && !await confirmExposure(vault.tree, node)) return;
    const applied: Partial<DocProps> = {};
    if (patch.title !== undefined) applied.title = patch.title ?? undefined;
    if (patch.weight !== undefined) applied.weight = patch.weight ?? undefined;
    if (patch.flat !== undefined) applied.flat = patch.flat;
    if (patch.collapse !== undefined) applied.collapse = patch.collapse;
    if (patch.private !== undefined) applied.private = patch.private;
    // 这个目录页正打开着时：和它的保存排队、核对版本号，写完更新它的版本号和属性（E-6、L-12）；没打开就直接写
    await docs.writeProps(
      `${sectionPath}/_index.md`,
      (version) => api.section.setProps.mutate({ path: sectionPath, patch, version }),
      applied,
      applied.title,
    );
    await vault.loadTree(true);
    open.value = false;
    ui.success(patch.private ? "目录已设为私有，下级内容一并受限。已上线的旧版仍需撤下" : "目录属性已保存");
  } catch (failure) {
    ui.error(messageOf(failure, "目录属性保存失败"));
  } finally {
    saving.value = false;
  }
}

defineExpose({ show });
</script>

<template>
  <ElDialog
    v-model="open"
    :title="`目录属性：${section?.title ?? ''}`"
    width="440px"
    align-center
  >
    <ElForm
      label-position="left"
      @submit.prevent="save"
    >
      <div class="form-group">
        <ElFormItem label="标题">
          <ElInput v-model="form.title" />
        </ElFormItem>
        <ElFormItem>
          <template #label>
            排序<small>weight，小的在前</small>
          </template>
          <ElInputNumber
            v-model="form.weight"
            :step="1"
            controls-position="right"
          />
        </ElFormItem>
      </div>
      <div class="form-group">
        <ElFormItem>
          <template #label>
            默认展开<small>bookFlatSection</small>
          </template>
          <ElSwitch v-model="form.flat" />
        </ElFormItem>
        <ElFormItem>
          <template #label>
            默认折叠<small>bookCollapseSection</small>
          </template>
          <ElSwitch v-model="form.collapse" />
        </ElFormItem>
        <ElFormItem>
          <template #label>
            可见性
          </template>
          <VisibilitySwitch
            v-model="form.private"
            :inherited="privateParent(vault.tree, section?.path ?? '')"
          />
        </ElFormItem>
      </div>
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
        保存
      </ElButton>
    </template>
  </ElDialog>
</template>
