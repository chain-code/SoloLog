<script setup lang="ts">
import { RESOURCE_TABS, RESOURCE_READING_FIELDS, type DraftInput, type ResourceDetail, type ResourceRef, type SkillFile } from "@sololog/core/contract";
import { computed } from "vue";
import { ElButton } from "element-plus";
import { api, messageOf } from "../../api/index.ts";
import { useUiStore } from "../../stores/ui.ts";
import { useNavigation } from "../../shell/navigation.ts";
import ResourceFrame, { type ProjectReading } from "../../components/ResourceFrame.vue";
import { fileKey, useAbilityStore } from "../../stores/ability.ts";
import { useResourcesStore } from "../../stores/resources.ts";
import { editableFiles, permissionLabels, resourceKey, stepInput } from "../../stores/resourceUtils.ts";

const props = defineProps<{ item: DraftInput; files: SkillFile[]; detail?: ResourceDetail; project?: ProjectReading }>();
const library = useResourcesStore();
const nav = useNavigation();
const ability=useAbilityStore();
const entries=computed(()=>props.project?undefined:props.detail?.executionFiles);
const ui = useUiStore();
function openUrl(url?: string) {
  if (url) void api.shell.openExternal.mutate({ url }).catch((error: unknown) => ui.error(messageOf(error)));
}
const tabs = computed(() => props.item.agent ? RESOURCE_TABS.agents : props.item.workflow ? RESOURCE_TABS.workflows : RESOURCE_TABS.tools);
const agentFields = computed(() => RESOURCE_READING_FIELDS.agents.filter(field =>
  (!entries.value||!["role","instructions"].includes(field.key))&&
  (!props.project || field.key !== "example" || props.item.agent?.example)));
function target(ref: ResourceRef) {
  if (props.project) return props.project.related.find(r => r.draftId === ref.id || r.library?.id === ref.id);
  return library.lookup(ref);
}
function label(ref: ResourceRef | null, executor = "") {
  if (!ref) return executor || "人工确认";
  const row = props.project?.stored ? library.lookup(ref) : target(ref);
  return row?.title ?? "已失效 · " + resourceKey(ref);
}
function canOpen(ref: ResourceRef) {
  return !!(props.detail || props.project) && !!target(ref)?.version;
}
function open(ref: ResourceRef) {
  const destination = target(ref);
  if (!destination) return;
  if (props.project) props.project.open(destination.id);
  else void nav.openResource(ref);
}
</script>

<template>
  <ResourceFrame
    :item="item"
    :files="!project && item.type === 'tool' ? editableFiles('tool', files) : files"
    :detail="detail"
    :project="project"
    :tabs="tabs"
  >
    <template
      v-if="$slots.header"
      #header="actions"
    >
      <slot
        name="header"
        v-bind="actions"
      />
    </template>
    <template v-if="entries">
      <h2>{{ item.agent?'客户端角色文件':'工作流定义' }}</h2>
      <ElButton
        v-for="path in entries"
        :key="path"
        link
        type="primary"
        @click="ability.open(fileKey(item.id,path))"
      >
        {{ path }}
      </ElButton>
    </template>
    <template v-if="item.tool">
      <template
        v-for="field in RESOURCE_READING_FIELDS.tools"
        :key="field.key"
      >
        <template v-if="field.key === 'purpose' || (item.tool[field.key] && (field.key !== 'sourceUrl' || item.tool.kind === 'url'))">
          <h2>{{ field.title }}</h2>
          <ElButton
            v-if="(field.key === 'url' || field.key === 'sourceUrl') && detail"
            link
            type="primary"
            class="tool-url"
            @click="openUrl(item.tool[field.key])"
          >
            {{ item.tool[field.key] }}
          </ElButton>
          <p v-else>
            {{ item.tool[field.key] || "待填写" }}
          </p>
        </template>
      </template>
    </template>
    <template v-else-if="item.agent">
      <template
        v-for="field in agentFields"
        :key="field.key"
      >
        <h2>{{ field.title }}</h2>
        <p v-if="field.key === 'permissions'">
          {{ item.agent.permissions.map(key => permissionLabels[key]).join("、") || (project ? "未声明" : "无") }}
        </p>
        <p v-else-if="field.key === 'dependencies'">
          <span v-if="!item.agent.dependencies.length">无</span>
          <ElButton
            v-for="ref in item.agent.dependencies"
            :key="resourceKey(ref)"
            link
            type="primary"
            :disabled="!canOpen(ref)"
            :title="project ? undefined : library.lookup(ref)?.path"
            @click="open(ref)"
          >
            {{ label(ref) }}
          </ElButton>
        </p>
        <p v-else>
          {{ item.agent[field.key] || "待填写" }}
        </p>
      </template>
    </template>
    <template v-else-if="item.workflow&&!entries">
      <template
        v-for="field in RESOURCE_READING_FIELDS.workflows"
        :key="field.key"
      >
        <h2>{{ field.title }}</h2>
        <ol v-if="field.key === 'steps'">
          <li
            v-for="(step, i) in item.workflow.steps"
            :key="i"
          >
            <ElButton
              v-if="step.executor && canOpen(step.executor)"
              link
              type="primary"
              :title="project ? undefined : library.lookup(step.executor)?.path"
              @click="open(step.executor)"
            >
              {{ label(step.executor) }}
            </ElButton>
            <b v-else>{{ label(step.executor,project?.executors?.[i]) }}</b> · {{ step.action || "待填写" }}
            <p>输入 · {{ stepInput(item.workflow,i) || "待填写" }}</p>
            <p>输出 · {{ step.output || "待填写" }}</p>
          </li>
        </ol>
        <p v-else>
          {{ item.workflow[field.key] || "待填写" }}
        </p>
      </template>
    </template>
  </ResourceFrame>
</template>

<style scoped>
.tool-url { max-width: 100%; white-space: normal; overflow-wrap: anywhere; }
.project-reading li > p { color:var(--text-secondary); font-size:var(--font-size-lead); }
.project-reading li:has(> p) + li { margin-top:12px; }
</style>
