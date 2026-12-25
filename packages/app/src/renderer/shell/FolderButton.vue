<script setup lang="ts">
import { ElButton } from "element-plus";
import { Plus } from "lucide-vue-next";
import { computed, shallowRef } from "vue";
import type { AbilityNode } from "../stores/ability.ts";
import AbilityCreate from "./AbilityCreate.vue";
import FolderMenu from "./FolderMenu.vue";

/** 每行仅放入口，按需挂载当前弹窗。 */
const props = defineProps<{ row?: string; title?: string; ability?: AbilityNode | true }>();
const emit = defineEmits<{ create: [folder: string] }>();
const anchor = shallowRef<HTMLElement>();
const label = computed(() => props.row ? "在「" + props.title + "」中新建" : props.ability ? "新建" : "新建到指定目录");
function toggle(event: MouseEvent) {
  anchor.value = anchor.value ? undefined : event.currentTarget as HTMLElement;
}
</script>

<template>
  <ElButton
    text
    :class="['folder-button', { compact: row }]"
    :aria-label="label"
    :title="label"
    :aria-expanded="!!anchor"
    @click.stop="toggle"
    @keydown.enter.stop
    @keydown.space.stop
  >
    <Plus :size="row ? 14 : 17" />
  </ElButton>
  <AbilityCreate
    v-if="anchor && ability"
    :anchor="anchor"
    :target="ability"
    :directory="false"
    @close="anchor = undefined"
  />
  <FolderMenu
    v-else-if="anchor"
    :anchor="anchor"
    :row="row"
    @create="emit('create', $event)"
    @close="anchor = undefined"
  />
</template>

<style scoped>
.folder-button {
  flex: none;
  padding: 0;
  width: 26px;
  height: 26px;
  color: var(--text-secondary);
}
.folder-button.compact { width: 20px; height: 20px; color: var(--text-tertiary); }
.folder-button:hover, .folder-button[aria-expanded=true] { color: var(--accent-text); background: var(--accent-soft); }
</style>
