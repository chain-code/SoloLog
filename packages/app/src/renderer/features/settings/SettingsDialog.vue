<script setup lang="ts">
import { commandInputs, DEFAULT_ARTICLE_TEMPLATE, defaultSettings, type ImageHost } from "@sololog/core/contract";
import { ElAlert, ElButton, ElDialog, ElForm, ElFormItem, ElInput, ElMenu, ElMenuItem } from "element-plus";
import { FolderCog, ImageUp, PenLine, Plug, Sparkles, X } from "lucide-vue-next";
import { type Component, computed, reactive, ref, watch } from "vue";
import { api, errorField, messageOf } from "../../api/index.ts";
import { useDocStore } from "../../stores/doc.ts";
import { type SettingsPage, useUiStore } from "../../stores/ui.ts";
import { useVaultStore } from "../../stores/vault.ts";
import type { AiForm } from "./aiForm.ts";
import AiPane from "./AiPane.vue";
import ImagePane from "./ImagePane.vue";
import McpPane from "./McpPane.vue";

/**
 * 设置窗口：左边是分类，右边是这一类的设置（分组的表单，docs/architecture.md 1.7 节），「取消」「保存」固定在底部。
 * 「内容仓库」：三个路径（C-1）、知识库名称（C-7）、发布用的构建命令（C-4）；「写作」：文章模板（C-2）、收集箱（C-5）；
 * 「图床」：阿里云 OSS 的几项（C-3，随「保存」一起存；密钥点「保存密钥」马上存）；
 * 「AI」：用哪个 AI 工具（A-1，随「保存」一起存）、每个工具的「测试」；
 * 「MCP 服务」：在各家 AI 工具里登记 MCP 服务的写法（C-8，只显示，没有要保存的）。
 */
const emit = defineEmits<{ saved: [vaultChanged: boolean] }>();
const ui = useUiStore();
const vault = useVaultStore();
const docs = useDocStore();

interface Section {
  id: SettingsPage;
  label: string;
  icon: Component;
  /** 图标的底色（tokens.css 的 --tile-*） */
  tone: string;
}

const sections: Section[] = [
  { id: "vault", label: "内容仓库", icon: FolderCog, tone: "blue" },
  { id: "writing", label: "写作", icon: PenLine, tone: "orange" },
  { id: "image", label: "图床", icon: ImageUp, tone: "green" },
  { id: "ai", label: "AI", icon: Sparkles, tone: "purple" },
  { id: "mcp", label: "MCP 服务", icon: Plug, tone: "gray" },
];
/** 在哪一页：记在 ui 里，还没配图床时「打开设置」直接到「图床」页（E-10） */
const current = computed({
  get: () => ui.settingsPage,
  set: (page: SettingsPage) => {
    ui.settingsPage = page;
  },
});

/** 文章模板里会换成实际内容的（C-2） */
const TEMPLATE_FIELDS = "{{title}}、{{date}}";

const currentLabel = computed(() => sections.find((section) => section.id === current.value)?.label ?? "");

const form = reactive({
  vaultPath: "",
  vaultName: "",
  deployRepoPath: "",
  hugoProjectPath: "",
  buildCommand: "",
  articleTemplate: "",
  inboxDir: "",
});
/** 「图床」页的几项（不含密钥）：单独一份，交给 ImagePane 编辑 */
const imageForm = ref<ImageHost>(defaultSettings().imageHost);
/** 「AI」页的几项：单独一份，交给 AiPane 编辑 */
const aiForm = ref<AiForm>({ aiTool: "claude" });
type ImageField = Exclude<keyof ImageHost, "provider">;
type Field = keyof typeof form | ImageField | keyof AiForm;
const errors = reactive<Partial<Record<Field, string>>>({});
const error = ref("");
const saving = computed({
  get: () => ui.settingsSaving,
  set: (value: boolean) => {
    ui.settingsSaving = value;
  },
});

/** 主进程报错时 details.field 用的名字 → 表单里的项 */
const SERVER_FIELDS: Record<string, Field> = {
  vaultPath: "vaultPath",
  vaultName: "vaultName",
  deployRepoPath: "deployRepoPath",
  hugoProjectPath: "hugoProjectPath",
  buildCommand: "buildCommand",
  articleTemplate: "articleTemplate",
  inboxDir: "inboxDir",
  "imageHost.accessKeyId": "accessKeyId",
  "imageHost.bucket": "bucket",
  "imageHost.region": "region",
  "imageHost.path": "path",
  "imageHost.domain": "domain",
  "ai.tool": "aiTool",
};

/** 每项属于哪一页：出错时跳到那一页 */
const FIELD_SECTION: Record<Field, SettingsPage> = {
  vaultPath: "vault",
  vaultName: "vault",
  deployRepoPath: "vault",
  hugoProjectPath: "vault",
  buildCommand: "vault",
  articleTemplate: "writing",
  inboxDir: "writing",
  accessKeyId: "image",
  bucket: "image",
  region: "image",
  path: "image",
  domain: "image",
  aiTool: "ai",
};

function clearErrors(): void {
  for (const key of Object.keys(errors) as Field[]) {
    delete errors[key];
  }
  error.value = "";
}

function showError(field: Field, message: string): void {
  errors[field] = message;
  current.value = FIELD_SECTION[field];
}

watch(
  () => ui.settingsOpen,
  (open) => {
    if (!open) {
      return;
    }
    const settings = vault.view?.settings;
    Object.assign(form, {
      vaultPath: settings?.vaultPath ?? "",
      vaultName: settings?.vaultName ?? "",
      deployRepoPath: settings?.deployRepoPath ?? "",
      hugoProjectPath: settings?.hugoProjectPath ?? "",
      buildCommand: settings?.buildCommand ?? "hugo",
      articleTemplate: settings?.articleTemplate ?? DEFAULT_ARTICLE_TEMPLATE,
      inboxDir: settings?.inboxDir ?? "收集箱",
    });
    imageForm.value = { ...(settings?.imageHost ?? defaultSettings().imageHost) };
    aiForm.value = { aiTool: settings?.ai.tool ?? "claude" };
    clearErrors();
  },
);

async function pickFolder(field: "vaultPath" | "deployRepoPath" | "hugoProjectPath", title: string): Promise<void> {
  try {
    const folder = await api.settings.pickFolder.mutate({ title });
    if (folder) {
      form[field] = folder;
    }
  } catch (failure) {
    error.value = messageOf(failure, "打开文件夹选择器失败");
  }
}

function patch() {
  return {
    vaultPath: form.vaultPath,
    vaultName: form.vaultName,
    deployRepoPath: form.deployRepoPath,
    hugoProjectPath: form.hugoProjectPath,
    buildCommand: form.buildCommand,
    articleTemplate: form.articleTemplate,
    imageHost: { ...imageForm.value },
    inboxDir: form.inboxDir,
    ai: { tool: aiForm.value.aiTool },
  };
}

/** 先用和主进程同一份 schema 校验；路径能不能用由主进程检查 */
function validate(): boolean {
  const parsed = commandInputs["settings.save"].safeParse(patch());
  if (parsed.success) {
    return true;
  }
  for (const issue of parsed.error.issues) {
    const field = SERVER_FIELDS[issue.path.join(".")] ?? SERVER_FIELDS[String(issue.path[0])];
    if (field && !errors[field]) {
      showError(field, issue.message);
    }
  }
  return false;
}

async function save(): Promise<void> {
  clearErrors();
  if (!validate()) {
    return;
  }
  const before = vault.view?.settings.vaultPath ?? "";
  // C-1：换内容仓库受通用规则 3 约束
  if (form.vaultPath.trim() !== before && !(await docs.flushBeforeLeave())) {
    return;
  }
  saving.value = true;
  try {
    const view = await vault.save(patch());
    ui.settingsOpen = false;
    const vaultChanged = view.settings.vaultPath !== before;
    // 换了仓库：保存成功了才关掉旧仓库的文章（上面已经先存过、存不进去时问过）；保存失败时修改还在
    if (vaultChanged) {
      docs.close();
    }
    emit("saved", vaultChanged);
  } catch (failure) {
    const field = SERVER_FIELDS[errorField(failure) ?? ""];
    if (field) {
      showError(field, messageOf(failure));
    } else {
      error.value = messageOf(failure, "保存设置失败");
    }
  } finally {
    saving.value = false;
  }
}
</script>

<template>
  <ElDialog
    v-model="ui.settingsOpen"
    title="设置"
    width="820px"
    align-center
    class="settings-dialog"
    :show-close="false"
  >
    <div class="settings">
      <div class="settings-side">
        <div class="settings-heading">
          设置
        </div>
        <ElMenu
          class="settings-nav"
          :default-active="current"
          @select="(id: string) => (current = id as SettingsPage)"
        >
          <ElMenuItem
            v-for="section in sections"
            :key="section.id"
            :index="section.id"
          >
            <span
              class="tile"
              :style="{ background: `var(--tile-${section.tone})` }"
            >
              <component :is="section.icon" />
            </span>
            <span>{{ section.label }}</span>
          </ElMenuItem>
        </ElMenu>
      </div>

      <div class="settings-main">
        <header class="settings-title">
          <span>{{ currentLabel }}</span>
          <ElButton
            class="close"
            text
            title="关闭（Esc）"
            aria-label="关闭设置"
            @click="ui.settingsOpen = false"
          >
            <X />
          </ElButton>
        </header>

        <ElForm
          id="settings-form"
          class="settings-pane"
          label-position="left"
          @submit.prevent="save"
        >
          <template v-if="current === 'vault'">
            <div class="form-title">
              知识库
            </div>
            <div class="form-group">
              <ElFormItem :error="errors.vaultPath">
                <template #label>
                  内容仓库<small>里面要有 docs 目录和首页 _index.md</small>
                </template>
                <ElInput
                  v-model="form.vaultPath"
                  class="path-input"
                  spellcheck="false"
                  placeholder="例如：D:\document"
                />
                <ElButton @click="pickFolder('vaultPath', '选择内容仓库')">
                  选择…
                </ElButton>
              </ElFormItem>
              <ElFormItem :error="errors.vaultName">
                <template #label>
                  知识库名称<small>左边栏顶部显示</small>
                </template>
                <ElInput
                  v-model="form.vaultName"
                  class="short-input"
                  maxlength="60"
                  show-word-limit
                />
              </ElFormItem>
            </div>
            <div class="form-title">
              发布
            </div>
            <div class="form-group">
              <ElFormItem :error="errors.deployRepoPath">
                <template #label>
                  部署仓库<small>可以不填</small>
                </template>
                <ElInput
                  v-model="form.deployRepoPath"
                  class="path-input"
                  spellcheck="false"
                />
                <ElButton @click="pickFolder('deployRepoPath', '选择部署仓库')">
                  选择…
                </ElButton>
              </ElFormItem>
              <ElFormItem :error="errors.hugoProjectPath">
                <template #label>
                  Hugo 工程<small>可以不填</small>
                </template>
                <ElInput
                  v-model="form.hugoProjectPath"
                  class="path-input"
                  spellcheck="false"
                />
                <ElButton @click="pickFolder('hugoProjectPath', '选择 Hugo 工程')">
                  选择…
                </ElButton>
              </ElFormItem>
              <ElFormItem :error="errors.buildCommand">
                <template #label>
                  构建命令<small>在 Hugo 工程里执行；不要带 -D，私有文章会被构建进站点</small>
                </template>
                <ElInput
                  v-model="form.buildCommand"
                  class="short-input mono"
                  spellcheck="false"
                  placeholder="hugo"
                />
              </ElFormItem>
            </div>
          </template>

          <template v-else-if="current === 'writing'">
            <ElFormItem
              class="is-block"
              label="文章模板"
              label-position="top"
              :error="errors.articleTemplate"
            >
              <ElInput
                v-model="form.articleTemplate"
                type="textarea"
                :autosize="{ minRows: 6, maxRows: 14 }"
                spellcheck="false"
                class="mono"
              />
              <div class="template-foot">
                <span>新建文章时的 front matter；可用 {{ TEMPLATE_FIELDS }}</span>
                <ElButton
                  link
                  type="primary"
                  @click="form.articleTemplate = DEFAULT_ARTICLE_TEMPLATE"
                >
                  恢复默认
                </ElButton>
              </div>
            </ElFormItem>
            <div class="form-group">
              <ElFormItem :error="errors.inboxDir">
                <template #label>
                  收集箱<small>AI 对话存成文章时默认放这里；docs 下的目录，第一次用到时自动建好，目录页私有</small>
                </template>
                <ElInput
                  v-model="form.inboxDir"
                  class="short-input"
                  spellcheck="false"
                  placeholder="收集箱"
                />
              </ElFormItem>
            </div>
          </template>

          <ImagePane
            v-else-if="current === 'image'"
            v-model:form="imageForm"
            :errors="errors"
          />
          <AiPane
            v-else-if="current === 'ai'"
            v-model:form="aiForm"
            :errors="errors"
          />
          <McpPane v-else />

          <ElAlert
            v-if="error"
            class="pane-error"
            type="error"
            :title="error"
            :closable="false"
            show-icon
          />
        </ElForm>

        <footer class="actions">
          <span class="note">设置只保存在这台电脑上，不进内容仓库</span>
          <ElButton
            :disabled="saving"
            @click="ui.settingsOpen = false"
          >
            取消
          </ElButton>
          <ElButton
            type="primary"
            native-type="submit"
            form="settings-form"
            :loading="saving"
          >
            保存
          </ElButton>
        </footer>
      </div>
    </div>
  </ElDialog>
</template>

<style scoped>
.settings {
  display: flex;
  height: min(600px, 86vh);
}

.settings-side {
  width: 190px;
  flex: none;
  padding: 14px 10px;
  border-right: 1px solid var(--separator);
  background: var(--group-bg);
}

.settings-heading {
  padding: 0 8px;
  margin-bottom: 10px;
  font-size: var(--font-size-title);
  font-weight: 600;
}

.settings-nav {
  --el-menu-item-height: 32px;
  --el-menu-base-level-padding: 8px;
  --el-menu-bg-color: transparent;
  --el-menu-hover-bg-color: var(--hover);
  --el-menu-text-color: var(--text);
  --el-menu-hover-text-color: var(--text);
  --el-menu-active-color: var(--text-on-accent);
  border-right: 0;
}

.settings-nav :deep(.el-menu-item) {
  gap: 8px;
  border-radius: var(--radius);
}

.settings-nav :deep(.el-menu-item.is-active) {
  background: var(--accent);
}

.tile {
  display: grid;
  width: 20px;
  height: 20px;
  flex: none;
  place-items: center;
  border-radius: var(--radius-small);
  color: var(--text-on-accent);
}

.tile svg {
  width: 13px;
  height: 13px;
}

.settings-main {
  display: flex;
  flex: 1;
  flex-direction: column;
  min-width: 0;
}

.settings-title {
  display: flex;
  align-items: center;
  flex: none;
  padding: 11px 11px 4px 20px;
  font-size: var(--font-size-title);
  font-weight: 600;
}

.close {
  width: 26px;
  margin-left: auto;
  padding: 0;
  color: var(--icon);
}

.close svg {
  width: 16px;
  height: 16px;
}

.settings-pane {
  flex: 1;
  min-height: 0;
  overflow-y: auto;
  padding: 8px 20px 20px;
}

.path-input {
  width: auto;
  flex: 1;
  min-width: 160px;
}

.short-input {
  width: 260px;
}

.mono :deep(input),
.mono :deep(textarea) {
  font-family: var(--font-mono);
  font-size: var(--font-size-small);
}

.is-block :deep(.el-form-item__label) {
  margin: 0 2px 6px;
  color: var(--text-secondary);
  font-size: var(--font-size-small);
  font-weight: 600;
}

.template-foot {
  display: flex;
  align-items: center;
  justify-content: space-between;
  width: 100%;
  margin: 2px 2px 0;
  color: var(--text-secondary);
  font-size: var(--font-size-tiny);
}

.pane-error {
  margin-top: 12px;
}

.actions {
  display: flex;
  align-items: center;
  flex: none;
  padding: 12px 20px;
  border-top: 1px solid var(--separator);
}

.actions .note {
  flex: 1;
  color: var(--text-secondary);
  font-size: var(--font-size-tiny);
}
</style>

<!-- 对话框挂在 body 下，scoped 样式够不着它自己的头和内容 -->
<style>
.settings-dialog {
  overflow: hidden;
}

.settings-dialog > .el-dialog__header {
  display: none;
}

.settings-dialog > .el-dialog__body {
  padding: 0;
}
</style>
