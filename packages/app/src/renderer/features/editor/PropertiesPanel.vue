<script setup lang="ts">
import type { DocProps, DocPropsPatch } from "@sololog/core/contract";
import {
  ElAlert,
  ElButton,
  ElDatePicker,
  ElForm,
  ElFormItem,
  ElInput,
  ElInputNumber,
  ElOption,
  ElSelect,
  ElSwitch,
} from "element-plus";
import { computed, onMounted, reactive, ref, watch } from "vue";
import { api, messageOf } from "../../api/index.ts";
import { useDocStore } from "../../stores/doc.ts";
import { useUiStore } from "../../stores/ui.ts";
import { useVaultStore } from "../../stores/vault.ts";
import { availability, runCommand } from "../../shell/commands.ts";

/**
 * 文章属性（E-7～E-9）：改一项就立即写文件，只改 front matter 里这一个字段，正文的未保存修改不受影响。
 * 目录页显示目录属性（L-12）：标题、排序、默认展开、默认折叠、私有。首页没有属性（E-12）。
 */
const docs = useDocStore();
const vault = useVaultStore();
const ui = useUiStore();

const isSection = computed(() => docs.doc?.kind === "section");
const broken = computed(() => docs.doc?.frontMatterError);
const busy = ref(false);
const knownTags = ref<string[]>([]);

const form = reactive({
  title: "",
  weight: undefined as number | undefined,
  date: "",
  description: "",
  tags: [] as string[],
  private: false,
  flat: false,
  collapse: false,
});

function fill(): void {
  const props = docs.doc?.props;
  form.title = props?.title ?? "";
  form.weight = props?.weight;
  form.date = props?.date ?? "";
  form.description = props?.description ?? "";
  form.tags = [...(props?.tags ?? [])];
  form.private = props?.private ?? false;
  form.flat = props?.flat ?? false;
  form.collapse = props?.collapse ?? false;
}

watch(() => [docs.doc?.path, docs.doc?.version], fill, { immediate: true });

onMounted(async () => {
  try {
    knownTags.value = await api.vault.tags.query();
  } catch {
    knownTags.value = [];
  }
});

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
          ? "目录页已设为私有。目录里的文章要各自设为私有，Hugo 才不发布它们；发布前的检查会拦下没设私有的"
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

function onDate(value: string | null): void {
  void update({ date: value || null }, { date: value || undefined });
}

function onDescription(): void {
  const description = form.description.trim();
  if (description !== (docs.doc?.props.description ?? "")) {
    void update({ description: description || null }, { description: description || undefined });
  }
}

function onTags(value: string[]): void {
  const tags = [...new Set(value.map((tag) => tag.trim()).filter(Boolean))];
  void update({ tags }, { tags });
}

/** A-5：「AI 建议…」能不能用、不能用的原因（A-9：私有文章而设置里不让 AI 读时不能用），和命令面板里的一样 */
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
      label-position="top"
      :disabled="Boolean(broken) || busy"
      size="small"
      @submit.prevent
    >
      <ElFormItem label="标题">
        <ElInput
          v-model="form.title"
          :placeholder="docs.doc?.title"
          @change="onTitle"
        />
      </ElFormItem>
      <ElFormItem label="排序（weight，小的在前）">
        <ElInputNumber
          v-model="form.weight"
          :step="1"
          controls-position="right"
          @change="onWeight"
        />
      </ElFormItem>
      <template v-if="!isSection">
        <ElFormItem label="日期">
          <ElDatePicker
            v-model="form.date"
            type="datetime"
            value-format="YYYY-MM-DD HH:mm:ss"
            format="YYYY-MM-DD HH:mm:ss"
            placeholder="没有日期"
            @change="onDate"
          />
        </ElFormItem>
        <ElFormItem label="摘要">
          <ElInput
            v-model="form.description"
            type="textarea"
            :autosize="{ minRows: 2, maxRows: 6 }"
            @change="onDescription"
          />
        </ElFormItem>
        <ElFormItem label="标签">
          <ElSelect
            v-model="form.tags"
            multiple
            filterable
            allow-create
            default-first-option
            :reserve-keyword="false"
            placeholder="输入后回车添加"
            @change="onTags"
          >
            <ElOption
              v-for="tag in knownTags"
              :key="tag"
              :label="tag"
              :value="tag"
            />
          </ElSelect>
        </ElFormItem>
      </template>
      <template v-else>
        <ElFormItem label="默认展开（bookFlatSection）">
          <ElSwitch
            v-model="form.flat"
            @change="(value) => update({ flat: Boolean(value) }, { flat: Boolean(value) })"
          />
        </ElFormItem>
        <ElFormItem label="默认折叠（bookCollapseSection）">
          <ElSwitch
            v-model="form.collapse"
            @change="(value) => update({ collapse: Boolean(value) }, { collapse: Boolean(value) })"
          />
        </ElFormItem>
      </template>
      <ElFormItem :label="isSection ? '私有（目录页不发布；目录里的文章要各自设为私有）' : '私有（不发布到博客）'">
        <ElSwitch
          v-model="form.private"
          @change="(value) => update({ private: Boolean(value) }, { private: Boolean(value) })"
        />
      </ElFormItem>
    </ElForm>
    <!-- A-5：AI 建议标题、标签、摘要和目录 -->
    <div
      v-if="!isSection"
      class="ai-suggest"
    >
      <ElButton
        size="small"
        :disabled="Boolean(broken) || busy || organizeState !== true"
        :title="organizeState === true ? undefined : organizeState"
        @click="runCommand('ai.organize')"
      >
        AI 建议…
      </ElButton>
      <span class="hint">建议标题、标签、摘要和目录，逐项勾选后应用</span>
    </div>
  </div>
</template>

<style scoped>
.properties {
  padding: 4px 8px 16px;
}

.ai-suggest {
  display: flex;
  flex-direction: column;
  align-items: flex-start;
  gap: 4px;
  padding-top: 8px;
  border-top: 1px solid var(--separator);
}

.ai-suggest .hint {
  color: var(--text-tertiary);
  font-size: var(--font-size-tiny);
}

.properties :deep(.el-form-item__label) {
  color: var(--text-secondary);
  font-size: var(--font-size-tiny);
}

.properties :deep(.el-input-number),
.properties :deep(.el-date-editor),
.properties :deep(.el-select) {
  width: 100%;
}
</style>
