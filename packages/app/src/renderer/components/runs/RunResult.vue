<script setup lang="ts">
import type { ResourceRef, RunView } from "@sololog/core/contract";
import { ElButton } from "element-plus";
import { ref } from "vue";
import { useResourcesStore } from "../../stores/resources.ts";
import { useWorkspaceStore } from "../../stores/workspace.ts";
import ResourcePicker from "../ResourcePicker.vue";
import type { RunSession } from "./useRun.ts";

const props = defineProps<{ run: RunSession; view: RunView }>();
defineEmits<{ discardReview: [] }>();
const workspace = useWorkspaceStore();
const library = useResourcesStore();
const target = ref<ResourceRef | null>(null);

async function review(value: ResourceRef | null) {
  target.value = value;
  if (value) await props.run.review(value);
  target.value = null;
}

async function save() {
  await props.run.save();
  if (props.view.saved) await workspace.refresh();
}
</script>

<template>
  <section class="panel">
    <small>{{ view.source.title }} · 版本 {{ view.source.version }}</small>
    <p v-if="view.input">
      本次输入 {{ view.input }}
    </p>
    <p
      v-for="source in view.references"
      :key="source.id"
    >
      附加参考 {{ source.title }}
    </p>
  </section>
  <section>
    <b>运行结果</b>
    <p>{{ view.result }}</p>
  </section>
  <section v-if="view.source.type === 'agent'">
    <p v-if="view.appended">
      已追加到文章
    </p>
    <div
      v-else-if="run.appendix"
      class="panel"
    >
      <b>即将追加到《{{ run.appendix.target.title }}》</b>
      <p><small>{{ library.lookup(run.appendix.target)?.path }} · 版本 {{ run.appendix.target.version }}</small></p>
      <p>{{ run.appendix.text }}</p>
      <ElButton
        :disabled="run.busy"
        @click="$emit('discardReview')"
      >
        取消追加
      </ElButton>
      <ElButton
        type="primary"
        :disabled="run.busy"
        @click="run.append"
      >
        确认追加到文章
      </ElButton>
    </div>
    <ResourcePicker
      v-else-if="!run.busy"
      :model-value="target"
      label="追加到文章"
      :types="['article']"
      @update:model-value="review"
    />
  </section>
  <div v-if="!run.appendix">
    <p v-if="view.saved">
      已存入收集箱 · 私有文章待办
    </p>
    <template v-else>
      <ElButton
        type="primary"
        :disabled="run.busy"
        @click="save"
      >
        存入收集箱
      </ElButton>
      <small> 保存为私有文章待办，附来源、步骤和版本</small>
    </template>
  </div>
</template>
