<script setup lang="ts">
import type { ImageHost, ImageTestResult, SecretStatus } from "@sololog/core/contract";
import { ElButton, ElFormItem, ElInput, ElOption, ElSelect, ElTag } from "element-plus";
import { computed, onMounted, ref } from "vue";
import { api, messageOf } from "../../api/index.ts";

/**
 * 设置的「图床」页（C-3）：阿里云 OSS 的几项跟着设置窗口的「保存」走。AccessKey Secret 点「保存密钥」马上加密存好（X-5），
 * 页面上只显示「已填 / 没填」，不回显；「清除」也马上生效。「从 PicGo 导入」把密钥以外的项填进表单（密钥由主进程直接存好）；
 * 「测试」用表单里正填着的值（还没保存也算）和存好的密钥，传一个小文件再删掉。
 */
const form = defineModel<ImageHost>("form", { required: true });
defineProps<{ errors: Partial<Record<Exclude<keyof ImageHost, "provider">, string>> }>();

const secret = ref("");
const status = ref<SecretStatus | null>(null);
const secretError = ref("");
const busy = ref<"" | "save" | "clear" | "import" | "test">("");
/** 「从 PicGo 导入」「测试」的结果 */
const result = ref<ImageTestResult | null>(null);

/** 打开这一页时的本地时间，网址样子里的文件名用（E-10） */
const now = new Date();
const pad = (value: number) => String(value).padStart(2, "0");
const stamp = `${now.getFullYear()}${pad(now.getMonth() + 1)}${pad(now.getDate())}${pad(now.getHours())}${pad(now.getMinutes())}${pad(now.getSeconds())}`;

/**
 * 图片网址的样子（3.7 节）：<自定义域名（没写 http(s):// 的按 https），或 https://<bucket>.<地域>.aliyuncs.com>/<存储路径><年月日时分秒>.png；
 * 存储路径去掉开头的 /，不以 / 结尾的补上
 */
const preview = computed(() => {
  const domain = form.value.domain.trim().replace(/\/+$/, "");
  const base = domain
    ? /^https?:\/\//i.test(domain)
      ? domain
      : `https://${domain}`
    : `https://${form.value.bucket.trim() || "<bucket>"}.${form.value.region.trim() || "<地域>"}.aliyuncs.com`;
  const storagePath = form.value.path.trim().replace(/^\/+/, "");
  const prefix = !storagePath || storagePath.endsWith("/") ? storagePath : `${storagePath}/`;
  return `${base}/${prefix}${stamp}.png`;
});

async function refreshStatus(): Promise<void> {
  try {
    status.value = await api.secrets.status.query();
  } catch (failure) {
    secretError.value = messageOf(failure, "读不出密钥的状态");
  }
}

onMounted(refreshStatus);

async function run(kind: "save" | "clear", task: () => Promise<unknown>): Promise<void> {
  busy.value = kind;
  secretError.value = "";
  try {
    await task();
  } catch (failure) {
    secretError.value = messageOf(failure, kind === "save" ? "密钥没存上" : "密钥没清除");
  } finally {
    busy.value = "";
    await refreshStatus();
  }
}

/** 「保存密钥」：马上加密存好，不跟设置窗口的「保存」走；存好后清空输入框（不回显） */
function saveSecret(): void {
  if (!secret.value.trim() || busy.value) {
    return;
  }
  void run("save", async () => {
    await api.secrets.set.mutate({ value: secret.value });
    secret.value = "";
  });
}

function clearSecret(): void {
  void run("clear", () => api.secrets.clear.mutate());
}

/** 「从 PicGo 导入」：其余项填进表单，点「保存」才生效；密钥已经由主进程存好 */
async function importPicgo(): Promise<void> {
  busy.value = "import";
  result.value = null;
  try {
    form.value = await api.image.importPicgo.mutate();
    result.value = { ok: true, message: "已从 PicGo 导入：密钥已经存好，其余项点「保存」后生效" };
  } catch (failure) {
    result.value = { ok: false, message: messageOf(failure, "从 PicGo 导入失败") };
  } finally {
    busy.value = "";
    await refreshStatus();
  }
}

async function test(): Promise<void> {
  busy.value = "test";
  result.value = null;
  try {
    result.value = await api.image.test.mutate({ config: { ...form.value } });
  } catch (failure) {
    result.value = { ok: false, message: messageOf(failure, "测试失败") };
  } finally {
    busy.value = "";
  }
}
</script>

<template>
  <p class="pane-note">
    粘贴、拖进正文的图片传到这里的图床，正文里写图片的网址，不存进内容仓库。建议用 RAM 子账号的 AccessKey，只给这个 Bucket
    上传和删除的权限（「测试」要删掉测试文件）。
  </p>
  <div class="form-group">
    <ElFormItem label="服务商">
      <ElSelect
        v-model="form.provider"
        class="short-input"
      >
        <ElOption
          value="aliyun-oss"
          label="阿里云 OSS"
        />
      </ElSelect>
    </ElFormItem>
    <ElFormItem
      label="AccessKey ID"
      :error="errors.accessKeyId"
    >
      <ElInput
        v-model="form.accessKeyId"
        class="field-input"
        spellcheck="false"
        autocomplete="off"
      />
    </ElFormItem>
    <ElFormItem
      label="AccessKey Secret"
      :error="secretError"
    >
      <ElTag
        class="secret-state"
        :type="status?.filled ? 'success' : 'info'"
      >
        {{ status?.filled ? "已填" : "没填" }}
      </ElTag>
      <ElInput
        v-model="secret"
        class="secret-input"
        type="password"
        autocomplete="off"
        spellcheck="false"
        :disabled="Boolean(status?.unavailable)"
        :placeholder="status?.filled ? '要换就填新的，再点「保存密钥」' : '填好点「保存密钥」，加密存在这台电脑上'"
        @keydown.enter.prevent="saveSecret"
      />
      <ElButton
        :disabled="!secret.trim() || Boolean(status?.unavailable)"
        :loading="busy === 'save'"
        @click="saveSecret"
      >
        保存密钥
      </ElButton>
      <ElButton
        v-if="status?.filled"
        class="clear"
        :loading="busy === 'clear'"
        @click="clearSecret"
      >
        清除
      </ElButton>
      <p
        v-if="status?.unavailable"
        class="result bad"
      >
        {{ status.unavailable }}
      </p>
    </ElFormItem>
    <ElFormItem
      label="Bucket"
      :error="errors.bucket"
    >
      <ElInput
        v-model="form.bucket"
        class="field-input"
        spellcheck="false"
      />
    </ElFormItem>
    <ElFormItem :error="errors.region">
      <template #label>
        地域<small>如 oss-cn-hangzhou</small>
      </template>
      <ElInput
        v-model="form.region"
        class="field-input"
        spellcheck="false"
        placeholder="oss-cn-hangzhou"
      />
    </ElFormItem>
    <ElFormItem :error="errors.path">
      <template #label>
        存储路径<small>可以不填，不填放在 Bucket 根目录</small>
      </template>
      <ElInput
        v-model="form.path"
        class="field-input"
        spellcheck="false"
        placeholder="例如：img/"
      />
    </ElFormItem>
    <ElFormItem :error="errors.domain">
      <template #label>
        自定义域名<small>可以不填，不填用 OSS 的默认网址</small>
      </template>
      <ElInput
        v-model="form.domain"
        class="field-input"
        spellcheck="false"
        placeholder="例如：https://img.example.com"
      />
    </ElFormItem>
  </div>
  <p class="preview-label">
    图片的网址像这样：<code class="preview">{{ preview }}</code>
  </p>
  <div class="pane-actions">
    <ElButton
      :loading="busy === 'import'"
      @click="importPicgo"
    >
      从 PicGo 导入
    </ElButton>
    <ElButton
      :loading="busy === 'test'"
      @click="test"
    >
      测试
    </ElButton>
    <p
      v-if="result"
      :class="['result', result.ok ? 'ok' : 'bad']"
    >
      {{ result.message }}
    </p>
  </div>
</template>

<style scoped>
.pane-note,
.preview-label {
  margin: 0 2px 12px;
  color: var(--text-secondary);
  font-size: var(--font-size-small);
  line-height: 1.6;
}

.preview-label {
  margin: 12px 2px;
}

.short-input {
  width: 160px;
}

.field-input {
  width: 280px;
}

.secret-state {
  flex: none;
}

.secret-input {
  width: auto;
  flex: 1;
  min-width: 100px;
}

.clear {
  margin-left: 0;
}

.preview {
  font-family: var(--font-mono);
  word-break: break-all;
  user-select: text;
}

.pane-actions {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 8px;
}

.pane-actions .el-button {
  margin-left: 0;
}

.result {
  margin: 0;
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
