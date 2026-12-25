<script setup lang="ts">
import { AI_TOOLS, type AiTool, type McpCommand, type McpView } from "@sololog/core/contract";
import { useClipboard } from "@vueuse/core";
import { ElAlert, ElButton, ElSkeleton } from "element-plus";
import { Check, Copy } from "lucide-vue-next";
import { computed, onMounted, ref } from "vue";
import { api, messageOf } from "../../api/index.ts";
import McpClients from "./McpClients.vue";

/**
 * 主导航的「MCP 服务」面板（C-8）：在各家 AI 工具里登记 MCP 服务（M-1）的写法，都可以一键复制。
 * 写法由主进程按这台电脑拼好（settings.mcpCommand），这里只显示。
 * 复制用 VueUse：剪贴板接口不行时它自己退回 execCommand，不报失败；Electron 里两种都可用（权限只放开了剪贴板写入）。
 */
interface Snippet {
  key: string;
  /** 这个工具的名字；同一个工具的第二种写法是空的 */
  title: string;
  lead: string;
  text: string;
  /** 读屏念的名字 */
  name: string;
}

const command = ref<McpCommand | null>(null);
const state = ref<McpView>();
function loaded(view: McpView, config?: McpCommand) {
  state.value = view;
  if (view.managed) command.value = config ?? null;
}
const error = ref("");
const { copy, copied } = useClipboard({ legacy: true });
/** 刚复制的是哪一项：那一项的按钮显示对勾，读屏念出「已复制」 */
const copiedKey = ref("");
const copiedName = computed(() => snippets.value.find((snippet) => snippet.key === copiedKey.value)?.name ?? "");

const snippets = computed<Snippet[]>(() => {
  const view = command.value;
  if (!view) {
    return [];
  }
  const byTool:Record<AiTool,Snippet[]>={
    claude:[{
      key: "claude",
      title: "Claude Code",
      lead: "在终端里运行一次。--scope user：所有项目里都能用；去掉就只在当前目录的项目里能用。",
      text: view.claudeAdd,
      name: "Claude Code 的登记命令",
    }],
    codex:[{ key: "codex", title: "Codex", lead: "在终端里运行一次：", text: view.codexAdd, name: "Codex 的登记命令" },
    { key: "codex-toml", title: "", lead: "或者把这一段加进 ~/.codex/config.toml：", text: view.codexToml, name: "Codex 的配置" }],
    dsh:[{
      key: "dsh",
      title: "DeepSeek Harness",
      lead: "先退出它，把这一段加到 ~/.dsh/profiles/desktop/cordis.patch.yml 的最后，再打开（文件里只有 [] 时换掉它；已经有 mcp-manager 这一项的，只在它的 servers 里加 sololog）。用 dsh web 的加到 profiles/web 里的那个文件。",
      text: view.dshYaml,
      name: "DeepSeek Harness 的配置",
    }],
  };
  return [
    ...AI_TOOLS.flatMap(tool=>byTool[tool]),
    {
      key: "json",
      title: "别的工具",
      lead: "贴进 Claude Desktop、Cursor 等客户端的本机配置文件。已有 mcpServers 时只加 sololog 这一项，勿提交到项目仓库。",
      text: view.json,
      name: "通用的配置",
    },
  ];
});

onMounted(async () => {
  try {
    state.value = await api.mcp.view.query();
    if (!state.value.managed) command.value = await api.settings.mcpCommand.query();
  } catch (failure) {
    error.value = messageOf(failure, "读取登记的写法失败");
  }
});

async function copyText(snippet: Snippet): Promise<void> {
  await copy(snippet.text);
  copiedKey.value = snippet.key;
}

function isCopied(snippet: Snippet): boolean {
  return copied.value && copiedKey.value === snippet.key;
}
</script>

<template>
  <div class="mcp-pane">
    <McpClients
      v-if="state"
      :state="state"
      @loaded="loaded"
    />
    <p
      v-if="state?.managed && command"
      class="pane-note"
    >
      下方五种写法共用一份登记凭据，仅在本次显示。请只复制到这个客户端的本机配置，勿发给他人或提交到 Git。配置丢失时请撤权后重新登记。
    </p>

    <!-- 复制以后读屏念一句 -->
    <span
      class="visually-hidden"
      aria-live="polite"
    >{{ copied ? `已复制${copiedName}` : "" }}</span>

    <ElAlert
      v-if="error"
      class="block"
      type="error"
      :title="error"
      :closable="false"
      show-icon
    />

    <template v-if="command">
      <ElAlert
        v-if="!command.available"
        class="block"
        type="warning"
        title="还没有打好的 MCP 文件"
        :closable="false"
        show-icon
      >
        开发模式下先在仓库根目录运行 <code>npm run build:mcp</code>；或者直接跑源码：<code>npm run mcp -- --vault &lt;路径&gt;</code>。
      </ElAlert>
      <ElAlert
        v-for="warning in command.warnings"
        :key="warning"
        class="block"
        type="warning"
        :title="warning"
        :closable="false"
        show-icon
      />

      <section
        v-for="snippet in snippets"
        :key="snippet.key"
        class="block"
      >
        <h4 v-if="snippet.title">
          {{ snippet.title }}
        </h4>
        <p class="lead">
          {{ snippet.lead }}
        </p>
        <div class="code-box">
          <pre class="code">{{ snippet.text }}</pre>
          <ElButton
            class="copy"
            size="small"
            :data-copy="snippet.key"
            :aria-label="isCopied(snippet) ? `已复制${snippet.name}` : `复制${snippet.name}`"
            @click="copyText(snippet)"
          >
            <component
              :is="isCopied(snippet) ? Check : Copy"
              class="copy-icon"
            />
            {{ isCopied(snippet) ? "已复制" : "复制" }}
          </ElButton>
        </div>
      </section>

      <section class="block">
        <h4>可选的参数</h4>
        <ul class="hint-list">
          <li><code>--vault &lt;路径&gt;</code> 指定本次使用的文库。省略时使用「设置」里的资料仓库。</li>
          <li><code>--read-only</code> 只开放搜索、读文章、列目录和读约定四项工具，不能新建、修改文章。</li>
          <li>加在命令的最后（<code>--</code> 后面），或者配置文件里 <code>args</code> 的最后。Windows 的 PowerShell 里用 npm 装的 claude 会吞掉 <code>--</code>，这时参数会被当成 claude 自己的选项，请用配置文件的写法加。</li>
        </ul>
      </section>
    </template>

    <ElSkeleton
      v-else-if="!error && !state?.managed"
      :rows="4"
      animated
    />
  </div>
</template>

<style scoped>
.pane-note {
  margin: 0 2px 14px;
  color: var(--text-secondary);
  font-size: var(--font-size-small);
  line-height: 1.6;
}

.visually-hidden {
  position: absolute;
  width: 1px;
  height: 1px;
  overflow: hidden;
  clip-path: inset(50%);
  white-space: nowrap;
}

.block {
  margin-bottom: 14px;
}

h4 {
  margin: 0 2px 4px;
  font-size: var(--font-size-ui);
  font-weight: 600;
}

.lead,
.hint-list {
  margin: 0 2px;
  color: var(--text-secondary);
  font-size: var(--font-size-tiny);
}

.lead {
  margin-bottom: 4px;
}

.hint-list {
  padding-left: 18px;
}

.hint-list li + li {
  margin-top: 2px;
}

.code-box {
  position: relative;
}

.code {
  margin: 0;
  padding: 8px 80px 8px 10px;
  border-radius: var(--radius-group);
  background: var(--control-bg);
  box-shadow: 0 0 0 1px var(--separator) inset;
  font-family: var(--font-mono);
  font-size: var(--font-size-tiny);
  line-height: 1.55;
  white-space: pre-wrap;
  word-break: break-all;
  user-select: text;
}

.copy {
  position: absolute;
  top: 6px;
  right: 6px;
}

.copy-icon {
  width: 12px;
  height: 12px;
  margin-right: 4px;
}

code {
  font-family: var(--font-mono);
}
</style>
