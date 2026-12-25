<script setup lang="ts">
import type { DocProps, DocPropsPatch } from "@sololog/core/contract";
import { ElAlert, ElButton, ElForm, ElFormItem, ElInput, ElInputNumber, ElSwitch } from "element-plus";
import { Sparkles } from "lucide-vue-next";
import { computed, reactive, ref, watch } from "vue";
import { api, messageOf } from "../../api/index.ts";
import { useDocStore } from "../../stores/doc.ts";
import { useUiStore } from "../../stores/ui.ts";
import { useVaultStore } from "../../stores/vault.ts";
import { findSection, privateParent } from "../../stores/treeUtils.ts";
import { confirmExposure } from "../../components/confirm.ts";
import VisibilitySwitch from "../../components/VisibilitySwitch.vue";
import { availability, runCommand } from "../../shell/commands.ts";

/**
 * 文章属性（E-7、E-8）：标题、排序、私有。改一项就立即写文件，只改 front matter 里这一个字段，正文的未保存修改不受影响。
 * 目录页显示目录属性（L-12）：标题、排序、默认展开、默认折叠、私有。
 */
const docs = useDocStore();
const vault = useVaultStore();
const ui = useUiStore();

const isSection = computed(() => docs.doc?.kind === "section");
const inherited = computed(() => privateParent(vault.tree, isSection.value ? sectionOf(docs.doc?.path ?? "") : docs.doc?.path ?? ""));
const broken = computed(() => docs.doc?.frontMatterError);
const busy = ref(false);

const form = reactive({
  title: "",
  weight: undefined as number | undefined,
  private: false,
  flat: false,
  collapse: false,
});

function fill(): void {
  const props = docs.doc?.props;
  form.title = props?.title ?? "";
  form.weight = props?.weight;
  form.private = props?.private ?? false;
  form.flat = props?.flat ?? false;
  form.collapse = props?.collapse ?? false;
}

// 换了文章、属性变了（改了属性、外部改动重新载入）才重新填；正文自动保存只换版本号，不动正在填的输入框（E-7：两边互不覆盖）
watch([() => docs.doc?.path, () => docs.doc?.props], fill, { immediate: true });

/** 目录页的路径 a/b/_index.md → 目录 a/b */
function sectionOf(path: string): string {
  return path.replace(/\/?_index\.md$/i, "");
}

/** 这几项会改目录树里的标题、顺序、锁（E-7） */
const TREE_FIELDS: Array<keyof DocPropsPatch> = ["title", "weight", "private", "flat", "collapse"];

/** 改一项就写文件；和保存排队，用那时最新的版本号（文件在外面被改过时报冲突，不覆盖） */
async function update(patch: DocPropsPatch, applied: Partial<DocProps>): Promise<void> {
  const target = docs.doc;
  if (!target || busy.value) {
    return;
  }
  busy.value = true;
  try {
    if (target.kind === "section" && patch.private === false) {
      const node = findSection(vault.tree, sectionOf(target.path));
      if (node && !await confirmExposure(vault.tree, node)) {
        fill();
        return;
      }
    }
    await docs.writeProps(
      target.path,
      async (version) =>
        target.kind === "section"
          ? api.section.setProps.mutate({ path: sectionOf(target.path), patch, version })
          : api.doc.setProps.mutate({
              path: target.path,
              patch,
              // 轮到它时已经换了文章：读一次文件里现在的版本号（文章的属性必须核对版本号，文件没了不会凭空建一个）
              version: version ?? (await api.doc.read.query({ path: target.path })).version,
            }),
      applied,
      applied.title || undefined,
    );
    if (TREE_FIELDS.some((field) => field in patch)) {
      await vault.loadTree(true);
    }
    if (patch.private === true) {
      ui.success(
        isSection.value
          ? "目录已设为私有，下级内容一并受限。已上线的旧版仍需撤下"
          : "已设为私有。私有文章不会发布到博客。以前发布过的，旧页面还留在部署仓库里，下次发布时会提示删除",
      );
    }
  } catch (failure) {
    ui.error(messageOf(failure, "属性保存失败"));
    fill();
  } finally {
    busy.value = false;
  }
}

function onTitle(): void {
  const title = form.title.trim();
  if (title !== (docs.doc?.props.title ?? "")) {
    void update({ title: title || null }, { title: title || undefined });
  }
}

function onWeight(value: number | undefined | null): void {
  const weight = typeof value === "number" ? value : null;
  void update({ weight }, { weight: weight ?? undefined });
}

/** A-5：「AI 建议…」能不能用、不能用的原因，和命令面板里的一样 */
const organizeState = computed(() => availability("ai.organize"));
</script>

<template>
  <div class="properties">
    <ElAlert
      v-if="broken"
      type="error"
      :title="`front matter 格式有误，属性不能修改：${broken}`"
      :closable="false"
      show-icon
    />
    <ElForm
      label-position="left"
      :disabled="Boolean(broken) || busy"
      @submit.prevent
    >
      <div class="form-title">
        {{ isSection ? "目录" : "文章" }}
      </div>
      <div class="form-group">
        <ElFormItem label="标题">
          <ElInput
            v-model="form.title"
            :placeholder="docs.doc?.title"
            @change="onTitle"
          />
        </ElFormItem>
        <ElFormItem>
          <template #label>
            排序<small>weight，小的在前</small>
          </template>
          <ElInputNumber
            v-model="form.weight"
            :step="1"
            controls-position="right"
            @change="onWeight"
          />
        </ElFormItem>
        <template v-if="isSection">
          <ElFormItem>
            <template #label>
              默认展开<small>bookFlatSection</small>
            </template>
            <ElSwitch
              v-model="form.flat"
              @change="(value) => update({ flat: Boolean(value) }, { flat: Boolean(value) })"
            />
          </ElFormItem>
          <ElFormItem>
            <template #label>
              默认折叠<small>bookCollapseSection</small>
            </template>
            <ElSwitch
              v-model="form.collapse"
              @change="(value) => update({ collapse: Boolean(value) }, { collapse: Boolean(value) })"
            />
          </ElFormItem>
        </template>
      </div>
      <div class="form-title">
        发布
      </div>
      <div class="form-group">
        <ElFormItem>
          <template #label>
            可见性
          </template>
          <VisibilitySwitch
            v-model="form.private"
            :inherited="inherited"
            @change="(value) => update({ private: Boolean(value) }, { private: Boolean(value) })"
          />
        </ElFormItem>
      </div>
    </ElForm>
    <!-- A-5：AI 建议标题和目录 -->
    <div
      v-if="!isSection"
      class="ai-suggest"
    >
      <ElButton
        :disabled="Boolean(broken) || busy || organizeState !== true"
        :title="organizeState === true ? undefined : organizeState"
        @click="runCommand('ai.organize')"
      >
        <Sparkles class="icon" />
        AI 建议…
      </ElButton>
      <span class="hint">建议标题和目录，逐项勾选后应用</span>
      <ElButton
        :disabled="Boolean(broken) || busy"
        @click="runCommand('skill.extract')"
      >
        从本文提炼 Skill
      </ElButton>
    </div>
  </div>
</template>

<style scoped>
.properties > .el-alert {
  margin-bottom: 12px;
}

/* 右边栏窄：输入框不占满 */
.properties :deep(.el-input:not(.el-input-number .el-input)) {
  max-width: 180px;
}

.ai-suggest {
  display: flex;
  flex-direction: column;
  gap: 5px;
  margin-top: 14px;
}

.ai-suggest .icon {
  width: 14px;
  height: 14px;
  margin-right: 5px;
}

.ai-suggest .hint {
  color: var(--text-secondary);
  font-size: var(--font-size-tiny);
  text-align: center;
}
</style>
