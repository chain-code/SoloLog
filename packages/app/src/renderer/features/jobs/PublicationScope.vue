<script setup lang="ts">
import { LIBRARIES } from "@sololog/core/contract";
import { useObjectUrl } from "@vueuse/core";
import { ElAlert, ElButton, ElCheckbox, ElCheckboxGroup, ElDialog } from "element-plus";
import { computed, onBeforeUnmount, onMounted, ref, shallowRef } from "vue";
import { api, messageOf } from "../../api/index.ts";
import { useVaultStore } from "../../stores/vault.ts";
import { usePublication } from "./usePublication.ts";

const props = defineProps<{ binding: string; busy: boolean; saveResource: () => Promise<void> }>();
const vault = useVaultStore();
const scope = usePublication(props.binding, props.saveResource);
const loading = ref(true);
const issue = ref("");
const plan = computed(() => scope.review);
const columns = computed(() => LIBRARIES.map(column => ({
  ...column, count: scope.counts.find(row => row.library === column.key),
})));
const groups = { items: "本次更新", reused: "沿用上版", withdrawn: "强制撤下" };
const artifacts = computed(() => [
  { label: "上版部署文件", paths: plan.value?.previous ?? [] },
  { label: "计划内移除", paths: plan.value?.removed ?? [] },
  { label: "计划外残留", paths: plan.value?.stale ?? [], warning: true },
].filter(group => group.paths.length));
const changes = { added: "新增", changed: "变化", same: "未变" };
const titles = Object.fromEntries(LIBRARIES.map(column => [column.key, column.title]));

const ready = computed(() => {
  const settings = vault.view?.settings;
  return !!(settings?.hugoProjectPath && settings.deployRepoPath && settings.buildCommand && scope.selected.length && !loading.value);
});

onMounted(async () => {
  try {
    await scope.load();
  } catch (error) {
    issue.value = messageOf(error, "读取公开范围失败");
  } finally {
    loading.value = false;
  }
});
onBeforeUnmount(scope.adjust);

const exampleOpen = ref(false);
const example = shallowRef<Blob>();
const exampleUrl = useObjectUrl(example);

async function preview():Promise<void> {
  loading.value = true;
  issue.value = "";
  try {
    await scope.advance(true);
  } catch (error) {
    issue.value = messageOf(error,"检查公开范围失败");
  } finally {
    loading.value = false;
  }
}

async function showExample(): Promise<void> {
  issue.value = "";
  try {
    example.value = new Blob([await api.publish.example.query()], { type: "text/html;charset=utf-8" });
    exampleOpen.value = true;
  } catch (error) {
    issue.value = messageOf(error, "读取只读站点示例失败");
  }
}

const target = computed(() => plan.value && `${plan.value.target} · ${plan.value.branch}`);
defineExpose({ ready, target, label: computed(() => scope.label), advance: scope.advance });
</script>

<template>
  <section class="publication">
    <header>
      <strong>{{ plan ? "核对公开范围" : "本次更新的栏目" }}</strong>
      <ElButton
        v-if="plan"
        link
        type="primary"
        :disabled="busy"
        @click="scope.adjust"
      >
        调整栏目
      </ElButton>
      <ElButton
        link
        type="primary"
        @click="showExample"
      >
        查看只读站点示例
      </ElButton>
    </header>
    <ElAlert
      v-if="issue"
      type="error"
      :title="issue"
      @close="issue = ''"
    />
    <template v-if="!plan">
      <p>按已保存的公开开关发布。未选栏目沿用上版，已转私有、失权或删除的内容仍会撤下。</p>
      <ElButton
        link
        type="primary"
        :disabled="busy || !ready"
        @click="preview"
      >
        检查公开范围
      </ElButton>
      <ElCheckboxGroup
        v-model="scope.selected"
        class="columns"
        aria-label="本次更新的栏目"
        :disabled="busy || loading"
      >
        <div
          v-for="column in columns"
          :key="column.key"
          class="choice"
        >
          <ElCheckbox :value="column.key">
            {{ column.title }}
          </ElCheckbox>
          <span v-if="column.count">公开 {{ column.count.visible }} · 私有 {{ column.count.excluded }}</span>
        </div>
      </ElCheckboxGroup>
      <p>检查前先保存当前编辑。尚未上传的已保存资料也会一并核对。</p>
    </template>
    <template v-else>
      <p>构建命令 · {{ plan.command }}</p>
      <p>{{ plan.theme }}{{ plan.appearance ? " · 主题有变化，请核对全站展示" : "" }}</p>
      <p
        v-if="plan.notice"
        class="notice"
      >
        {{ plan.notice }}
      </p>
      <p
        v-if="plan.fullReview"
        class="notice"
      >
        无法沿用缺失的上版记录。切换后会更新全部六栏。
      </p>
      <template v-else>
        <strong>最终公开 {{ plan.items.length + plan.reused.length }} 项</strong>
        <div class="summary">
          <span
            v-for="(title, key) in groups"
            :key="key"
          >
            {{ title }} {{ plan[key].length }}
          </span>
        </div>
        <details
          v-for="(title, key) in groups"
          :key="key"
          :open="plan[key].length > 0"
        >
          <summary>{{ title }}（{{ plan[key].length }}）</summary>
          <div
            v-for="item in plan[key]"
            :key="item.route"
            class="item"
          >
            <span>{{ titles[item.library] }}</span>
            <div>{{ item.title }} <span v-if="item.change">· {{ changes[item.change] }}</span></div>
            <span>{{ item.route || "/" }}</span>
          </div>
        </details>
        <details open>
          <summary>栏目与排除原因</summary>
          <div
            v-for="row in plan.counts"
            :key="row.library"
            class="item"
          >
            <span>{{ titles[row.library] }}</span>
            <div>{{ plan.selected.includes(row.library) ? "已选" : "未选" }} · 排除 {{ row.excluded }}</div>
            <span>{{ row.reasons.join("、") }}</span>
          </div>
        </details>
      </template>
      <details
        v-for="group in artifacts"
        :key="group.label"
        open
        :class="{ notice: group.warning }"
      >
        <summary>{{ group.label }}（{{ group.paths.length }}）</summary>
        <p
          v-for="file in group.paths"
          :key="file"
        >
          {{ file }}
        </p>
      </details>
      <p>只交付公开正文和说明，排除待办、私人备注、工具原件、内部指令和本机项目。撤下内容仍可能留在 Git 历史、缓存或外部图床。</p>
    </template>
    <ElDialog
      v-model="exampleOpen"
      title="只读站点示例"
      width="92vw"
      align-center
      append-to-body
      destroy-on-close
      @closed="example = undefined"
    >
      <p>示例仅供对照版式。本次构建仍须通过私有检查。</p>
      <iframe
        title="只读站点示例"
        sandbox=""
        :src="exampleUrl"
      />
    </ElDialog>
  </section>
</template>

<style scoped>
.publication {
  margin: 12px 0;
  font-size: var(--font-size-small);
  overflow-wrap: anywhere;
  user-select: text;
}
header, .choice, .summary {
  display: flex;
  gap: 10px;
  align-items: center;
  justify-content: space-between;
}
header strong { margin-right: auto; }
p, .publication span { color: var(--text-secondary); }
p { margin: 6px 0; }
.notice { color: var(--warning-text); }
.columns, .summary {
  margin: 8px 0;
  padding: 8px 14px;
  border-radius: var(--radius-group);
  background: var(--group-bg);
  box-shadow: var(--shadow-group);
  font-size: var(--font-size-small);
}
.columns {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(250px, 1fr));
  column-gap: 28px;
}
.choice .el-checkbox { margin-right: 0; }
details { margin: 6px 0; }
summary { cursor: pointer; font-weight: 600; }
.item {
  display: grid;
  grid-template-columns: 80px 1fr 1.4fr;
  gap: 8px;
  margin: 4px 16px;
}
iframe { display: block; width: 100%; height: 72vh; border: none; }
</style>
