<script setup lang="ts">
import type { McpCommand } from "@sololog/core/contract";
import { useClipboard } from "@vueuse/core";
import { ElAlert, ElButton, ElSkeleton } from "element-plus";
import { Check, Copy } from "lucide-vue-next";
import { computed, onMounted, ref } from "vue";
import { api, messageOf } from "../../api/index.ts";

/**
 * 设置的「外部工具」页（C-8）：这台电脑上登记 MCP 服务（M-1）用的命令，都可以一键复制。
 * 命令由主进程按这台电脑的命令行拼好（settings.mcpCommand），这里只显示。
 * 复制用 VueUse：剪贴板接口不行时它自己退回 execCommand，不报失败；Electron 里两种都可用（权限只放开了剪贴板写入）。
 */
const command = ref<McpCommand | null>(null);
const error = ref("");
const { copy, copied } = useClipboard({ legacy: true });
/** 刚复制的是哪一项：那一项的按钮显示对勾，读屏念出「已复制」 */
const copiedKey = ref("");
const copiedLabel = ref("");

/** 环境变量一个一行，各自复制：值里可能有空格（macOS 的数据目录），拼成一行分不清边界（M5 复核） */
const envEntries = computed(() => Object.entries(command.value?.env ?? {}).map(([key, value]) => ({ key, value, line: `${key}=${value}` })));

onMounted(async () => {
  try {
    command.value = await api.settings.mcpCommand.query();
  } catch (failure) {
    error.value = messageOf(failure, "读取登记用的命令失败");
  }
});

async function copyText(key: string, label: string, text: string): Promise<void> {
  await copy(text);
  copiedKey.value = key;
  copiedLabel.value = label;
}

function isCopied(key: string): boolean {
  return copied.value && copiedKey.value === key;
}
</script>

<template>
  <div class="mcp-pane">
    <p class="pane-note">
      Claude Code 等外部工具通过 MCP 搜索、读写这个知识库。在那边登记一次就行：用的是 SoloLog 自己的程序，不用另装 Node，SoloLog 开不开着都能用。
    </p>

    <!-- 复制以后读屏念一句 -->
    <span
      class="visually-hidden"
      aria-live="polite"
    >{{ copied ? `已复制${copiedLabel}` : "" }}</span>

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

      <section class="block">
        <div class="block-head">
          <h4>Claude Code</h4>
          <ElButton
            size="small"
            text
            data-copy="claude"
            :aria-label="isCopied('claude') ? '已复制登记命令' : '复制 Claude Code 的登记命令'"
            @click="copyText('claude', '登记命令', command.claudeAdd)"
          >
            <component
              :is="isCopied('claude') ? Check : Copy"
              class="copy-icon"
            />
            {{ isCopied("claude") ? "已复制" : "复制" }}
          </ElButton>
        </div>
        <pre class="code">{{ command.claudeAdd }}</pre>
        <p class="hint">
          在终端里运行一次。<code>--scope user</code>：所有项目里都能用；去掉就只在当前目录的项目里能用。
        </p>
      </section>

      <section class="block">
        <div class="block-head">
          <h4>配置文件</h4>
          <ElButton
            size="small"
            text
            data-copy="json"
            :aria-label="isCopied('json') ? '已复制配置文件的写法' : '复制配置文件的写法'"
            @click="copyText('json', '配置文件的写法', command.json)"
          >
            <component
              :is="isCopied('json') ? Check : Copy"
              class="copy-icon"
            />
            {{ isCopied("json") ? "已复制" : "复制" }}
          </ElButton>
        </div>
        <pre class="code">{{ command.json }}</pre>
        <p class="hint">
          贴进 Claude Code 项目里的 <code>.mcp.json</code>，或者 Claude Desktop、Cursor 等的配置文件；里面已经有 <code>mcpServers</code> 的，只加 <code>sololog</code> 这一项。
        </p>
      </section>

      <section class="block">
        <h4>其他客户端</h4>
        <dl class="fields">
          <dt>程序</dt>
          <dd>
            <code
              class="value"
              :title="command.command"
            >{{ command.command }}</code>
            <ElButton
              size="small"
              text
              :aria-label="isCopied('command') ? '已复制程序' : '复制程序'"
              @click="copyText('command', '程序', command.command)"
            >
              <component
                :is="isCopied('command') ? Check : Copy"
                class="copy-icon"
              />
            </ElButton>
          </dd>
          <dt>参数</dt>
          <dd
            v-for="(arg, index) in command.args"
            :key="index"
          >
            <code
              class="value"
              :title="arg"
            >{{ arg }}</code>
            <ElButton
              size="small"
              text
              :aria-label="isCopied(`arg${index}`) ? '已复制参数' : '复制参数'"
              @click="copyText(`arg${index}`, '参数', arg)"
            >
              <component
                :is="isCopied(`arg${index}`) ? Check : Copy"
                class="copy-icon"
              />
            </ElButton>
          </dd>
          <dt>环境变量</dt>
          <dd
            v-for="entry in envEntries"
            :key="entry.key"
          >
            <code
              class="value"
              :title="entry.line"
            >{{ entry.line }}</code>
            <ElButton
              size="small"
              text
              :aria-label="isCopied(`env-${entry.key}`) ? `已复制 ${entry.key}` : `复制环境变量 ${entry.key}`"
              @click="copyText(`env-${entry.key}`, `环境变量 ${entry.key}`, entry.line)"
            >
              <component
                :is="isCopied(`env-${entry.key}`) ? Check : Copy"
                class="copy-icon"
              />
            </ElButton>
          </dd>
        </dl>
      </section>

      <section class="block">
        <h4>可选的参数</h4>
        <ul class="hint-list">
          <li><code>--vault &lt;路径&gt;</code>：用这个内容仓库，不改这里的设置；不给就用「内容仓库」页设置的。</li>
          <li><code>--read-only</code>：只给搜索、读的四个工具，不能新建、修改文章。</li>
          <li>加在命令的最后（<code>--</code> 后面），或者配置文件里 <code>args</code> 的最后。Windows 的 PowerShell 里用 npm 装的 claude 会吞掉 <code>--</code>，这时参数会被当成 claude 自己的选项，请用配置文件的写法加。</li>
        </ul>
      </section>
    </template>

    <ElSkeleton
      v-else-if="!error"
      :rows="4"
      animated
    />
  </div>
</template>

<style scoped>
.pane-note {
  margin: 0 0 16px;
  color: var(--text-secondary);
  font-size: var(--font-size-small);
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
  margin-bottom: 16px;
}

.block-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  min-height: 24px;
}

h4 {
  margin: 0 0 6px;
  font-size: var(--font-size-ui);
  font-weight: 600;
}

.block-head h4 {
  margin: 0;
}

.code {
  margin: 4px 0 0;
  padding: 8px 10px;
  border: 1px solid var(--control-border);
  border-radius: var(--radius-sm);
  background: var(--control-bg);
  font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
  font-size: var(--font-size-small);
  white-space: pre-wrap;
  word-break: break-all;
  user-select: text;
}

.hint,
.hint-list {
  margin: 6px 0 0;
  color: var(--text-secondary);
  font-size: var(--font-size-small);
}

.hint-list {
  padding-left: 18px;
}

.hint-list li + li {
  margin-top: 2px;
}

code {
  font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
  font-size: var(--font-size-small);
}

.fields {
  display: grid;
  grid-template-columns: max-content minmax(0, 1fr);
  gap: 4px 12px;
  align-items: center;
  margin: 0;
  font-size: var(--font-size-small);
}

.fields dt {
  grid-column: 1;
  color: var(--text-secondary);
}

.fields dd {
  grid-column: 2;
  display: flex;
  align-items: center;
  gap: 4px;
  min-width: 0;
  margin: 0;
}

.value {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  user-select: text;
}

.copy-icon {
  width: 14px;
  height: 14px;
}

.block-head .copy-icon {
  margin-right: 4px;
}
</style>
