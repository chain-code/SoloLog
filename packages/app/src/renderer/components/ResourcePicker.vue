<script setup lang="ts">
import type { ResourceRef, ResourceType } from "@sololog/core/contract";
import { ElOption, ElSelect } from "element-plus";
import { computed } from "vue";
import { resourceKey, resourceLabel, resourceRef } from "../stores/resourceUtils.ts";
import { useResourcesStore } from "../stores/resources.ts";

const props = defineProps<{ label: string; types?: ResourceType[]; exclude?: ResourceRef; human?: boolean }>();
const value = defineModel<ResourceRef | null>({ required: true });
const library = useResourcesStore();
const rows = computed(() => library.items.filter(item =>
  (!props.types || props.types.includes(item.type)) && (!props.exclude || resourceKey(props.exclude) !== resourceKey(item))));
const selected = computed({
  get: () => value.value ? resourceKey(value.value) : props.human ? "human" : "",
  set: (key: string) => {
    const item = rows.value.find(row => resourceKey(row) === key);
    value.value = item ? resourceRef(item) : null;
  },
});
</script>

<template>
  <ElSelect
    v-model="selected"
    :aria-label="label"
    :placeholder="label"
    filterable
  >
    <ElOption
      v-if="human"
      value="human"
      label="人工确认"
    />
    <ElOption
      v-if="value && !library.lookup(value)"
      :value="resourceKey(value)"
      :label="'已失效 · ' + resourceKey(value)"
      disabled
    />
    <ElOption
      v-for="item in rows"
      :key="resourceKey(item)"
      :value="resourceKey(item)"
      :label="resourceLabel(item)"
    />
  </ElSelect>
</template>
