<script setup lang="ts">
import { type DraftInput, SKILL_FIELDS, SKILL_TABS, type ResourceDetail, type SkillFile } from "@sololog/core/contract";
import { computed } from "vue";
import ResourceFrame, { type ProjectReading } from "../../components/ResourceFrame.vue";
import ResourceMarkdown from "../../components/ResourceMarkdown.vue";

const props = defineProps<{ item: DraftInput; files: SkillFile[]; detail?: ResourceDetail; project?: ProjectReading }>();
const fields = computed(() => SKILL_FIELDS.filter(field => !props.project || props.item.skill[field.key].length));
</script>

<template>
  <ResourceFrame
    :item="item"
    :files="files"
    :detail="detail"
    :project="project"
    :tabs="SKILL_TABS"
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
    <template v-if="item.body">
      <p
        v-if="item.skill.scenario && item.skill.scenario !== item.title"
        class="sb-lead"
      >
        {{ item.skill.scenario }}
      </p>
      <ResourceMarkdown
        :source="item.body"
        :title="item.title"
      />
    </template>
    <template v-else>
      <template
        v-for="field in fields"
        :key="field.key"
      >
        <h2>{{ field.title }}</h2>
        <ol v-if="field.key === 'steps'">
          <li
            v-for="(step, i) in item.skill.steps.length ? item.skill.steps : ['']"
            :key="i"
          >
            {{ step || "待填写" }}
          </li>
        </ol>
        <p v-else>
          {{ item.skill[field.key] || "待填写" }}
        </p>
      </template>
    </template>
  </ResourceFrame>
</template>
