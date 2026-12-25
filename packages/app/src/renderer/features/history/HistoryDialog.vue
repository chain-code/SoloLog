<script setup lang="ts">
import type { Comparison, ComparedFile, ResourceRef, VersionEntry } from "@sololog/core/contract";
import { ElAlert, ElButton, ElDialog, ElEmpty, ElOption, ElSelect } from "element-plus";
import { computed, ref, watch } from "vue";
import { api, messageOf } from "../../api/index.ts";
import { confirmDanger } from "../../components/confirm.ts";
import DiffView from "../../components/DiffView.vue";
import { textPatch } from "../../components/textPatch.ts";
import { useDocStore } from "../../stores/doc.ts";
import { resourceKey, resourceRef } from "../../stores/resourceUtils.ts";
import { useResourcesStore } from "../../stores/resources.ts";
import { useUiStore } from "../../stores/ui.ts";
import { useVaultStore } from "../../stores/vault.ts";
import { useWorkspaceStore } from "../../stores/workspace.ts";

const catalog = useResourcesStore();
const workspace = useWorkspaceStore();
const vault = useVaultStore();
const docs = useDocStore();
const ui = useUiStore();
const visible = ref(false);
const selected = ref<ResourceRef | null>(null);
const row = computed(() => selected.value && catalog.lookup(selected.value));
const entries = ref<VersionEntry[]>([]);
const version = ref("");
const comparison = ref<Comparison & { binding:string; currentVersion:string }>();
const error = ref("");
const busy = ref(false);
const loading = ref(false);
let sequence = 0;

function release(plan = comparison.value) {
  if (!plan) return;
  if (plan === comparison.value) comparison.value = undefined;
  const { binding,token } = plan;
  // 关闭、切版及迟到的预览都释放，离线时由主进程限时回收。
  void api.library.release.mutate({binding,token}).catch(() => {});
}

async function show(target?:ResourceRef|null): Promise<void> {
  const binding=catalog.binding;
  if (!await workspace.flush()) return;
  await docs.save();
  if (docs.dirty) return;
  await catalog.refresh();
  if (catalog.binding!==binding) return;
  const current = target ?? catalog.items.find(item => item.type === "article" && item.path === docs.doc?.path);
  if(!current)return;
  selected.value = resourceRef(current);
  visible.value = true;
  await load();
}

async function load(): Promise<void> {
  const key = ++sequence;
  release();
  error.value = "";
  entries.value = [];
  version.value = "";
  const item = row.value;
  if (!item) {
    if (selected.value) error.value = "资料已失效，请重新选择";
    return;
  }
  loading.value = true;
  try {
    const results = await api.library.history.query({ binding:catalog.binding, ref:resourceRef(item) });
    if (key !== sequence) return;
    entries.value = results;
    version.value = results[0]?.id ?? "";
    if (version.value) await compare();
  } catch (failure) {
    if (key === sequence) error.value = messageOf(failure);
  } finally {
    if (key === sequence) loading.value = false;
  }
}

async function compare(): Promise<void> {
  const item = row.value;
  if (!item || !version.value) return;
  const key = ++sequence;
  release();
  const binding = catalog.binding;
  const entry = version.value;
  error.value = "";
  loading.value = true;
  try {
    const ref = resourceRef(item);
    const current = item.type === "tool" ? await api.library.detail.query({binding,ref}) : item;
    if (key !== sequence) return;
    const result = await api.library.compare.mutate({ binding,ref,version:current.version,entry });
    const plan = { ...result, binding, currentVersion:current.version };
    if (key === sequence) comparison.value = plan;
    else release(plan);
  } catch (failure) {
    if (key === sequence) error.value = messageOf(failure);
  } finally {
    if (key === sequence) loading.value = false;
  }
}

function patch(file: ComparedFile): string {
  return textPatch("当前版本", "所选版本", file.before?.text ?? "", file.after?.text ?? "");
}

async function restore(): Promise<void> {
  const plan = comparison.value;
  const item = row.value;
  if (!plan || !item || busy.value) return;
  const fields = plan.files.map(file => file.path).join("、");
  const scope = item.type === "article" ? "只还原正文，保留文章头" : "还原完整定义与原件，保留目录和可见性";
  if (!await confirmDanger(`${scope}。将覆盖「${item.title}」的 ${fields}。不修改安装副本和线上版本。`, "还原此版本？", "确认还原")) return;
  busy.value = true;
  try {
    const result = await api.library.restore.mutate({ binding:catalog.binding, token:plan.token, confirmed:true });
    await Promise.all([catalog.refresh(), workspace.refresh()]);
    if (catalog.detail && resourceKey(catalog.detail) === resourceKey(result)) catalog.accept(result);
    if (result.type === "article") {
      await vault.loadTree(true);
      if (docs.doc?.path === result.path) await docs.open(result.path);
    }
    visible.value = false;
    ui.success("已还原，保留还原前版本");
  } catch (failure) {
    error.value = messageOf(failure);
  } finally {
    busy.value = false;
  }
}
watch(() => catalog.binding, () => { visible.value = false; });
watch(visible, open => {
  if (open) return;
  sequence++;
  release();
  loading.value = false;
});
defineExpose({ show });
</script>

<template>
  <ElDialog
    v-model="visible"
    title="版本历史"
    width="min(990px, 92vw)"
    top="7vh"
    :close-on-click-modal="false"
  >
    <div
      class="controls"
      :inert="busy"
    >
      <strong>{{ row?.abilityInfo?.title || row?.title }}</strong>
      <ElSelect
        v-if="entries.length"
        v-model="version"
        aria-label="对照版本"
        @change="compare"
      >
        <ElOption
          v-for="entry in entries"
          :key="entry.id"
          :value="entry.id"
          :label="(entry.source === 'git' ? 'Git' : '会话') + ' · ' + entry.label"
        />
      </ElSelect>
    </div>
    <ElAlert
      v-if="error"
      type="error"
      :title="error"
      :closable="false"
    />
    <ElEmpty
      v-else-if="!row || !comparison?.files.length"
      :description="loading ? '正在读取版本…' : !row ? '请选择正式资料' : !entries.length ? '暂无更早版本' : '与当前版本一致'"
    />
    <section
      v-else
      class="comparison"
    >
      <article
        v-for="file in comparison.files"
        :key="file.path"
      >
        <h3>{{ file.path }}</h3>
        <DiffView
          v-if="file.before?.text !== undefined || file.after?.text !== undefined"
          :patch="patch(file)"
          layout="side-by-side"
          :labels="['当前版本','所选版本']"
        />
        <div
          v-else
          class="binary"
        >
          <section
            v-for="side in (['before','after'] as const)"
            :key="side"
          >
            <b>{{ side === "before" ? "当前版本" : "所选版本" }}</b>
            <p>{{ side === "before" ? comparison.currentVersion : entries.find(entry => entry.id === version)?.label }}</p>
            <template v-if="file[side]">
              <p>大小 · {{ file[side].size }} B</p>
              <p>校验值 · {{ file[side].digest }}</p>
            </template>
            <p v-else>
              无此文件
            </p>
          </section>
        </div>
      </article>
    </section>
    <template #footer>
      <ElButton @click="visible = false">
        关闭
      </ElButton>
      <ElButton
        type="primary"
        :disabled="!row || !comparison?.files.length"
        :loading="busy"
        @click="restore"
      >
        还原此版本
      </ElButton>
    </template>
  </ElDialog>
</template>

<style scoped>
.controls, .binary { display:flex; gap:16px; margin-bottom:12px; }
.controls .el-select, .binary section { min-width:0; flex:1; }
.binary section { padding:16px; background:var(--group-bg); border-radius:var(--radius); overflow-wrap:anywhere; }
.comparison { overflow:auto; max-height:57vh; }
h3 { font-size:var(--font-size-title); overflow-wrap:anywhere; }
</style>
