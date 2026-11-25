<script setup lang="ts">
import { commandInputs, DEFAULT_AI_SETTINGS, DEFAULT_ARTICLE_TEMPLATE } from "@sololog/core/contract";
import {
  ElAlert,
  ElButton,
  ElDialog,
  ElForm,
  ElFormItem,
  ElInput,
  ElMenu,
  ElMenuItem,
  ElRadioButton,
  ElRadioGroup,
} from "element-plus";
import { FolderCog, PenLine, Plug, Sparkles } from "lucide-vue-next";
import { type Component, computed, reactive, ref, watch } from "vue";
import { api, errorField, messageOf } from "../../api/index.ts";
import { useDocStore } from "../../stores/doc.ts";
import { useUiStore } from "../../stores/ui.ts";
import { useVaultStore } from "../../stores/vault.ts";
import type { AiForm } from "./aiForm.ts";
import AiPane from "./AiPane.vue";
import McpPane from "./McpPane.vue";

/**
 * 设置窗口，macOS「系统设置」的样子：左边是分类，右边是这一类的设置。
 * 「内容仓库」：四个路径（C-1）、知识库名称（C-7）、发布用的构建命令（C-4）；「写作」：文章模板（C-2）、图片策略（C-3）、收集箱（C-5）；
 * 「AI」：两个密钥（A-1，各自马上保存）、模型和向量服务（随「保存」一起存）、向量（A-8）、不读私有文章（A-9）；
 * 「外部工具」：登记 MCP 用的命令（C-8，只显示，没有要保存的）。
 */
const emit = defineEmits<{ saved: [vaultChanged: boolean] }>();
const ui = useUiStore();
const vault = useVaultStore();
const docs = useDocStore();

interface Section {
  id: string;
  label: string;
  icon: Component;
}

const sections: Section[] = [
  { id: "vault", label: "内容仓库", icon: FolderCog },
  { id: "writing", label: "写作", icon: PenLine },
  { id: "ai", label: "AI", icon: Sparkles },
  { id: "mcp", label: "外部工具", icon: Plug },
];
const current = ref("vault");

const form = reactive({
  vaultPath: "",
  vaultName: "",
  deployRepoPath: "",
  hugoProjectPath: "",
  buildCommand: "",
  backupRootPath: "",
  articleTemplate: "",
  imagePolicy: "repo" as "repo" | "command" | "inline",
  imageDir: "",
  uploadCommand: "",
  inboxDir: "",
});
/** 「AI」页的几项：单独一份，交给 AiPane 编辑 */
const aiForm = ref<AiForm>({
  aiModel: DEFAULT_AI_SETTINGS.model,
  embedModel: DEFAULT_AI_SETTINGS.embedModel,
  embedBaseUrl: DEFAULT_AI_SETTINGS.embedBaseUrl,
  excludePrivate: DEFAULT_AI_SETTINGS.excludePrivate,
});
type Field = keyof typeof form | keyof AiForm;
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
  backupRootPath: "backupRootPath",
  articleTemplate: "articleTemplate",
  "image.dir": "imageDir",
  "image.uploadCommand": "uploadCommand",
  inboxDir: "inboxDir",
  "ai.model": "aiModel",
  "ai.embedModel": "embedModel",
  "ai.embedBaseUrl": "embedBaseUrl",
};

/** 每项属于哪一页：出错时跳到那一页 */
const FIELD_SECTION: Record<Field, string> = {
  vaultPath: "vault",
  vaultName: "vault",
  deployRepoPath: "vault",
  hugoProjectPath: "vault",
  buildCommand: "vault",
  backupRootPath: "vault",
  articleTemplate: "writing",
  imagePolicy: "writing",
  imageDir: "writing",
  uploadCommand: "writing",
  inboxDir: "writing",
  aiModel: "ai",
  embedModel: "ai",
  embedBaseUrl: "ai",
  excludePrivate: "ai",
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
      backupRootPath: settings?.backupRootPath ?? "",
      articleTemplate: settings?.articleTemplate ?? DEFAULT_ARTICLE_TEMPLATE,
      imagePolicy: settings?.image.policy ?? "repo",
      imageDir: settings?.image.dir ?? "assets",
      uploadCommand: settings?.image.uploadCommand ?? "",
      inboxDir: settings?.inboxDir ?? "收集箱",
    });
    const ai = settings?.ai ?? DEFAULT_AI_SETTINGS;
    aiForm.value = { aiModel: ai.model, embedModel: ai.embedModel, embedBaseUrl: ai.embedBaseUrl, excludePrivate: ai.excludePrivate };
    clearErrors();
  },
);

async function pickFolder(field: "vaultPath" | "deployRepoPath" | "hugoProjectPath" | "backupRootPath", title: string): Promise<void> {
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
    backupRootPath: form.backupRootPath,
    articleTemplate: form.articleTemplate,
    image: { policy: form.imagePolicy, dir: form.imageDir, uploadCommand: form.uploadCommand },
    inboxDir: form.inboxDir,
    ai: {
      model: aiForm.value.aiModel,
      embedModel: aiForm.value.embedModel,
      embedBaseUrl: aiForm.value.embedBaseUrl,
      excludePrivate: aiForm.value.excludePrivate,
    },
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
  if (form.vaultPath.trim() !== before && !(await docs.confirmDiscard())) {
    return;
  }
  saving.value = true;
  try {
    const view = await vault.save(patch());
    ui.settingsOpen = false;
    const vaultChanged = view.settings.vaultPath !== before;
    // 换了仓库：保存成功了才丢掉未保存的修改（上面已经问过）；保存失败时修改还在
    if (vaultChanged) {
      docs.reset();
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
    width="720px"
    align-center
    class="settings-dialog"
  >
    <div class="settings">
      <ElMenu
        class="settings-nav"
        :default-active="current"
        @select="(id: string) => (current = id)"
      >
        <ElMenuItem
          v-for="section in sections"
          :key="section.id"
          :index="section.id"
        >
          <component
            :is="section.icon"
            class="nav-icon"
          />
          <span>{{ section.label }}</span>
        </ElMenuItem>
      </ElMenu>

      <ElForm
        class="settings-pane"
        label-position="top"
        @submit.prevent="save"
      >
        <template v-if="current === 'vault'">
          <p class="pane-note">
            设置只保存在这台电脑上，不进内容仓库。
          </p>
          <ElFormItem
            label="内容仓库（里面要有 docs 目录和首页 _index.md）"
            :error="errors.vaultPath"
          >
            <ElInput
              v-model="form.vaultPath"
              spellcheck="false"
              placeholder="例如：D:\document"
            >
              <template #append>
                <ElButton @click="pickFolder('vaultPath', '选择内容仓库')">
                  选择…
                </ElButton>
              </template>
            </ElInput>
          </ElFormItem>
          <ElFormItem
            label="知识库名称（左边栏顶部显示）"
            :error="errors.vaultName"
          >
            <ElInput
              v-model="form.vaultName"
              maxlength="60"
              show-word-limit
            />
          </ElFormItem>
          <ElFormItem
            label="部署仓库（发布用，可以不填）"
            :error="errors.deployRepoPath"
          >
            <ElInput
              v-model="form.deployRepoPath"
              spellcheck="false"
            >
              <template #append>
                <ElButton @click="pickFolder('deployRepoPath', '选择部署仓库')">
                  选择…
                </ElButton>
              </template>
            </ElInput>
          </ElFormItem>
          <ElFormItem
            label="Hugo 工程（发布用，可以不填）"
            :error="errors.hugoProjectPath"
          >
            <ElInput
              v-model="form.hugoProjectPath"
              spellcheck="false"
            >
              <template #append>
                <ElButton @click="pickFolder('hugoProjectPath', '选择 Hugo 工程')">
                  选择…
                </ElButton>
              </template>
            </ElInput>
          </ElFormItem>
          <ElFormItem
            label="构建命令（发布时在 Hugo 工程里执行；不要带 -D，私有文章会被构建进站点）"
            :error="errors.buildCommand"
          >
            <ElInput
              v-model="form.buildCommand"
              spellcheck="false"
              placeholder="hugo"
            />
          </ElFormItem>
          <ElFormItem
            label="备份目录（不存在时自动创建，可以不填）"
            :error="errors.backupRootPath"
          >
            <ElInput
              v-model="form.backupRootPath"
              spellcheck="false"
            >
              <template #append>
                <ElButton @click="pickFolder('backupRootPath', '选择备份目录')">
                  选择…
                </ElButton>
              </template>
            </ElInput>
          </ElFormItem>
        </template>

        <template v-else-if="current === 'writing'">
          <ElFormItem
            label="文章模板（新建文章时的 front matter；可用 {{title}}、{{date}}）"
            :error="errors.articleTemplate"
          >
            <ElInput
              v-model="form.articleTemplate"
              type="textarea"
              :autosize="{ minRows: 6, maxRows: 14 }"
              spellcheck="false"
              class="template-input"
            />
            <ElButton
              class="reset-template"
              size="small"
              text
              @click="form.articleTemplate = DEFAULT_ARTICLE_TEMPLATE"
            >
              恢复默认
            </ElButton>
          </ElFormItem>
          <ElFormItem label="图片（粘贴、拖进正文时）">
            <ElRadioGroup v-model="form.imagePolicy">
              <ElRadioButton value="repo">
                存入仓库
              </ElRadioButton>
              <ElRadioButton value="command">
                上传命令
              </ElRadioButton>
              <ElRadioButton value="inline">
                内嵌
              </ElRadioButton>
            </ElRadioGroup>
          </ElFormItem>
          <ElFormItem
            v-if="form.imagePolicy === 'repo'"
            label="图片目录（相对文章所在的目录；填 . 表示和文章放在一起）"
            :error="errors.imageDir"
          >
            <ElInput
              v-model="form.imageDir"
              spellcheck="false"
              placeholder="assets"
            />
          </ElFormItem>
          <ElFormItem
            v-if="form.imagePolicy === 'command'"
            label="上传命令（和 Typora 的自定义命令一样：图片路径加在最后，输出的最后一行是网址）"
            :error="errors.uploadCommand"
          >
            <ElInput
              v-model="form.uploadCommand"
              spellcheck="false"
              placeholder="例如：picgo upload"
            />
          </ElFormItem>
          <ElFormItem
            label="收集箱（快速记录存到这里；docs 下的目录，第一次用到时自动建好，目录页私有）"
            :error="errors.inboxDir"
          >
            <ElInput
              v-model="form.inboxDir"
              spellcheck="false"
              placeholder="收集箱"
            />
          </ElFormItem>
        </template>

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
        <div class="actions">
          <ElButton
            :disabled="saving"
            @click="ui.settingsOpen = false"
          >
            取消
          </ElButton>
          <ElButton
            type="primary"
            native-type="submit"
            :loading="saving"
          >
            保存
          </ElButton>
        </div>
      </ElForm>
    </div>
  </ElDialog>
</template>

<style scoped>
.settings {
  display: flex;
  min-height: 380px;
}

.settings-nav {
  --el-menu-item-height: 32px;
  --el-menu-bg-color: transparent;
  --el-menu-hover-bg-color: var(--hover);
  --el-menu-active-color: var(--accent);
  width: 168px;
  flex: none;
  border-right: 1px solid var(--separator);
  padding: 4px 8px 4px 0;
}

.settings-nav :deep(.el-menu-item) {
  gap: 8px;
  border-radius: var(--radius-sm);
  padding: 0 10px;
  font-size: var(--font-size-ui);
}

.settings-nav :deep(.el-menu-item.is-active) {
  background: var(--selected);
}

.nav-icon {
  width: 16px;
  height: 16px;
}

.settings-pane {
  flex: 1;
  min-width: 0;
  max-height: 64vh;
  overflow-y: auto;
  padding: 0 4px 0 24px;
}

.pane-note {
  margin: 0 0 16px;
  color: var(--text-secondary);
  font-size: var(--font-size-small);
}

.template-input :deep(textarea) {
  font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
  font-size: var(--font-size-small);
}

.reset-template {
  margin-top: 4px;
}

.pane-error {
  margin-bottom: 12px;
}

.actions {
  display: flex;
  justify-content: flex-end;
  gap: 8px;
  margin-top: 8px;
}
</style>
