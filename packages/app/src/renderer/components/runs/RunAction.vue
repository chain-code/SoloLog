<script setup lang="ts">
import type { ResourceDetail } from "@sololog/core/contract";
import { ElButton, ElDialog, ElInput } from "element-plus";
import { computed, onMounted } from "vue";
import { useResourcesStore } from "../../stores/resources.ts";
import { permissionLabels } from "../../stores/resourceUtils.ts";
import ResourcePicker from "../ResourcePicker.vue";
import RunPreview from "./RunPreview.vue";
import RunResult from "./RunResult.vue";
import { useRun } from "./useRun.ts";

const props = defineProps<{ detail: ResourceDetail; autoOpen?:boolean }>();
const library = useResourcesStore();
const run = useRun(library.binding, props.detail);
onMounted(()=>{if(props.autoOpen)void run.open();});
const { type, draft } = props.detail;
const title = type === "agent" ? "试用 Agent" : type === "skill" ? "使用 Skill" :
  type === "workflow" ? "准备运行" : draft?.tool?.kind === "url" ? "打开网站" : "使用工具";
const view = computed(() => run.view);
const done = computed(() => view.value?.state === "done");
const unknown = computed(() => view.value?.state === "unknown");
const current = computed(() => view.value?.steps[view.value.index]);
const confirmLabel = computed(() => {
  const step = view.value!.index + 1;
  if (view.value!.state === "failed") return "重试第 " + step + " 步";
  if (current.value?.url) return "确认打开网站";
  if (type === "skill") return "确认生成";
  if (type === "agent") return "确认试用";
  return current.value?.executor ? "确认执行第 " + step + " 步" : "确认本步产出";
});
</script>

<template>
  <ElButton
    v-if="!autoOpen"
    type="primary"
    :disabled="library.busy"
    @click="run.open"
  >
    {{ title }}
  </ElButton>
  <ElDialog
    :model-value="run.visible"
    :title="title + ' · ' + detail.title"
    width="min(620px, 94vw)"
    align-center
    append-to-body
    destroy-on-close
    :show-close="!run.busy"
    :close-on-click-modal="false"
    :before-close="run.close"
  >
    <div
      :key="view?.state + '-' + view?.index"
      class="run-content"
    >
      <template v-if="!view && type !== 'tool'">
        <div
          v-if="draft?.agent"
          class="panel"
        >
          <p v-if="detail.executionFiles">
            按当前客户端读取对应角色文件，权限与依赖沿用原件设置。
          </p>
          <template v-else>
            <b>角色职责</b> {{ draft.agent.role }}
          </template>
          <p>声明权限 {{ draft.agent.permissions.map(p => permissionLabels[p]).join("、") || "无" }}</p>
          <p>本次仅试用，不修改角色定义或安装状态。</p>
        </div>
        <div
          v-if="draft && type === 'skill'"
          class="panel"
        >
          <p v-if="draft.body">
            按 SKILL.md 正文生成文本，不运行包内脚本。
          </p>
          <template v-else>
            <b>预期结果</b> {{ draft.skill.result }}
            <p>按 {{ draft.skill.steps.length }} 个步骤生成文本，不运行包内脚本。</p>
          </template>
        </div>
        <label>
          {{ draft?.agent ? "本轮问题" : draft?.workflow ? "初始输入 · " + draft.workflow.input : "需要提供 · " + draft?.skill.inputs }}
          <ElInput
            v-model="run.input"
            type="textarea"
            aria-label="本次输入"
            placeholder="请补充本次输入"
            :disabled="run.busy"
            :rows="4"
          />
        </label>
        <div v-if="type === 'agent' || type === 'skill'">
          <ElButton
            v-if="run.reference && !run.busy"
            link
            @click="run.reference = null"
          >
            移除参考资料
          </ElButton>
          <ResourcePicker
            v-model="run.reference"
            label="附加参考资料"
            :types="['article']"
          />
        </div>
      </template>
      <RunResult
        v-else-if="view && done"
        :run="run"
        :view="view"
        @discard-review="run.appendix = null"
      />
      <RunPreview
        v-else-if="view"
        v-model="run.text"
        :view="view"
        :path="detail.path"
        :busy="run.busy"
        @reveal="run.reveal"
      />
      <p
        v-if="run.error"
        role="alert"
      >
        {{ run.error }}
      </p>
    </div>
    <template #footer>
      <div class="actions">
        <template v-if="run.busy">
          <span role="status">{{ run.progress || (run.running ? "正在执行…" : "处理中…") }}</span>
          <ElButton
            v-if="run.running"
            @click="run.stop"
          >
            停止运行
          </ElButton>
        </template>
        <template v-else>
          <ElButton
            v-if="view && type !== 'tool' && !unknown"
            text
            @click="run.adjust"
          >
            {{ !done && view.index ? "中止本轮" : "调整输入" }}
          </ElButton>
          <ElButton @click="run.close">
            {{ done || unknown || view?.index ? "关闭" : "取消" }}
          </ElButton>
          <ElButton
            v-if="!view && type !== 'tool'"
            type="primary"
            :disabled="!run.input.trim()"
            @click="run.prepare"
          >
            核对本次运行
          </ElButton>
          <template v-else-if="unknown">
            <ElButton @click="run.resolve(false)">
              核实未生效
            </ElButton>
            <ElButton
              type="primary"
              :disabled="view?.unknown === 'step' && !run.text.trim()"
              @click="run.resolve(true)"
            >
              核实已生效
            </ElButton>
          </template>
          <ElButton
            v-else-if="view && current && !view.blocked.length"
            type="primary"
            :disabled="!current.url && !run.text.trim()"
            @click="run.advance"
          >
            {{ confirmLabel }}
          </ElButton>
        </template>
      </div>
    </template>
  </ElDialog>
</template>

<style scoped>
.run-content { display:grid; gap:12px; max-height:65vh; overflow:auto; overflow-wrap:anywhere; line-height:1.6; }
.run-content :deep(p) { margin:4px 0; white-space:pre-wrap; }
.run-content :deep(.panel) { padding:10px 12px; border-radius:var(--radius-group); background:var(--group-bg); }
.run-content :deep(small) { color:var(--text-secondary); font-size:var(--font-size-small); }
.run-content :deep([role=alert]) { color:var(--danger-text); }
.actions { display:flex; align-items:center; gap:8px; justify-content:flex-end; flex-wrap:wrap; }
.actions .el-button { margin:0; }
.actions .is-text, .actions span { margin-right:auto; }
</style>
