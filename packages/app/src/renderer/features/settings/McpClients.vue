<script setup lang="ts">
import { mcpRights, mcpToolGroups, mcpTools, type McpClient, type McpCommand, type McpRights, type McpView } from "@sololog/core/contract";
import { ElAlert, ElButton, ElCheckbox, ElCheckboxGroup, ElInput } from "element-plus";
import { computed, ref } from "vue";
import { api, messageOf } from "../../api/index.ts";
import { confirmDanger } from "../../components/confirm.ts";
import { useWorkspaceStore } from "../../stores/workspace.ts";

const props = defineProps<{ state: McpView }>();
const emit = defineEmits<{ loaded: [view: McpView, command?: McpCommand] }>();
const workspace = useWorkspaceStore();
const total=mcpToolGroups.flatMap(group=>[...group.tools]).length;
const libraries = { article: "知识库", bookmark: "开源收藏", tool: "工具库", skill: "Skills", agent: "Agents", workflow: "工作流" };
const keys = computed(() => ({ binding: props.state.binding, sourceId: props.state.sourceId }));
const migrating = ref(false);
const legacy = ref("");
const confirmed = ref(false);
const form = ref<McpRights>();
const editing = ref("");
const restoring = ref(false);
const originalToken = ref("");
const busy = ref(false);
const error = ref("");
const rechecked = ref(false);

async function perform(action?: () => Promise<McpCommand | void>) {
  busy.value = true;
  rechecked.value = false;
  error.value = "";
  try {
    const config = await action?.();
    emit("loaded", await api.mcp.view.query(), config || undefined);
    rechecked.value = !action;
    form.value = undefined;
    originalToken.value = "";
  } catch (failure) {
    error.value = messageOf(failure, "授权核实失败，请重新打开面板");
  } finally {
    busy.value = false;
  }
}

async function begin() {
  await perform(async () => {
    if (!props.state.sourceId && !await workspace.enable()) {
      if (workspace.list.problem) throw new Error(workspace.list.problem);
      return;
    }
    migrating.value = true;
  });
}

function migrate() {
  if (!confirmed.value) return;
  void perform(() => api.mcp.migrate.mutate({ ...keys.value, legacy: legacy.value, confirmed: true }));
}

function edit(client?: McpClient, restore = false) {
  emit("loaded", props.state);
  rechecked.value = false;
  editing.value = client?.id ?? "";
  restoring.value = restore;
  originalToken.value = "";
  form.value = client ? { ...client.rights, read: [...client.rights.read] } : {
    name: "", read: ["article"], write: false, includePrivate: true, publish: false, capture: false,
  };
  error.value = "";
}

function save() {
  const parsed = mcpRights.safeParse(form.value);
  if (!parsed.success) {
    error.value = parsed.error.issues[0]?.message ?? "请核对权限";
    return;
  }
  const data = { ...keys.value, rights: parsed.data };
  if (restoring.value && !/^[0-9a-f]{64}$/.test(originalToken.value.trim())) {
    error.value = "请粘贴原客户端配置中的 SOLOBASE_MCP_TOKEN 值";
    return;
  }
  void perform(() => editing.value
    ? api.mcp.change.mutate({ ...data, id: editing.value })
    : api.mcp.register.mutate({ ...data, originalToken: restoring.value ? originalToken.value.trim() : undefined }));
}

async function revoke(client: McpClient) {
  if (!await confirmDanger(`「${client.rights.name}」的现有会话和登记配置会立即失效，已收集的资料会保留。`, "撤销客户端权限", "确认撤权")) return;
  await perform(() => api.mcp.revoke.mutate({ ...keys.value, id: client.id }));
}

function permissions(rights: McpRights) {
  return [
    ...rights.read.map(key => libraries[key]), rights.includePrivate && "含私有", rights.capture && "投递",
    rights.write && "写文章", rights.publish && "改为公开",
  ].filter(Boolean).join(" · ");
}

function setTypes() {
  if (!form.value) return;
  if (!form.value.read.includes("article")) form.value.write = false;
  if (!form.value.write) form.value.publish = false;
  if (!form.value.read.length) form.value.includePrivate = false;
}
</script>

<template>
  <section class="clients">
    <p class="location">
      {{ state.root }}
    </p>
    <template v-if="!state.managed">
      <p>当前沿用旧登记。外部客户端可读取私有文章、新建或修改文章。只读参数限制为四项读取工具。</p>
      <ElButton
        v-if="!migrating"
        type="primary"
        :loading="busy"
        @click="begin"
      >
        核实旧登记
      </ElButton>
      <div v-else>
        <p>旧服务没有登记清单。请逐项核对下方命令、Claude Code、Codex、DeepSeek Harness、其他客户端及脚本。移除旧配置并关闭相关进程，切换后旧自动化将无法读写。按客户端重新登记后再启动。</p>
        <ElInput
          v-model="legacy"
          type="textarea"
          :rows="2"
          maxlength="500"
          placeholder="旧客户端、启动脚本和自动化"
        />
        <ElCheckbox v-model="confirmed">
          我已核实所有旧入口，无法复验的进程已停止
        </ElCheckbox>
        <div>
          <ElButton
            type="primary"
            :disabled="!confirmed || !legacy.trim()"
            :loading="busy"
            @click="migrate"
          >
            切换到独立授权
          </ElButton>
          <ElButton @click="migrating = false">
            取消
          </ElButton>
        </div>
      </div>
    </template>
    <template v-else>
      <div class="row">
        <strong>已登记客户端</strong>
        <ElButton
          :loading="busy"
          @click="perform()"
        >
          复验授权
        </ElButton>
        <ElButton
          :disabled="busy"
          @click="edit(undefined, true)"
        >
          核实原凭据
        </ElButton>
        <ElButton
          type="primary"
          :disabled="busy"
          @click="edit()"
        >
          新登记
        </ElButton>
      </div>
      <p v-if="rechecked">
        已核对本机登记与当前资料源的授权范围。外部客户端是否已安装配置，需在对应客户端查看。
      </p>
      <p v-if="!state.clients.length">
        暂无客户端。旧登记已停用，请为每个客户端单独生成配置。
      </p>
      <div
        v-for="client in state.clients"
        :key="client.id"
        class="client"
      >
        <div class="row">
          <strong>{{ client.rights.name }}</strong>
          <span class="count">可用 {{ client.tools.length }} / {{ total }}</span>
          <ElButton
            :disabled="busy"
            @click="edit(client)"
          >
            调整权限
          </ElButton>
          <ElButton
            :disabled="busy"
            type="danger"
            plain
            @click="revoke(client)"
          >
            撤权
          </ElButton>
        </div>
        <p>{{ permissions(client.rights) }}</p>
        <div class="tool-grid">
          <div
            v-for="group in mcpToolGroups"
            :key="group.title"
            class="tool-group"
          >
            <div class="row">
              <strong>{{ group.title }}</strong>
              <span
                v-if="group.tools.every(tool=>client.tools.includes(tool))"
                class="allowed"
              >已授权</span>
              <span v-else>未授权</span>
            </div>
            <p>{{ group.description }}</p>
            <code>{{ group.tools.join(" · ") }}</code>
          </div>
        </div>
        <p>只读启动参数最多允许四项文章读取工具。读取私有资料、写入和投递分别受授权限制。</p>
      </div>
      <div
        v-if="form"
        class="client"
      >
        <ElInput
          v-model="form.name"
          placeholder="客户端或项目名称"
          maxlength="80"
        />
        <template v-if="restoring">
          <p>换机时先取回资料与投递记录。从原客户端的本机配置中复制 SOLOBASE_MCP_TOKEN 值，重新选择本机权限。只有同一凭据可以接续原投递记录。</p>
          <ElInput
            v-model="originalToken"
            type="password"
            autocomplete="off"
            placeholder="原登记的 SOLOBASE_MCP_TOKEN 值"
          />
        </template>
        <p>可读取的资料</p>
        <ElCheckboxGroup
          v-model="form.read"
          @change="setTypes"
        >
          <ElCheckbox
            v-for="(label, key) in libraries"
            :key="key"
            :value="key"
          >
            {{ label }}
          </ElCheckbox>
        </ElCheckboxGroup>
        <ElCheckbox
          v-model="form.includePrivate"
          :disabled="!form.read.length"
        >
          包含私有资料
        </ElCheckbox>
        <ElCheckbox v-model="form.capture">
          允许投递到收集箱
        </ElCheckbox>
        <ElCheckbox
          v-model="form.write"
          :disabled="!form.read.includes('article')"
          @change="setTypes"
        >
          直接写文章
        </ElCheckbox>
        <ElCheckbox
          v-model="form.publish"
          :disabled="!form.write"
        >
          改为公开
        </ElCheckbox>
        <p>项目投递仅新增私有待办，不会修改代码或自动归档。只需投递时可取消所有读取权限。</p>
        <p class="tools">
          可用 {{ mcpTools(form).length }} / {{ total }} · {{ mcpTools(form).join(" · ") }}
        </p>
        <ElButton
          type="primary"
          :loading="busy"
          :disabled="!form.name.trim() || !mcpTools(form).length"
          @click="save"
        >
          {{ editing ? "保存权限" : restoring ? "核实并重新授权" : "生成登记配置" }}
        </ElButton>
        <ElButton @click="form = undefined; originalToken = ''">
          取消
        </ElButton>
      </div>
    </template>
    <ElAlert
      v-if="error"
      type="error"
      :title="error"
      :closable="false"
    />
  </section>
</template>

<style scoped>
.count {margin-right:14px;color:var(--accent-text);}
.tool-grid {display:grid;grid-template-columns:repeat(auto-fit,minmax(min(220px,100%),1fr));gap:10px;}
.tool-group {padding:12px;background:var(--el-fill-color-lighter);border-radius:var(--radius-group);font-size:var(--font-size-small);color:var(--text-secondary);}
.tool-group strong {color:var(--el-text-color-primary);}
.tool-group code {overflow-wrap:anywhere;}
.tool-group .allowed {color:var(--success-text);}
.clients { margin-bottom: 14px; }
.clients p {
  margin: 8px 0;
  line-height: 1.6;
  color: var(--text-secondary);
  font-size: var(--font-size-small);
  overflow-wrap: anywhere;
}
.clients .tools, .clients .location { font: var(--font-size-tiny)/1.6 var(--font-mono); }
.client { margin-top: 14px; padding-top: 14px; border-top: 1px solid var(--separator); }
.row { display: flex; align-items: center; }
.row strong { flex: 1; min-width: 0; overflow-wrap: anywhere; }
</style>
