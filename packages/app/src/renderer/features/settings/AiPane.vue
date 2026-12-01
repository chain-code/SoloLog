<script setup lang="ts">
import { AI_TOOL_INFO, AI_TOOLS, type AiTestResult, type AiTool } from "@sololog/core/contract";
import { ElButton, ElRadio, ElRadioGroup, ElTag } from "element-plus";
import { computed, onMounted, reactive, ref } from "vue";
import { api, messageOf } from "../../api/index.ts";
import { useAssistantStore } from "../../stores/assistant.ts";
import type { AiForm } from "./aiForm.ts";

/**
 * 设置的「AI」页（A-1）：三个命令行工具各一张卡片（名字、出品方、命令、找没找到和版本），选一个，跟着设置窗口的「保存」走；
 * 每个都能「测试」（发一句最短的话，会用掉一点额度）。打开这一页时重新找一遍命令（docs/architecture.md 7.1 节）。
 */
const form = defineModel<AiForm>("form", { required: true });
defineProps<{ errors: Partial<Record<keyof AiForm, string>> }>();

const assistant = useAssistantStore();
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
    results[tool] = await api.ai.test.mutate({ tool });
    await assistant.refreshStatus();
  } catch (failure) {
    results[tool] = { ok: false, message: messageOf(failure, "测试失败") };
  } finally {
    testing[tool] = false;
  }
}
</script>

<template>
  <p class="pane-note">
    应用里的 AI 由这台电脑上装好、登录好的命令行工具来答：不填密钥、不选模型，用工具自己的登录和它设置里的默认模型，额度算在工具登录的账号上；想换模型，在工具自己的设置里换。只有用到 AI 时，才把问题、检索到的片段、选中的文字交给选的工具。
  </p>
  <ElRadioGroup
    v-model="form.aiTool"
    class="form-group tool-list"
    aria-label="AI 工具"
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
  <p class="pane-note">
    「测试」会发一句最短的话，用掉一点额度。
  </p>
  <p
    v-if="errors.aiTool"
    class="result bad"
  >
    {{ errors.aiTool }}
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
