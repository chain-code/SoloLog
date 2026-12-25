<script setup lang="ts">
import { aiEffortName, AI_TOOL_INFO, AI_TOOLS, aiModel, supportsAiOptions, type AiEffort, type AiTestResult, type AiTool, type Settings } from "@sololog/core/contract";
import { ElAlert, ElButton, ElFormItem, ElOption, ElRadio, ElRadioGroup, ElSelect, ElTag } from "element-plus";
import { computed, onMounted, reactive, ref } from "vue";
import { api, messageOf } from "../../api/index.ts";
import { useAssistantStore } from "../../stores/assistant.ts";

/**
 * 设置的「AI 助手」页（A-1、AI-03）：三个命令行工具各一张卡片（名字、出品方、命令、找没找到和版本），选一个，跟着设置窗口的「保存」走；
 * 每个都能「测试」（发一句最短的话，会用掉一点额度）。打开这一页时重新找一遍命令（docs/architecture.md 7.1 节）。
 */
const form = defineModel<Settings["ai"]>("form", { required: true });
const assistant = useAssistantStore();
const models = computed(() => assistant.status?.tools.find(item => item.tool === form.value.tool)?.models ?? []);
const efforts = computed(() => aiModel(assistant.status, form.value.tool, form.value.model)?.efforts ?? []);

function selectModel(model: string): void {
  form.value = model ? { tool: form.value.tool, model } : { tool: form.value.tool };
}

function selectEffort(effort: AiEffort | ""): void {
  if (effort) form.value.effort = effort;
  else delete form.value.effort;
}

const finding = ref(true);
const testing = reactive<Record<AiTool, boolean>>({ claude: false, codex: false, dsh: false });
const results = reactive<Record<AiTool, AiTestResult | null>>({ claude: null, codex: null, dsh: null });

const tools = computed(() =>
  AI_TOOLS.map((tool) => ({ tool, ...AI_TOOL_INFO[tool], status: assistant.status?.tools.find((item) => item.tool === tool) ?? null })),
);

onMounted(async () => {
  await assistant.refreshStatus(true);
  finding.value = false;
});

/** 测试用的是这张卡片的工具（不管选没选、保没保存）；测完再看一次找没找到（测试时重新找过） */
async function test(tool: AiTool): Promise<void> {
  testing[tool] = true;
  results[tool] = null;
  try {
    results[tool] = await api.ai.test.mutate(tool === form.value.tool ? { ...form.value } : { tool });
  } catch (failure) {
    results[tool] = { ok: false, message: messageOf(failure, "测试失败") };
  } finally {
    await assistant.refreshStatus();
    testing[tool] = false;
  }
}
</script>

<template>
  <p class="pane-note">
    使用本机客户端的登录和额度。调用 AI 时，问题、选中文字和查到的笔记（含私有文章）会发送给所选客户端的服务。
  </p>
  <ElRadioGroup
    v-model="form.tool"
    class="form-group tool-list"
    aria-label="AI 工具"
    @change="selectModel('')"
  >
    <div
      v-for="item in tools"
      :key="item.tool"
      class="tool-card"
      :data-tool="item.tool"
    >
      <div class="tool-row">
        <ElRadio :value="item.tool">
          {{ item.name }}
        </ElRadio>
        <span class="about">
          <span class="maker">{{ item.maker }}</span>
          <code class="command">{{ item.command }}</code>
          <span
            v-if="item.status?.path && item.status.version"
            class="version"
          >{{ item.status.version }}</span>
        </span>
        <ElTag
          v-if="finding && !item.status"
          type="info"
        >
          正在找…
        </ElTag>
        <ElTag
          v-else-if="item.status?.path"
          type="success"
          class="found"
        >
          已找到
        </ElTag>
        <ElTag
          v-else
          type="info"
          class="missing"
        >
          没找到命令
        </ElTag>
        <ElButton
          class="test"
          :loading="testing[item.tool]"
          @click="test(item.tool)"
        >
          测试
        </ElButton>
      </div>
      <p
        v-if="item.status?.path && item.status.outsidePath"
        class="hint"
      >
        在安装目录里找到（不在 PATH 里）
      </p>
      <p
        v-if="item.tool === 'dsh'"
        class="hint"
      >
        DeepSeek Harness 的命令行方式用不了桌面版的账号登录：先在它里面配好 DeepSeek 的 API key（在终端里运行 dsh web，到 Models 页填）。
      </p>
      <p
        v-if="results[item.tool]"
        :class="['result', results[item.tool]?.ok ? 'ok' : 'bad']"
      >
        {{ results[item.tool]?.message }}
      </p>
    </div>
  </ElRadioGroup>
  <ElAlert
    v-if="!finding && !supportsAiOptions(form, assistant.status)"
    type="warning"
    title="本机无法确认当前模型或思考强度，请重新选择模型或默认思考强度。"
    :closable="false"
    show-icon
  />
  <div class="form-group">
    <ElFormItem label="模型">
      <ElSelect
        :model-value="form.model ?? ''"
        aria-label="模型"
        placeholder="客户端默认"
        :disabled="finding"
        @update:model-value="selectModel"
      >
        <ElOption
          value=""
          label="客户端默认"
        />
        <ElOption
          v-for="model in models"
          :key="model.id"
          :value="model.id"
        />
      </ElSelect>
    </ElFormItem>
    <ElFormItem label="默认思考强度">
      <ElSelect
        :model-value="form.effort ?? ''"
        aria-label="默认思考强度"
        placeholder="客户端默认"
        :disabled="finding || !efforts.length"
        @update:model-value="selectEffort"
      >
        <ElOption
          value=""
          label="客户端默认"
        />
        <ElOption
          v-for="effort in efforts"
          :key="effort"
          :value="effort"
          :label="aiEffortName(effort)"
        />
      </ElSelect>
    </ElFormItem>
  </div>
  <p class="pane-note">
    「测试」会发一句最短的话，用掉一点额度。
  </p>
</template>

<style scoped>
.pane-note {
  margin: 0 2px 12px;
  color: var(--text-secondary);
  font-size: var(--font-size-small);
  line-height: 1.6;
}

.tool-list {
  display: flex;
  flex-direction: column;
  align-items: stretch;
  margin-bottom: 12px;
}

.tool-card {
  padding: 8px 12px;
}

.tool-card + .tool-card {
  border-top: 1px solid var(--separator);
}

.tool-row {
  display: flex;
  align-items: center;
  gap: 10px;
}

.tool-row .el-radio {
  flex: none;
  margin: 0;
}

.about {
  display: flex;
  flex: 1;
  align-items: baseline;
  gap: 6px;
  min-width: 0;
  color: var(--text-secondary);
  font-size: var(--font-size-tiny);
  white-space: nowrap;
}

.command {
  font-family: var(--font-mono);
}

.hint {
  margin: 4px 0 0 22px;
  color: var(--text-secondary);
  font-size: var(--font-size-tiny);
  line-height: 1.5;
  white-space: normal;
}

.result {
  margin: 4px 0 0 22px;
  font-size: var(--font-size-small);
  line-height: 1.5;
  white-space: pre-wrap;
}

.result.ok {
  color: var(--success-text);
}

.result.bad {
  color: var(--danger-text);
}
</style>
