<script setup lang="ts">
import { SKILL_FIELDS, type SkillFields } from "@sololog/core/contract";
import { ElButton, ElInput } from "element-plus";
import { Plus, X } from "lucide-vue-next";
const skill = defineModel<SkillFields>({ required: true });
</script>

<template>
  <section class="skill-form">
    <template
      v-for="field in SKILL_FIELDS"
      :key="field.key"
    >
      <h2>{{ field.title }}</h2>
      <template v-if="field.key === 'steps'">
        <div
          v-for="(_, i) in skill.steps"
          :key="i"
          class="step"
        >
          <span>{{ i + 1 }}.</span>
          <ElInput
            v-model="skill.steps[i]"
            data-field="steps"
            type="textarea"
            :autosize="{ minRows: 1 }"
            :aria-label="'步骤 ' + (i + 1)"
          />
          <ElButton
            text
            :icon="X"
            :aria-label="'移除步骤 ' + (i + 1)"
            :disabled="skill.steps.length === 1"
            @click="skill.steps.splice(i, 1)"
          />
        </div>
        <ElButton
          link
          :icon="Plus"
          @click="skill.steps.push('')"
        >
          添加步骤
        </ElButton>
      </template>
      <ElInput
        v-else
        v-model="skill[field.key]"
        :data-field="field.key"
        :aria-label="field.title"
        :placeholder="field.key === 'inputs' ? '列出使用时需要的输入' : field.title"
        type="textarea"
        :autosize="{ minRows: 2 }"
      />
    </template>
  </section>
</template>

<style scoped>
h2 {
  margin: 24px 0 10px;
  font-size: var(--font-size-title);
}

.step {
  display: flex;
  align-items: center;
  gap: 10px;
  margin-bottom: 10px;
  overflow-wrap: anywhere;
}


.step span {
  flex-shrink: 0;
  white-space: nowrap;
}
</style>
