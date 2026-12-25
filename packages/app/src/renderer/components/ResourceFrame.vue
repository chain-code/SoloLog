<script lang="ts">
import type { ProjectOriginal } from "@sololog/core/contract";

/** PROJ-08 本机页只提供读取与定位能力，阅读位置与资料库路由分开。 */
export interface ProjectReading extends Pick<ProjectOriginal,"related"|"entries"|"executors"> {
  stored?: boolean;
  readFile: (path: string) => Promise<{ text?: string }>;
  open: (id: string) => void;
  position: { tab?: number; file?: string; offsets?: Record<string, number> };
}
</script>

<script setup lang="ts">
import type { DraftInput, ResourceDetail, SkillFile } from "@sololog/core/contract";
import { ElButton } from "element-plus";
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from "vue";
import { api, messageOf } from "../api/index.ts";
import { runCommand } from "../shell/commands.ts";
import { ChevronRight } from "lucide-vue-next";
import { LIBRARY_ICONS, useNavigation } from "../shell/navigation.ts";
import { projectKinds } from "../stores/projects.ts";
import { useResourcesStore } from "../stores/resources.ts";
import { resourceLabels } from "../stores/resourceUtils.ts";
import { useUiStore } from "../stores/ui.ts";
import { useWorkspaceStore } from "../stores/workspace.ts";
import HistoryButton from "./HistoryButton.vue";
import VisibilitySwitch from "./VisibilitySwitch.vue";
import RunAction from "./runs/RunAction.vue";
import InstallButton from "../features/projects/InstallButton.vue";
import Relations from "./Relations.vue";
import ResourceFiles from "./ResourceFiles.vue";

const props = defineProps<{ item: DraftInput; files: SkillFile[]; detail?: ResourceDetail; project?: ProjectReading; tabs: readonly string[] }>();
const library = useResourcesStore();
const workspace = useWorkspaceStore();
const ui = useUiStore();
const nav = useNavigation();
const preview = ref({ tab:0, file:"" });
const reading = computed(() => props.project?.position ?? (props.detail ? library.reading : preview.value));
const hasFilesTab = computed(() => props.item.tool?.kind !== "url" || props.files.length > 0);
const active = computed(() => {
  const tab = reading.value.tab ?? 0;
  return tab === 1 && !hasFilesTab.value ? 0 : tab;
});
const panel = ref<HTMLElement>();
const part = computed(() => active.value === 1 ? "file:" + (reading.value.file || props.files[0]?.path) : String(active.value));
const readFile = computed(() => {
  const target = props.detail;
  if (props.project) return props.project.readFile;
  if (target) return (path: string) => api.library.file.query({ ...library.current(target), path });
  return undefined;
});

function openFile() {
  reading.value.file = props.files[0]?.path ?? "";
  reading.value.tab = 1;
}

function remember(key: string) {
  const state = props.project?.position;
  if (state && panel.value) (state.offsets ??= {})[key] = panel.value.scrollTop;
}

async function restore() {
  if (!props.project) return;
  await nextTick();
  if (panel.value) panel.value.scrollTop = props.project.position.offsets?.[part.value] ?? 0;
}

watch(part, (_, previous) => {
  remember(previous);
  void restore();
});
onMounted(restore);
onBeforeUnmount(() => remember(part.value));

async function changeVisibility(value: boolean): Promise<void> {
  const target = props.detail;
  if (!target || library.busy) return;
  library.busy = true;
  try {
    const item = await api.library.visibility.mutate({ ...library.current(target), private: value });
    if (library.detail?.id === target.id) library.accept(item);
    await Promise.all([library.refresh(), workspace.refresh()]);
    if (value) ui.success("已设为私有，已上线的旧版仍需撤下");
  } catch (error) {
    ui.error(messageOf(error));
  } finally {
    library.busy = false;
  }
}

</script>

<template>
  <article
    class="sb-skill"
    :class="{ 'project-reading': project }"
  >
    <div
      v-if="detail && !project"
      class="access"
    >
      <VisibilitySwitch
        :model-value="detail.private"
        :inherited="detail.inherited"
        :disabled="library.busy || !!detail.damaged"
        @change="changeVisibility"
      />
      <RunAction
        v-if="!detail.damaged"
        :key="library.binding + detail.id + detail.version"
        :detail="detail"
      />
      <InstallButton :detail="detail" />
      <HistoryButton />
      <ElButton
        text
        :disabled="library.busy"
        @click="library.editing = true"
      >
        编辑
      </ElButton>
      <ElButton
        text
        :disabled="library.busy"
        @click="runCommand('resource.remove')"
      >
        删除
      </ElButton>
    </div>
    <slot
      name="header"
      :open-file="openFile"
    >
      <h1>{{ item.title || "未命名 " + resourceLabels[item.type] }}</h1>
    </slot>
    <p
      v-if="detail?.missing.length"
      class="missing"
    >
      {{ detail.damaged ? "请在编辑中替换原件或从版本恢复" : "待配置" }} · {{ detail.missing.join("、") }}
    </p>
    <div class="sb-skill-tabs">
      <template
        v-for="(tab, index) in tabs"
        :key="tab"
      >
        <ElButton
          v-if="index !== 1 || hasFilesTab"
          text
          :aria-label="tab"
          :aria-current="active === index ? 'page' : undefined"
          @click="reading.tab = index"
        >
          {{ tab }}
          <span
            v-if="project && index === 1"
            class="count"
          >{{ files.length }}</span>
        </ElButton>
      </template>
    </div>
    <section
      ref="panel"
      class="sb-skill-panel"
      :aria-label="tabs[active]"
      :tabindex="project ? 0 : undefined"
    >
      <slot v-if="active === 0" />
      <ResourceFiles
        v-else-if="active === 1"
        v-model:path="reading.file"
        :files="files"
        :entries="project?.entries"
        :damaged="detail?.damaged"
        :read="readFile"
        :version="item.tool?.version"
        @loaded="restore"
      />
      <template v-else-if="project">
        <p
          v-if="!project.related.length"
          class="sb-empty-message"
        >
          当前项目没有关联资源
        </p>
        <ElButton
          v-for="link in project.related"
          :key="link.id"
          text
          class="related"
          @click="project.open(link.id)"
        >
          <component
            :is="LIBRARY_ICONS[projectKinds[link.type].icon]"
            class="related-icon"
          />
          <span>
            <b>{{ link.title }}</b>
            <small>{{ link.description }}</small>
          </span>
          <ChevronRight :size="16" />
        </ElButton>
      </template>
      <Relations
        v-else-if="detail"
        :item="detail"
      />
      <template v-else-if="item.source">
        <h2>来源文章</h2>
        <ElButton
          v-if="item.source.path"
          link
          type="primary"
          @click="nav.openDoc(item.source.path)"
        >
          {{ item.source.path }}
        </ElButton>
        <p v-else>
          来源文章已失效
        </p>
      </template>
      <p
        v-else
        class="sb-empty-message"
      >
        暂无关联资源
      </p>
      <p v-if="active === 2 && !project && item.source">
        提炼版本 {{ item.source.version }}
      </p>
    </section>
  </article>
</template>

<style scoped>
.access { float:right; display:flex; flex-wrap:wrap; max-width:calc(100% - 12px); align-items:center; margin-left:12px; gap:6px; }
.access .el-button { margin:0; }
.missing { color:var(--danger-text); }
.project-reading { display:flex; flex-direction:column; height:100%; min-height:0; margin:0 auto; width:100%; max-width:var(--resource-width); }
.project-reading .sb-skill-tabs { margin-top:16px; flex-shrink:0; }
.project-reading .count { margin-left:6px; padding:2px 6px; border-radius:var(--radius); background:var(--group-bg); font-size:var(--font-size-tiny); }
[aria-current="page"] .count { background:var(--accent-soft); }
.project-reading .sb-skill-panel { min-height:0; flex:1; overflow:auto; overscroll-behavior:contain; padding:0 8px 32px 0; }
.project-reading .sb-empty-message { margin:32px 0; text-align:center; }
.related.el-button { display:flex; height:auto; width:100%; margin:0; padding:14px 6px; justify-content:flex-start; text-align:left; border-bottom:1px solid var(--separator); white-space:normal; }
.related :deep(> span) { display:flex; width:100%; gap:14px; }
.related :deep(> span > span) { display:block; min-width:0; flex:1; }
.related-icon { box-sizing:border-box; padding:8px; width:36px; height:36px; border-radius:var(--radius-group); background:var(--accent-soft); color:var(--accent-text); }
.related small { display:block; color:var(--text-secondary); margin-top:6px; font-size:var(--font-size-ui); }
</style>
