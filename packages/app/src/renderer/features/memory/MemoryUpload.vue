<script setup lang="ts">
import type { MemoryBackupInfo } from "@sololog/core/contract";
import { ElButton, ElDialog } from "element-plus";
import { ArrowLeft, ArrowRight, BookOpen, ChevronRight, CircleCheck, Database, FileArchive, FolderGit2,
  GitBranch, Info, LoaderCircle, ShieldAlert, TriangleAlert } from "lucide-vue-next";
import { computed, ref, shallowRef, watch } from "vue";
import { api, messageOf } from "../../api/index.ts";
import { confirmDanger } from "../../components/confirm.ts";
import { useMemoryStore } from "../../stores/memory.ts";
import { useUiStore } from "../../stores/ui.ts";
import { useVaultStore } from "../../stores/vault.ts";

const emit = defineEmits<{library:[]}>();
const memory = useMemoryStore();
const ui = useUiStore();
const vault = useVaultStore();
const choosing = ref(true);
const info = shallowRef<MemoryBackupInfo>();
const loading = ref(false);
const exporting = ref(false);
const error = ref("");
const root = computed(() => vault.view?.settings.vaultPath ?? "");
const branch = computed(() => info.value?.branch || vault.view?.settings.vaultBranch);
const file = computed(() => info.value?.backup);
const ignored = computed(() => info.value?.state === "ignored");
const ready = computed(() => info.value?.state === "changed" || info.value?.state === "pending");
const connected = computed(() => memory.ready && !memory.problem);
const missing = computed(() => {
  if (!vault.ready) return "请先在设置中连接资料库，再导出记忆包。";
  if (!memory.loading && !connected.value) return "请先接入本机 Hindsight，再导出记忆包。";
  return "";
});
const statusLabels = {
  missing:"待导出", ignored:"已导出到本机", changed:"已导出到资料库",
  pending:"已提交，待推送", synced:"没有待上传的变更", local:"已保存在本机",
};
const status = computed(() => {
  if (exporting.value) return memory.progress.busy ? memory.progress.stage : "正在导出";
  if (loading.value) return "正在读取记忆包";
  return info.value ? statusLabels[info.value.state] : "暂不可用";
});
const fileSize = computed(() => {
  const size = file.value?.size ?? 0;
  if (size < 1024) return size + " B";
  if (size < 1048576) return (size / 1024).toFixed(1) + " KB";
  return (size / 1048576).toFixed(2) + " MB";
});
const location = computed(() => {
  if (file.value) return file.value.file;
  const dir = info.value?.root ?? root.value;
  return dir ? dir.replace(/[\\/]+$/, "") + (dir.includes("\\") ? "\\" : "/") + "hindsight.zip" : "未设置资料库目录";
});
const canExport = computed(() => !!info.value && connected.value && !memory.loading && !memory.progress.busy && !loading.value);

let revision = 0;
watch([() => memory.choosing, root], () => {
  revision++;
  loading.value = false;
  if (!memory.choosing) return;
  choosing.value = true;
  info.value = undefined;
  error.value = "";
});
async function readInfo() {
  const key = ++revision;
  loading.value = true;
  try {
    const result = await api.memory.backupInfo.query();
    if (key === revision) info.value = result;
  } catch (failure) {
    if (key === revision) {
      info.value = undefined;
      error.value = messageOf(failure, "读取记忆包失败");
    }
  } finally {
    if (key === revision) loading.value = false;
  }
}
function show() {
  choosing.value = false;
  error.value = "";
  void memory.refresh();
  if (vault.ready) void readInfo();
  else info.value = undefined;
}
function review() {
  memory.choosing = false;
  emit("library");
}
async function generate() {
  const previous = info.value;
  const instance = memory.instance;
  if (exporting.value || !canExport.value || !previous || !await memory.flush()) return;
  if (previous.backup && !await confirmDanger(
    "新包校验通过后会替换资料库根目录中的 hindsight.zip。远端在上传后才会更新。",
    "覆盖现有记忆包？", "覆盖并导出")) return;
  if (previous !== info.value || instance !== memory.instance || exporting.value) return;
  exporting.value = true;
  error.value = "";
  try {
    const result = await api.memory.backup.mutate({
      instance, confirmed:true, binding:previous.binding, expected:previous.backup?.digest ?? null,
    });
    if (info.value === previous) info.value = result;
  } catch (failure) {
    error.value = messageOf(failure, "导出记忆包失败");
    await readInfo();
  } finally {
    exporting.value = false;
  }
}
</script>

<template>
  <ElDialog
    v-model="memory.choosing"
    :title="choosing ? '选择上传方式' : '导出记忆包'"
    align-center
    width="min(498px,94vw)"
    :close-on-click-modal="!exporting"
    :close-on-press-escape="!exporting"
    :show-close="!exporting"
  >
    <template v-if="choosing">
      <div class="repo-line">
        <FolderGit2 :size="16" />
        <b>资料库</b>
        <span>{{ root || "未设置" }}</span>
        <span class="grow" />
        <GitBranch
          v-if="branch"
          :size="14"
        />{{ branch }}
      </div>
      <div class="options">
        <ElButton
          text
          class="mode"
          aria-label="个人记忆"
          @click="show"
        >
          <i class="tile"><Database :size="20" /></i>
          <span class="mode-body"><b>个人记忆</b><small>先将记忆包导出到资料库，再核对上传。</small></span>
          <ChevronRight :size="17" />
        </ElButton>
        <ElButton
          text
          class="mode"
          aria-label="资料库"
          :disabled="!root"
          @click="review"
        >
          <i class="tile"><BookOpen :size="20" /></i>
          <span class="mode-body"><b>资料库</b><small>直接核对 Git 变更，包含已导出的记忆包。</small></span>
          <ChevronRight :size="17" />
        </ElButton>
      </div>
      <p class="choice-tip">
        <Info :size="14" />两种方式都上传到同一个 Git 仓库，不会发布站点。
      </p>
    </template>
    <template v-else>
      <div class="summary">
        <i class="tile large"><FileArchive :size="24" /></i>
        <div class="file-title">
          <div>
            <strong>hindsight.zip</strong>
            <span v-if="file">{{ fileSize }}</span>
          </div>
          <span>{{ location }}</span>
        </div>
      </div>
      <div class="facts">
        <div><span>导出范围</span><b>全部记忆库</b></div>
        <div>
          <span>保存位置</span>
          <b>{{ root ? "资料库根目录" : "未设置" }}
            <template v-if="branch">
              <em /><GitBranch :size="14" />{{ branch }}
            </template>
          </b>
        </div>
        <div v-if="file">
          <span>{{ file.version ? "导出时间" : "修改时间" }}</span>
          <b>{{ new Date(file.at).toLocaleString() }}</b>
        </div>
        <div aria-live="polite">
          <span>当前状态</span>
          <b :class="{ok:file && !ignored && !exporting, working:exporting}">
            <LoaderCircle
              v-if="exporting || loading"
              :size="15"
              class="spinning"
            />
            <CircleCheck
              v-else-if="file && !ignored"
              :size="15"
            />{{ status }}
          </b>
        </div>
      </div>
      <details
        v-if="file && !exporting"
        class="digest"
      >
        <summary><ChevronRight :size="13" />查看校验信息</summary>
        <div v-if="file.version">
          {{ file.version }} · ZIP 完整性校验通过
        </div>
        <code>SHA-256 {{ file.digest }}</code>
      </details>
      <div
        v-if="error || ignored || missing"
        class="notice"
        :class="{danger:!!error}"
        role="alert"
      >
        <TriangleAlert :size="17" />
        <span v-if="error">{{ error }}</span>
        <span v-else-if="ignored">hindsight.zip 已被 Git 忽略，未进入上传清单。请检查资料库的 .gitignore 规则。</span>
        <span v-else>
          {{ missing }}
          <ElButton
            v-if="vault.ready"
            link
            type="primary"
            @click="memory.choosing=false; ui.openSettings('memory')"
          >
            接入 Hindsight
          </ElButton>
        </span>
      </div>
      <div
        v-else
        class="notice"
      >
        <ShieldAlert :size="17" />
        <span>记忆包包含文档、附件、配置和运行记录。重新导出会覆盖同名文件，已提交的版本仍保留在 Git 历史中。</span>
      </div>
      <p
        v-if="!exporting && !ignored && info"
        class="hint"
      >
        <template v-if="ready">
          点「上传」可与其他资料变更一起核对。关闭后也能从「资料库」继续。
        </template>
        <template v-else>
          导出只写入本地目录。核对 Git 变更后再上传。
        </template>
      </p>
    </template>
    <template
      v-if="!choosing"
      #footer
    >
      <div class="actions">
        <ElButton
          link
          class="back"
          :disabled="exporting"
          @click="choosing=true"
        >
          <ArrowLeft :size="14" />返回
        </ElButton>
        <span class="grow" />
        <ElButton
          v-if="!file"
          :disabled="exporting"
          @click="memory.choosing=false"
        >
          关闭
        </ElButton>
        <ElButton
          :type="file ? 'default' : 'primary'"
          :loading="exporting"
          :disabled="!canExport"
          @click="generate"
        >
          {{ file ? "重新导出" : "导出记忆包" }}
        </ElButton>
        <ElButton
          v-if="file"
          type="primary"
          :disabled="!ready || exporting || loading"
          @click="review"
        >
          上传<ArrowRight :size="14" />
        </ElButton>
      </div>
    </template>
  </ElDialog>
</template>

<style scoped>
.repo-line,.summary,.choice-tip,.notice,.facts>div,.facts b,.file-title>div,.digest summary,.actions {
  display:flex;
  align-items:center;
}
.grow {flex:1;}
.repo-line {gap:7px;color:var(--text-secondary);font-size:12px;padding:0 0 16px;overflow-wrap:anywhere;}
.repo-line b,.repo-line svg,.notice svg,.choice-tip svg,.facts svg {flex:none;}
.repo-line b {font-weight:500;}
.repo-line b+span {color:var(--text);user-select:text;}
.options {border-radius:var(--radius-popover);overflow:hidden;border:1px solid var(--separator);}
.mode.el-button {width:100%;height:auto;padding:16px;text-align:left;white-space:normal;border-radius:0;}
.mode.el-button+.mode.el-button {margin:0;border-top:1px solid var(--separator);}
.mode :deep(>span) {width:100%;display:grid;grid-template-columns:auto 1fr auto;align-items:center;gap:14px;}
.mode:hover b,.mode:hover svg {color:var(--accent-text);}
.tile {display:grid;place-items:center;width:38px;height:38px;background:var(--accent-soft);color:var(--accent-text);border-radius:var(--radius-popover);flex:none;}
.tile.large {width:44px;height:44px;}
.mode-body {line-height:1.5;}
.mode-body b,.file-title strong {font-size:14px;font-weight:600;}
.mode-body small {display:block;margin-top:3px;font-size:12px;font-weight:400;color:var(--text-secondary);}
.choice-tip,.hint {font-size:12px;color:var(--text-secondary);line-height:1.65;margin:15px 0 0;}
.choice-tip {gap:7px;}
.summary {gap:13px;padding:4px 0 17px;}
.file-title>div {gap:3px 10px;margin-bottom:3px;flex-wrap:wrap;}
.file-title>span,.file-title div span {font-size:12px;color:var(--text-secondary);}
.file-title>span {user-select:text;overflow-wrap:anywhere;}
.file-title strong {font-size:15px;}
.facts {background:var(--group-bg);border-radius:var(--radius-group);padding:2px 14px;}
.facts>div {gap:13px;justify-content:space-between;padding:10px 0;}
.facts>div+div {border-top:1px solid var(--separator);}
.facts>div>span {color:var(--text-secondary);flex-shrink:0;}
.facts b {gap:5px;font-weight:500;text-align:right;font-variant-numeric:tabular-nums;overflow-wrap:anywhere;}
.facts em {height:12px;width:1px;background:var(--separator);margin:0 6px;}
.ok {color:var(--success-text);}
.working {color:var(--accent-text);}
.spinning {animation:spin 1s linear infinite;}
@keyframes spin {to {transform:rotate(360deg);}}
.digest {margin-top:10px;color:var(--text-secondary);font-size:12px;}
.digest summary {cursor:pointer;color:var(--accent-text);gap:4px;width:fit-content;}
.digest[open] svg {transform:rotate(90deg);}
.digest>div {margin-top:6px;}
.digest code {overflow-wrap:anywhere;font-size:11px;user-select:all;}
.notice {margin:14px 0 0;gap:9px;align-items:flex-start;font-size:12px;line-height:1.7;padding:10px 12px;color:var(--warning-text);background:var(--el-color-warning-light-9);border-radius:var(--radius-group);}
.notice svg {margin-top:2px;}
.notice.danger {color:var(--danger-text);background:var(--el-color-danger-light-9);}
.hint {margin-top:12px;}
.actions {border-top:1px solid var(--separator);padding-top:13px;}
.actions :deep(.el-button>span) {gap:6px;}
.actions .back {color:var(--text-secondary);padding-left:0;}
@media(max-width:480px) {
  .mode.el-button {padding:13px 10px;}
  .mode :deep(>span) {gap:10px;}
  .actions .el-button {padding-inline:8px;}
  .summary {gap:9px;}
}
</style>
