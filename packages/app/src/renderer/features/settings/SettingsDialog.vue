<script setup lang="ts">
import { useWorkspaceStore } from "../../stores/workspace.ts";
import { useResourcesStore } from "../../stores/resources.ts";
import { commandInputs, defaultSettings, type ImageHost, type Settings } from "@sololog/core/contract";
import { type MenuInstance, ElAlert, ElButton, ElDialog, ElForm, ElFormItem, ElInput, ElMenu, ElMenuItem } from "element-plus";
import { Brain, Command, FolderCog, Globe, ImageUp, Sparkles, X } from "lucide-vue-next";
import { type Component, computed, reactive, ref, watch } from "vue";
import { useMemoryStore } from "../../stores/memory.ts";
import { api, errorField, messageOf } from "../../api/index.ts";
import { availability, keysOf, runCommand } from "../../shell/commands.ts";
import { useDocStore } from "../../stores/doc.ts";
import { type SettingsPage, useUiStore } from "../../stores/ui.ts";
import { useVaultStore } from "../../stores/vault.ts";
import AiPane from "./AiPane.vue";
import ImagePane from "./ImagePane.vue";
import McpPane from "./McpPane.vue";

/** CFG-01～03 各页共用保存和放弃。图床密钥仍由 ImagePane 单独保存。 */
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
  { id: "vault", label: "资料仓库", icon: FolderCog, tone: "blue" },
  { id: "image", label: "图床", icon: ImageUp, tone: "green" },
  { id: "ai", label: "AI 助手", icon: Sparkles, tone: "purple" },
  { id:"memory", label:"个人记忆", icon:Brain, tone:"blue" },
  { id: "site", label: "站点发布", icon: Globe, tone: "orange" },
];
/** 在哪一页：记在 ui 里，还没配图床时「打开设置」直接到「图床」页（E-10） */
const current = computed({
  get: () => ui.settingsPage,
  set: (page: SettingsPage) => {
    ui.settingsPage = page;
  },
});

const memory=useMemoryStore();
const nav=ref<MenuInstance>();
async function selectSection(id:SettingsPage){
  if(current.value===id) return;
  if(current.value==="memory" && !await memory.leaveModel()){
    nav.value?.updateActiveIndex(current.value);
    return;
  }
  current.value=id;
}
async function closeSettings(done?:()=>void){
  if(current.value==="memory" && !await memory.leaveModel()) return;
  ui.settingsOpen=false;
  done?.();
}
const currentLabel = computed(() => sections.find((section) => section.id === current.value)?.label ?? "");

const form = reactive({
  vaultPath: "",
  vaultName: "",
  deployRepoPath: "",
  hugoProjectPath: "",
  buildCommand: "",
  vaultUrl: "",
  deployRepoUrl: "",
});
/** 「图床」页的几项（不含密钥）：单独一份，交给 ImagePane 编辑 */
const imageForm = ref<ImageHost>(defaultSettings().imageHost);
/** 「AI」页的几项：单独一份，交给 AiPane 编辑 */
const aiForm = ref<Settings["ai"]>({ tool: "claude" });
const initial = ref("");
const dirty = computed(() => initial.value !== JSON.stringify(patch()));
const checking = ref<"vault" | "site" | "clone" | null>(null);
const report = ref<{ ok: boolean; message: string } | null>(null);
watch([form, current], () => {
  report.value = null;
});
type ImageField = Exclude<keyof ImageHost, "provider">;
type Field = keyof typeof form | ImageField;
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
  vaultUrl: "vaultUrl",
  deployRepoUrl: "deployRepoUrl",
  "imageHost.accessKeyId": "accessKeyId",
  "imageHost.bucket": "bucket",
  "imageHost.region": "region",
  "imageHost.path": "path",
  "imageHost.domain": "domain",
};

/** 每项属于哪一页：出错时跳到那一页 */
const FIELD_SECTION: Record<Field, SettingsPage> = {
  vaultPath: "vault",
  vaultName: "vault",
  vaultUrl: "vault",
  deployRepoPath: "site",
  deployRepoUrl: "site",
  hugoProjectPath: "site",
  buildCommand: "site",
  accessKeyId: "image",
  bucket: "image",
  region: "image",
  path: "image",
  domain: "image",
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
    const settings = vault.view?.settings ?? defaultSettings();
    for (const key of Object.keys(form) as (keyof typeof form)[]) {
      form[key] = settings[key];
    }
    imageForm.value = { ...settings.imageHost };
    aiForm.value = { ...settings.ai };
    initial.value = JSON.stringify(patch());
    report.value = null;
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
  return { ...form, imageHost: { ...imageForm.value }, ai: { ...aiForm.value } };
}

function handleError(failure: unknown) {
  const field = SERVER_FIELDS[errorField(failure) ?? ""];
  if (field) showError(field, messageOf(failure));
  else error.value = messageOf(failure);
}

async function check(action: "vault" | "site" | "clone") {
  checking.value = action;
  clearErrors();
  report.value = null;
  const { vaultPath, vaultUrl, deployRepoPath, deployRepoUrl, hugoProjectPath, buildCommand } = form;
  try {
    if (action === "site") {
      report.value = await api.settings.checkSite.mutate({ vaultPath, vaultUrl, deployRepoPath, deployRepoUrl, hugoProjectPath, buildCommand });
    } else {
      const result = action === "clone"
        ? await api.settings.clone.mutate({ vaultPath, vaultUrl })
        : await api.settings.checkVault.query({ vaultPath, vaultUrl });
      const message = vaultUrl.trim() ? `远端地址已核对，当前分支 ${result.branch}` : "本地文库可用。填写 Git 地址可核对远端和分支。";
      report.value = { ok: true, message: action === "clone" ? `已克隆到本机。保存后使用此仓库。\n${message}` : message };
    }
  } catch (failure) {
    handleError(failure);
  } finally {
    checking.value = null;
  }
}

function refresh() {
  if (runCommand("app.refresh")) ui.settingsOpen = false;
  else error.value = String(availability("app.refresh"));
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
  if (saving.value || checking.value) return;
  if(current.value==="memory" && !await memory.leaveModel()) return;
  clearErrors();
  if (!validate()) {
    return;
  }
  const before = vault.view?.settings.vaultPath ?? "";
  // C-1：换内容仓库受通用规则 3 约束
  if (form.vaultPath.trim() !== before && useResourcesStore().editing) {
    showError("vaultPath", "请先保存或取消正在编辑的资料，再切换仓库");
    return;
  }
  if (form.vaultPath.trim() !== before && (!await useWorkspaceStore().flushBeforeLeave() || !await docs.flushBeforeLeave())) {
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
    handleError(failure);
  } finally {
    saving.value = false;
  }
}
</script>

<template>
  <ElDialog
    v-model="ui.settingsOpen"
    title="设置"
    :before-close="(done:()=>void)=>closeSettings(done)"
    width="min(820px, 96vw)"
    :close-on-click-modal="!checking && !saving && !dirty"
    :close-on-press-escape="!checking && !saving"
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
          ref="nav"
          class="settings-nav"
          :default-active="current"
          @select="(id: string) => selectSection(id as SettingsPage)"
        >
          <ElMenuItem
            v-for="section in sections"
            :key="section.id"
            :index="section.id"
            :disabled="!!checking || saving"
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
        <ElButton
          text
          class="open-palette"
          aria-label="命令面板"
          :disabled="!!checking || saving || dirty"
          :title="dirty ? '请先保存设置' : undefined"
          @click="closeSettings(()=>runCommand('command.palette'))"
        >
          <Command :size="15" /> 命令面板 <kbd>{{ keysOf("command.palette") }}</kbd>
        </ElButton>
      </div>

      <div class="settings-main">
        <header class="settings-title">
          <span>{{ currentLabel }}</span>
          <ElButton
            class="close"
            text
            title="关闭（Esc）"
            aria-label="关闭设置"
            :disabled="!!checking || saving"
            @click="closeSettings()"
          >
            <X />
          </ElButton>
        </header>

        <ElForm
          id="settings-form"
          class="settings-pane"
          label-position="left"
          :disabled="!!checking || saving"
          @submit.prevent="save"
        >
          <template v-if="current === 'vault'">
            <div class="form-group">
              <ElFormItem
                label="Git 远端地址"
                :error="errors.vaultUrl"
              >
                <ElInput
                  v-model="form.vaultUrl"
                  spellcheck="false"
                  placeholder="HTTPS 或 SSH 地址，不含密码或令牌"
                />
              </ElFormItem>
              <ElFormItem :error="errors.vaultPath">
                <template #label>
                  本机目录<small>已有文库，或用于克隆的空目录</small>
                </template>
                <ElInput
                  v-model="form.vaultPath"
                  class="path-input"
                  spellcheck="false"
                  placeholder="例如：D:\document"
                />
                <ElButton @click="pickFolder('vaultPath', '选择资料仓库')">
                  选择…
                </ElButton>
              </ElFormItem>
              <ElFormItem :error="errors.vaultName">
                <template #label>
                  文库名称<small>左边栏顶部显示</small>
                </template>
                <ElInput
                  v-model="form.vaultName"
                  class="short-input"
                  maxlength="60"
                  show-word-limit
                />
              </ElFormItem>
            </div>
            <div class="check-actions">
              <ElButton
                :loading="checking === 'vault'"
                @click="check('vault')"
              >
                检查已有目录
              </ElButton>
              <ElButton
                :loading="checking === 'clone'"
                @click="check('clone')"
              >
                克隆到空目录
              </ElButton>
              <ElButton
                v-if="vault.ready && !dirty"
                @click="refresh"
              >
                重新读取全库
              </ElButton>
            </div>
          </template>

          <template v-else-if="current === 'site'">
            <div class="form-title">
              不发布时可留空工程、部署目录和地址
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
              <ElFormItem
                label="部署仓库地址"
                :error="errors.deployRepoUrl"
              >
                <ElInput
                  v-model="form.deployRepoUrl"
                  spellcheck="false"
                  placeholder="实际推送地址，不能与资料仓库相同"
                />
              </ElFormItem>
              <ElFormItem :error="errors.hugoProjectPath">
                <template #label>
                  Hugo 工程<small>发布时需要，六库从配置读取 baseURL</small>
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
                  构建命令<small>六库仅支持 hugo 或 hugo --minify，禁止构建草稿</small>
                </template>
                <ElInput
                  v-model="form.buildCommand"
                  class="short-input mono"
                  spellcheck="false"
                  placeholder="hugo"
                />
              </ElFormItem>
            </div>
            <ElButton
              class="check-actions"
              :loading="checking === 'site'"
              @click="check('site')"
            >
              检查发布配置
            </ElButton>
          </template>

          <slot
            v-else-if="current === 'memory' && ui.settingsOpen"
            name="memory"
          />
          <ImagePane
            v-else-if="current === 'image'"
            v-model:form="imageForm"
            :errors="errors"
          />
          <AiPane
            v-else-if="current === 'ai'"
            v-model:form="aiForm"
          />

          <ElAlert
            v-if="report"
            class="pane-error"
            :type="report.ok ? 'success' : 'warning'"
            :title="report.message"
            :closable="false"
            show-icon
          />

          <ElAlert
            v-if="error"
            class="pane-error"
            type="error"
            :title="error"
            :closable="false"
            show-icon
          />
        </ElForm>

        <footer
          v-if="current !== 'memory' || dirty"
          class="actions"
        >
          <span class="note">{{ dirty ? "有未保存的更改" : "设置只保存在这台电脑上" }}</span>
          <ElButton
            :disabled="saving || !!checking"
            @click="closeSettings()"
          >
            {{ dirty ? "放弃更改" : "取消" }}
          </ElButton>
          <ElButton
            type="primary"
            native-type="submit"
            form="settings-form"
            :loading="saving"
            :disabled="!!checking"
          >
            保存
          </ElButton>
        </footer>
      </div>
    </div>
  </ElDialog>

  <ElDialog
    v-model="ui.mcpOpen"
    title="MCP 服务"
    width="min(720px, 96vw)"
    align-center
    destroy-on-close
  >
    <McpPane class="mcp-dialog" />
  </ElDialog>
</template>

<style scoped>
.settings {
  display: flex;
  height: min(600px, 86vh);
}

.open-palette { margin-top: auto; padding: 0 8px; }
.open-palette :deep(> span) { width: 100%; gap: 6px; }
.open-palette kbd { margin-left: auto; font: inherit; font-size: var(--font-size-small); opacity: .65; }
.settings-side {
  display: flex;
  flex-direction: column;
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

.mcp-dialog {
  max-height: 72vh;
  overflow: auto;
}

.check-actions {
  margin-top: 16px;
}

.pane-error {
  margin-top: 12px;
  white-space: pre-line;
  overflow-wrap: anywhere;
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
