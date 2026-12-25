<script setup lang="ts">
import { RESOURCE_FIELDS, type CommandArgs, type ResourceDetail } from "@sololog/core/contract";
import { useDebounceFn } from "@vueuse/core";
import { ElAlert, ElButton, ElInput, ElOption, ElSelect, ElUpload, type UploadFile } from "element-plus";
import { ArrowLeft, ArrowUpRight, Folder } from "lucide-vue-next";
import { computed, nextTick, onBeforeUnmount, ref, toRaw, watch } from "vue";
import { openResourceLink } from "../../shell/useLibraryPages.ts";
import { messageOf } from "../../api/index.ts";
import Relations from "../../components/Relations.vue";
import RunAction from "../../components/runs/RunAction.vue";
import HistoryButton from "../../components/HistoryButton.vue";
import VisibilitySwitch from "../../components/VisibilitySwitch.vue";
import { runCommand } from "../../shell/commands.ts";
import { useNavigation } from "../../shell/navigation.ts";
import { editableFiles } from "../../stores/resourceUtils.ts";
import { useResourcesStore } from "../../stores/resources.ts";
import { folderPaths } from "../../stores/treeUtils.ts";
import { useUiStore } from "../../stores/ui.ts";
import { readData, type Attachment } from "../../stores/workspace.ts";
import { cardIcons, cardRow } from "./BookmarkCards.vue";

const props = defineProps<{
  item: ResourceDetail;
  update: (input: CommandArgs<"library.update">, title:string) => Promise<ResourceDetail|undefined>;
}>();
const catalog = useResourcesStore();
const ui = useUiStore();
const nav = useNavigation();
const busy = computed(() => catalog.busy);
const mark = computed(() => props.item.bookmark);
const tool = computed(() => props.item.draft?.tool);
const file = computed(() => editableFiles("tool", props.item.files)[0]);
const row = computed(() => cardRow(props.item));
const card = computed(() => row.value.card);
const directories = computed(() => {
  const entries = [...catalog.folders,...catalog.items].filter(item => item.type === props.item.type);
  return [...new Set(["",...entries.flatMap(item => folderPaths(item.folder))])];
});
const facts = RESOURCE_FIELDS.bookmarks.filter(field =>
  field.key !== "note" && field.key !== "description" && field.key !== "url" && field.key !== "fetchedAt");
const legacy = computed(() => RESOURCE_FIELDS.tools.filter(field =>
  field.key === "usage" || field.key === "version" || field.key === "output" || (field.key === "platform" && tool.value?.kind === "url")));

function fields() {
  return {
    title: props.item.title, folder: props.item.folder, private:props.item.private,
    url: row.value.url ?? "", summary:row.value.summary,
    note:mark.value?.note ?? props.item.note ?? "", platform:tool.value?.platform ?? "",
  };
}
const form = ref(fields());
const error = ref("");
const replacement = ref<Attachment>();
let revision = 0;
let saving: Promise<boolean> | undefined;

function changes(item:ResourceDetail): CommandArgs<"library.update"> {
  const {title,folder,url,summary,platform,note} = form.value;
  const common = { ...catalog.current(item), private:form.value.private, folder, note };
  const draft = structuredClone(toRaw(item.draft));
  if (!draft?.tool) return { ...common, title, description:summary, url: url.trim() };
  draft.title = title;
  draft.tool.url = url.trim();
  draft.tool.purpose = summary;
  draft.tool.platform = platform;
  const next = replacement.value;
  const removed = next && file.value && file.value.path !== next.path ? [file.value.path] : [];
  return { ...common, draft, attachments:next ? [toRaw(next)] : [], removeFiles:removed };
}

function reset() {
  scheduled.cancel();
  error.value = "";
  replacement.value = undefined;
  form.value = fields();
  catalog.editing = false;
  catalog.editPreview = "";
}

async function persist() {
  catalog.busy = true;
  error.value = "";
  try {
    while (catalog.editing) {
      const item = props.item;
      const sequence = revision;
      const input = changes(item);
      const result = await props.update(input,item.title);
      if (!result) {
        form.value.private = item.private;
        form.value.folder = item.folder;
        return false;
      }
      if (!catalog.applyCard(input.binding,item,result,sequence === revision)) return false;
      replacement.value = undefined;
      if (!item.private && result.private) ui.success("已设为私有，已上线的旧版仍需撤下");
      if (item.folder !== result.folder) await catalog.refresh();
      // 下一次提交从 props 取版本，先让父组件传回这次的保存回执。
      if (sequence !== revision) await nextTick();
    }
    return true;
  } catch (failure) {
    error.value = messageOf(failure);
    return false;
  } finally {
    catalog.busy = false;
    saving = undefined;
  }
}

function save():Promise<boolean> {
  scheduled.cancel();
  if (saving) return saving;
  if (!catalog.editing || catalog.busy) return Promise.resolve(!catalog.editing);
  saving = persist();
  return saving;
}

const scheduled = useDebounceFn(save, 500);
function changed() {
  revision++;
  catalog.editing = true;
  const { title,url,summary,platform } = form.value;
  catalog.editPreview = JSON.stringify({title,url,summary,platform});
  error.value = "";
  void scheduled();
}
watch(form, (current,old) => {
  if (current === old) changed();
}, { deep:true, flush:"sync" });
watch(() => props.item, () => { if (!catalog.editing) reset(); });
onBeforeUnmount(scheduled.cancel);

async function replace(upload: UploadFile) {
  if (!upload.raw || catalog.busy) return;
  catalog.busy = true;
  try {
    const base64 = await readData(upload.raw);
    replacement.value = { path:upload.name, purpose:file.value?.purpose ?? "", base64 };
    changed();
  } catch (failure) {
    error.value = messageOf(failure);
  } finally {
    catalog.busy = false;
  }
}

function back() {
  const name = mark.value ? "bookmarks" : "tools";
  if (window.history.state.back?.startsWith("/" + name)) nav.back();
  else void nav.openPage(name);
}
function date(value:string) {
  return value ? new Date(value).toLocaleString("zh-CN") : "暂无记录";
}

defineExpose({save});
</script>

<template>
  <article class="sb-card-detail">
    <header>
      <ElButton
        text
        :icon="ArrowLeft"
        :aria-label="mark ? '返回全部收藏' : '返回全部工具'"
        @click="back"
      >
        {{ mark ? "全部收藏" : "全部工具" }}
      </ElButton>
      <HistoryButton :disabled="catalog.editing || catalog.busy" />
      <slot />
    </header>
    <div class="sb-card-access">
      <span
        class="sb-card-icon"
        :class="card.tone"
      >
        <component
          :is="cardIcons[card.icon]"
          :size="21"
        />
      </span>
      {{ card.kind }}
      <small role="status">{{ error ? "未保存" : catalog.editing ? "保存中…" : "已自动保存" }}</small>
      <VisibilitySwitch
        v-model="form.private"
        :inherited="item.inherited && item.folder === form.folder"
        :disabled="catalog.busy"
      />
      <span
        v-if="tool && !item.damaged"
        :inert="catalog.editing"
      >
        <RunAction
          :key="item.version"
          :detail="item"
        />
      </span>
      <ElButton
        text
        :disabled="catalog.busy || catalog.editing"
        @click="runCommand('resource.remove')"
      >
        {{ mark ? "移除收藏" : "删除" }}
      </ElButton>
    </div>
    <ElAlert
      v-if="error"
      type="error"
      :title="error"
      :closable="false"
    >
      <ElButton
        text
        @click="save"
      >
        重试
      </ElButton>
      <ElButton
        text
        @click="reset"
      >
        放弃未保存修改
      </ElButton>
    </ElAlert>
    <h1>
      <ElInput
        v-model="form.title"
        aria-label="名称"
        placeholder="输入名称"
        maxlength="200"
      />
    </h1>
    <p
      v-if="item.missing.length"
      class="missing"
    >
      {{ item.damaged ? "请替换原件或从版本恢复" : "待配置" }} · {{ item.missing.join("、") }}
    </p>
    <dl class="sb-card-fields">
      <div>
        <dt>所在目录</dt>
        <dd>
          <ElSelect
            v-model="form.folder"
            aria-label="所在目录"
            placeholder="根目录"
            :empty-values="[null,undefined]"
          >
            <template #prefix>
              <Folder :size="15" />
            </template>
            <ElOption
              v-for="path in directories"
              :key="path"
              :value="path"
              :label="path.replaceAll('/',' / ') || '根目录'"
            />
          </ElSelect>
        </dd>
      </div>
      <div v-if="mark || tool?.kind === 'url'">
        <dt>{{ mark ? "原链接" : "网址" }}</dt>
        <dd class="link">
          <span v-if="row.repository">{{ form.url }}</span>
          <ElInput
            v-else
            v-model="form.url"
            :aria-label="mark ? '原链接' : '网址'"
            placeholder="https://"
          />
          <ElButton
            text
            :icon="ArrowUpRight"
            aria-label="打开原链接"
            :disabled="catalog.editing"
            @click="openResourceLink(form.url)"
          />
        </dd>
      </div>
      <div v-if="tool?.kind === 'file'">
        <dt>本地文件</dt>
        <dd>
          {{ replacement?.path || file?.path }}
          <ElUpload
            :auto-upload="false"
            :show-file-list="false"
            :disabled="busy"
            :on-change="replace"
          >
            <ElButton text>
              替换文件
            </ElButton>
          </ElUpload>
          <p v-if="file && !replacement">
            {{ file.size.toLocaleString() }} B · 校验值 {{ file.digest }}
          </p>
        </dd>
      </div>
      <div>
        <dt>{{ mark ? "简介" : "用途" }}</dt>
        <dd>
          <ElInput
            v-model="form.summary"
            type="textarea"
            :aria-label="mark ? '简介' : '用途'"
            :autosize="{minRows:3}"
            placeholder="直接填写中文说明"
          />
        </dd>
      </div>
      <div v-if="tool?.kind === 'file'">
        <dt>适用平台</dt>
        <dd>
          <ElInput
            v-model="form.platform"
            aria-label="适用平台"
          />
        </dd>
      </div>
      <template v-if="tool">
        <template
          v-for="field in legacy"
          :key="field.key"
        >
          <div v-if="tool[field.key]">
            <dt>{{ field.title }}</dt>
            <dd>{{ tool[field.key] }}</dd>
          </div>
        </template>
        <div v-if="tool.sourceUrl && tool.kind === 'url'">
          <dt>来源</dt>
          <dd>
            <ElButton
              link
              type="primary"
              @click="openResourceLink(tool.sourceUrl)"
            >
              {{ tool.sourceUrl }}
            </ElButton>
          </dd>
        </div>
      </template>
    </dl>
    <section
      v-if="row.repository && mark"
      class="sb-card-facts"
    >
      <h2>仓库数据<small>{{ mark.fetchedAt ? "更新于 " + date(mark.fetchedAt) : "暂无数据" }}</small></h2>
      <dl v-if="mark.fetchedAt">
        <div
          v-for="field in facts"
          :key="field.key"
        >
          <dt>{{ field.title }}</dt>
          <dd>{{ field.key === "pushedAt" ? date(mark.pushedAt) : mark[field.key] === "" ? "—" : mark[field.key] }}</dd>
        </div>
      </dl>
    </section>
    <h2>个人备注 <small>仅自己可见</small></h2>
    <ElInput
      v-model="form.note"
      type="textarea"
      aria-label="个人备注"
      placeholder="记下收藏理由或使用心得…"
      :autosize="{minRows:3}"
    />
    <h2>关联资源</h2>
    <Relations :item="item" />
  </article>
</template>

<style scoped>
.sb-card-access small { margin-left:auto; }
.sb-card-access .el-button { margin:0; }
.sb-card-fields dt { padding-top:6px; }
.link { display:flex; align-items:center; gap:8px; }
.link span { padding-left:10px; flex:1; }
.missing { color:var(--danger-text); }
.sb-card-detail :deep(.el-input__wrapper:not(.is-focus)),
.sb-card-detail :deep(.el-textarea__inner:not(:focus)),
.sb-card-detail :deep(.el-select__wrapper:not(.is-focused)) { box-shadow:none; }
.sb-card-detail :deep(.el-input__wrapper:hover), .sb-card-detail :deep(.el-textarea__inner:hover) { background:var(--group-bg); }
.sb-card-detail h1 :deep(.el-input) { font-size:inherit; }
.sb-card-detail h1 :deep(.el-input__inner) { height:1.8em; font-weight:650; }
.sb-card-fields .el-select { width:min(100%,360px); }
.sb-card-fields p { margin:4px 0; color:var(--text-secondary); font-size:var(--font-size-small); }
</style>
