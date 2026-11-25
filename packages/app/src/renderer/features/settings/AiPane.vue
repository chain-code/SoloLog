<script setup lang="ts">
import { DEFAULT_AI_SETTINGS, type SecretName, type SecretTestResult } from "@sololog/core/contract";
import { ElAlert, ElButton, ElFormItem, ElInput, ElSwitch, ElTag } from "element-plus";
import { computed, onMounted, reactive } from "vue";
import { api, messageOf } from "../../api/index.ts";
import { confirmDanger } from "../../components/confirm.ts";
import { useAssistantStore } from "../../stores/assistant.ts";
import { useJobsStore } from "../../stores/jobs.ts";
import { useVaultStore } from "../../stores/vault.ts";
import type { AiForm } from "./aiForm.ts";

/**
 * 设置的「AI」页（A-1、A-8、A-9）：两个密钥各自「保存」「测试」「清除」，马上生效，页面上只显示「已填」（X-5）；
 * 模型、接口地址、不读私有跟着设置窗口的「保存」走。向量：生成过多少、模型换了没有，「生成向量」打开任务面板。
 */
const form = defineModel<AiForm>("form", { required: true });
defineProps<{ errors: Partial<Record<keyof AiForm, string>> }>();

const assistant = useAssistantStore();
const jobs = useJobsStore();
const vault = useVaultStore();

const keys = reactive<Record<SecretName, string>>({ anthropic: "", voyage: "" });
const busy = reactive<Record<SecretName, boolean>>({ anthropic: false, voyage: false });
const results = reactive<Record<SecretName, SecretTestResult | null>>({ anthropic: null, voyage: null });

const status = computed(() => assistant.status);
const vectors = computed(() => status.value?.vectors ?? null);
/** 表单里的向量模型和已生成的不一样（还没保存也提示，A-8） */
const modelChanged = computed(() => vectors.value !== null && vectors.value.model !== form.value.embedModel.trim());
/** 向量模型、接口地址改了还没保存：生成向量用的是保存了的设置，先保存 */
const embedUnsaved = computed(() => {
  const saved = vault.view?.settings.ai;
  return saved !== undefined && (form.value.embedModel.trim() !== saved.embedModel || form.value.embedBaseUrl.trim().replace(/\/+$/, "") !== saved.embedBaseUrl);
});

onMounted(() => void assistant.refreshStatus());

async function saveKey(name: SecretName): Promise<void> {
  const value = keys[name].trim();
  if (!value) {
    results[name] = { ok: false, message: "先把密钥粘贴进来" };
    return;
  }
  busy[name] = true;
  try {
    await api.secrets.set.mutate({ name, value });
    keys[name] = "";
    results[name] = { ok: true, message: "已保存（加密存在这台电脑上）" };
    await assistant.refreshStatus();
  } catch (failure) {
    results[name] = { ok: false, message: messageOf(failure, "保存密钥失败") };
  } finally {
    busy[name] = false;
  }
}

async function testKey(name: SecretName): Promise<void> {
  busy[name] = true;
  results[name] = null;
  try {
    // 用表单里的模型、接口地址（还没保存也算，A-1：改了地址先测一下）
    results[name] = await api.secrets.test.mutate(
      name === "anthropic"
        ? { name, model: form.value.aiModel }
        : { name, embedModel: form.value.embedModel, embedBaseUrl: form.value.embedBaseUrl },
    );
  } catch (failure) {
    results[name] = { ok: false, message: messageOf(failure, "测试失败") };
  } finally {
    busy[name] = false;
  }
}

async function clearKey(name: SecretName): Promise<void> {
  if (!(await confirmDanger("清除这个密钥？之后要重新填才能用。", "清除密钥", "清除"))) {
    return;
  }
  busy[name] = true;
  try {
    await api.secrets.clear.mutate({ name });
    results[name] = null;
    await assistant.refreshStatus();
  } catch (failure) {
    results[name] = { ok: false, message: messageOf(failure, "清除密钥失败") };
  } finally {
    busy[name] = false;
  }
}

function openEmbedJob(): void {
  jobs.openPanel("embed");
}

const SECRETS: Array<{ name: SecretName; label: string; placeholder: string }> = [
  { name: "anthropic", label: "Anthropic 的 API 密钥", placeholder: "sk-ant-…" },
  { name: "voyage", label: "向量服务（Voyage）的密钥", placeholder: "pa-… 或 Atlas 的 Model API key" },
];
</script>

<template>
  <p class="pane-note">
    密钥用系统的加密保存在这台电脑上，页面上只显示「已填」。只有用到 AI 时，才把问题、检索到的片段、选中的文字发给对应的服务。
  </p>
  <ElAlert
    v-if="status?.secretsUnavailable"
    class="block"
    type="warning"
    :title="status.secretsUnavailable"
    :closable="false"
    show-icon
  />

  <template
    v-for="secret in SECRETS"
    :key="secret.name"
  >
    <h4 class="group">
      {{ secret.name === "anthropic" ? "对话模型" : "向量服务（语义搜索用）" }}
    </h4>
    <ElFormItem :label="secret.label">
      <div class="secret-row">
        <ElTag
          :type="status?.keys[secret.name] ? 'success' : 'info'"
          size="small"
          class="secret-state"
        >
          {{ status?.keys[secret.name] ? "已填" : "没填" }}
        </ElTag>
        <ElInput
          v-model="keys[secret.name]"
          type="password"
          show-password
          autocomplete="off"
          spellcheck="false"
          :placeholder="status?.keys[secret.name] ? '要换就粘贴新的' : secret.placeholder"
          :aria-label="secret.label"
        />
        <ElButton
          :loading="busy[secret.name]"
          @click="saveKey(secret.name)"
        >
          保存
        </ElButton>
        <ElButton
          :disabled="!status?.keys[secret.name] || busy[secret.name]"
          @click="testKey(secret.name)"
        >
          测试
        </ElButton>
        <ElButton
          text
          :disabled="!status?.keys[secret.name] || busy[secret.name]"
          @click="clearKey(secret.name)"
        >
          清除
        </ElButton>
      </div>
      <p
        v-if="results[secret.name]"
        :class="['result', results[secret.name]?.ok ? 'ok' : 'bad']"
      >
        {{ results[secret.name]?.message }}
      </p>
    </ElFormItem>
    <template v-if="secret.name === 'anthropic'">
      <ElFormItem
        :label="`模型（默认 ${DEFAULT_AI_SETTINGS.model}）`"
        :error="errors.aiModel"
      >
        <ElInput
          v-model="form.aiModel"
          spellcheck="false"
          :placeholder="DEFAULT_AI_SETTINGS.model"
        />
      </ElFormItem>
    </template>
    <template v-else>
      <ElFormItem
        :label="`向量模型（默认 ${DEFAULT_AI_SETTINGS.embedModel}）`"
        :error="errors.embedModel"
      >
        <ElInput
          v-model="form.embedModel"
          spellcheck="false"
          :placeholder="DEFAULT_AI_SETTINGS.embedModel"
        />
      </ElFormItem>
      <ElFormItem
        label="接口地址（MongoDB Atlas 建的密钥用 https://ai.mongodb.com/v1，Voyage 控制台建的用 https://api.voyageai.com/v1）"
        :error="errors.embedBaseUrl"
      >
        <ElInput
          v-model="form.embedBaseUrl"
          spellcheck="false"
          :placeholder="DEFAULT_AI_SETTINGS.embedBaseUrl"
        />
      </ElFormItem>
      <ElFormItem label="向量">
        <div class="vectors">
          <span>{{ vectors ? `已生成 ${vectors.count} 个片段（${vectors.model}）` : "还没有生成" }}</span>
          <ElButton
            size="small"
            :disabled="!status?.keys.voyage || embedUnsaved"
            :title="!status?.keys.voyage ? '先填向量服务的密钥' : embedUnsaved ? '向量模型、接口地址改了，先保存设置' : undefined"
            @click="openEmbedJob"
          >
            {{ vectors ? "更新向量…" : "生成向量…" }}
          </ElButton>
        </div>
        <ElAlert
          v-if="modelChanged"
          class="block-tight"
          type="warning"
          :title="`向量模型改了（已生成的是 ${vectors?.model}）：保存设置后要重新生成，生成时会先清空`"
          :closable="false"
          show-icon
        />
        <p class="hint">
          生成以后，文章保存、被外部改动时会在后台补上它的向量；改了模型、接口地址要先保存设置再生成。
        </p>
      </ElFormItem>
    </template>
  </template>

  <h4 class="group">
    私有文章
  </h4>
  <ElFormItem>
    <ElSwitch
      v-model="form.excludePrivate"
      active-text="AI 不读取私有文章"
    />
    <p class="hint">
      打开后：检索和向量跳过私有文章；当前文章是私有的时候，「当前文章」的问答、写作辅助、整理建议不能用。
    </p>
  </ElFormItem>
</template>

<style scoped>
.pane-note {
  margin: 0 0 16px;
  color: var(--text-secondary);
  font-size: var(--font-size-small);
}

.block {
  margin-bottom: 12px;
}

.block-tight {
  margin-top: 6px;
}

.group {
  margin: 4px 0 8px;
  font-size: var(--font-size-ui);
  font-weight: 600;
}

.secret-row {
  display: flex;
  align-items: center;
  gap: 6px;
  width: 100%;
}

.secret-row .el-input {
  flex: 1;
}

.secret-state {
  flex: none;
}

.result {
  margin: 4px 0 0;
  font-size: var(--font-size-small);
  line-height: 1.5;
}

.result.ok {
  color: var(--success);
}

.result.bad {
  color: var(--danger);
}

.vectors {
  display: flex;
  align-items: center;
  gap: 12px;
  font-size: var(--font-size-small);
}

.hint {
  margin: 4px 0 0;
  color: var(--text-secondary);
  font-size: var(--font-size-small);
  line-height: 1.5;
}
</style>
