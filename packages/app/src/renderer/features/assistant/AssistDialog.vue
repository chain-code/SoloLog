<script setup lang="ts">
import { ASSIST_NAMES, type AiUsage, INSERT_ACTIONS } from "@sololog/core/contract";
import { ElAlert, ElButton, ElDialog } from "element-plus";
import { LoaderCircle } from "lucide-vue-next";
import { computed, ref, watch } from "vue";
import { errorCode, messageOf } from "../../api/index.ts";
import DiffView from "../../components/DiffView.vue";
import { textPatch } from "../../components/textPatch.ts";
import { fitResult } from "../../shell/editorSelection.ts";
import { useAssistantStore } from "../../stores/assistant.ts";
import { useUiStore } from "../../stores/ui.ts";
import type { AssistRequest } from "./types.ts";

/**
 * 写作辅助的结果（A-4、A-7）：生成中显示「生成中」和「停止」；完成后逐行显示改前、改后的差异（长句折行），
 * 「应用」后改动进入正文（状态变为未保存），「放弃」正文不变，可以「重新生成」。下面是这次的 token 数（A-10）。
 */
const request = defineModel<AssistRequest | null>("request", { required: true });

const assistant = useAssistantStore();
const ui = useUiStore();

type Phase = "running" | "done" | "failed";
const phase = ref<Phase>("running");
const result = ref("");
const usage = ref<AiUsage | null>(null);
const error = ref("");
const failedCode = ref<string | undefined>(undefined);
let streamId: string | null = null;
/** 每次生成加一：关掉、重新生成以后，旧的那次回来也不管 */
let run = 0;

const insert = computed(() => (request.value ? INSERT_ACTIONS.includes(request.value.action) : false));
const name = computed(() => (request.value ? ASSIST_NAMES[request.value.action].replace(/…$/, "") : ""));
/** 要写进正文的样子：按选区所在的块规整过（标题、格子、列表引用里合成一行，editorSelection.ts） */
const fitted = computed(() => (request.value ? fitResult(result.value, request.value.selection.block) : ""));
const patch = computed(() => (request.value ? textPatch("改前", "改后", request.value.selection.text, fitted.value) : ""));
const formatter = new Intl.NumberFormat("zh-CN");
const usageText = computed(() =>
  usage.value
    ? `输入 ${formatter.format(usage.value.input + usage.value.cacheRead + usage.value.cacheWrite)} · 输出 ${formatter.format(usage.value.output)} token`
    : "",
);

async function generate(): Promise<void> {
  const current = request.value;
  if (!current) {
    return;
  }
  const mine = ++run;
  phase.value = "running";
  error.value = "";
  result.value = "";
  usage.value = null;
  try {
    const started = await assistant.assist({
      action: current.action,
      docPath: current.docPath,
      selection: current.selection.text,
      before: current.selection.before,
      after: current.selection.after,
      ...(current.instruction ? { instruction: current.instruction } : {}),
      ...(current.docText !== undefined ? { docText: current.docText } : {}),
    });
    if (mine !== run) {
      // 等流 ID 的时候关了窗口、点了重新生成：这一次不要了，马上停（它的结果会以「已停止」结束，不用管）
      started.result.catch(() => undefined);
      void assistant.stopAssist(started.streamId);
      return;
    }
    streamId = started.streamId;
    const outcome = await started.result;
    if (mine !== run) {
      return;
    }
    result.value = outcome.text;
    usage.value = outcome.usage;
    phase.value = "done";
  } catch (failure) {
    if (mine !== run) {
      return;
    }
    const code = (failure as { code?: string }).code ?? errorCode(failure);
    if (code === "cancelled") {
      request.value = null;
      return;
    }
    failedCode.value = code;
    error.value = messageOf(failure, "生成失败");
    phase.value = "failed";
  } finally {
    if (mine === run) {
      streamId = null;
    }
  }
}

watch(request, (value, previous) => {
  if (value && value !== previous) {
    void generate();
  }
});

const open = computed({
  get: () => request.value !== null,
  set: (value: boolean) => {
    if (!value) {
      close();
    }
  },
});

function close(): void {
  run += 1;
  if (streamId) {
    void assistant.stopAssist(streamId);
    streamId = null;
  }
  request.value = null;
}

function apply(): void {
  const current = request.value;
  if (!current) {
    return;
  }
  if (!current.apply(fitted.value)) {
    error.value = "正文在这期间改过了，没有应用：重新选中再试";
    return;
  }
  request.value = null;
  ui.success(`已${insert.value ? "插入" : "替换"}，记得保存`);
}
</script>

<template>
  <ElDialog
    v-model="open"
    :title="`AI · ${name}`"
    width="760px"
    align-center
    append-to-body
    class="assist-dialog"
  >
    <div
      v-if="phase === 'running'"
      class="running"
    >
      <LoaderCircle class="spin" />
      生成中…
    </div>
    <template v-else-if="phase === 'failed'">
      <ElAlert
        type="error"
        :title="error"
        :closable="false"
        show-icon
      />
      <ElButton
        v-if="failedCode === 'not_configured'"
        class="settings-link"
        size="small"
        @click="ui.settingsOpen = true"
      >
        打开设置
      </ElButton>
    </template>
    <template v-else>
      <p class="hint">
        {{ insert ? "下面是要插在光标处的内容" : "改前、改后的差异" }}（「应用」以后可以用撤销退回）
      </p>
      <DiffView
        :patch="patch"
        :labels="['改前', '改后']"
        class="diff"
      />
      <ElAlert
        v-if="error"
        class="apply-error"
        type="warning"
        :title="error"
        :closable="false"
        show-icon
      />
      <p class="usage">
        {{ usageText }}
      </p>
    </template>
    <template #footer>
      <ElButton
        v-if="phase === 'running'"
        @click="close"
      >
        停止
      </ElButton>
      <template v-else>
        <ElButton @click="close">
          放弃
        </ElButton>
        <ElButton @click="generate">
          重新生成
        </ElButton>
        <ElButton
          type="primary"
          :disabled="phase !== 'done'"
          @click="apply"
        >
          应用
        </ElButton>
      </template>
    </template>
  </ElDialog>
</template>

<style scoped>
.running {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 24px 0;
  color: var(--text-secondary);
}

.spin {
  width: 16px;
  height: 16px;
  animation: spin 1s linear infinite;
}

@keyframes spin {
  to {
    transform: rotate(360deg);
  }
}

.hint,
.usage {
  margin: 0 0 8px;
  color: var(--text-secondary);
  font-size: var(--font-size-small);
}

.usage {
  margin: 8px 0 0;
}

.diff {
  max-height: 55vh;
}

.apply-error,
.settings-link {
  margin-top: 8px;
}
</style>
