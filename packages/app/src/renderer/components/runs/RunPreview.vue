<script setup lang="ts">
import type { RunStep, RunView } from "@sololog/core/contract";
import { ElButton, ElInput } from "element-plus";
import { useResourcesStore } from "../../stores/resources.ts";
import { permissionLabels, resourceKey, resourceLabels } from "../../stores/resourceUtils.ts";

defineProps<{ view: RunView; path: string; busy: boolean }>();
defineEmits<{ reveal: [path: string] }>();
const text = defineModel<string>({ required: true });
const library = useResourcesStore();

function permissions(step: RunStep) {
  return Object.entries(permissionLabels).filter(([key]) => step.permissions.includes(key)).map(([, value]) => value).join("、");
}
</script>

<template>
  <section>
    <b>来源 {{ view.source.title }}</b>
    <p><small>{{ path }} · 版本 {{ view.source.version }}</small></p>
    <p v-if="view.input">
      初始输入 {{ view.input }}
    </p>
    <p
      v-for="ref in view.references"
      :key="resourceKey(ref)"
    >
      附加参考 {{ ref.title }} <small>版本 {{ ref.version }}</small>
    </p>
    <p v-if="!view.dependencies.length">
      依赖 无
    </p>
    <p
      v-for="dep in view.dependencies"
      :key="resourceKey(dep)"
    >
      依赖 {{ resourceLabels[dep.type] }} {{ dep.title }} <small>版本 {{ dep.version }}</small>
    </p>
  </section>
  <section
    v-for="file in view.files"
    :key="file.path"
    class="panel"
  >
    <b>{{ file.kind }} · {{ file.path }}</b>
    <p>{{ file.platform }} · 版本 {{ file.version }} · {{ file.size }} B</p>
    <p><small>校验值 {{ file.digest }}</small></p>
    <p v-if="file.interpreter">
      解释器 {{ file.interpreter }}
    </p>
    <p>参数与输入 {{ file.parameters || "未指定" }}</p>
    <p v-if="file.target">
      目标 {{ file.target }} · {{ file.conflict }}
    </p>
    <ElButton
      :disabled="busy"
      @click="$emit('reveal', file.path)"
    >
      定位文件
    </ElButton>
  </section>
  <section class="panel">
    <div
      v-for="(step, i) in view.steps"
      :key="i"
      class="step"
      :aria-current="view.index === i ? 'step' : undefined"
    >
      <b>第 {{ i + 1 }} 步 · {{ step.executor?.title ?? "人工确认" }}</b> {{ step.action }}
      <p v-if="step.executor?.type === 'agent'">
        声明权限 {{ permissions(step) || "无" }}
      </p>
      <p v-if="step.input !== undefined">
        本步输入 {{ step.input }}
      </p>
      <p v-if="step.output !== undefined">
        本步产出 {{ step.output }}
      </p>
      <p v-else-if="step.expected">
        预期输出 {{ step.expected }}
      </p>
    </div>
  </section>
  <section v-if="view.effects.length">
    <b>目标与外部影响</b>
    <p
      v-for="effect in view.effects"
      :key="effect"
    >
      {{ effect }}
    </p>
  </section>
  <p
    v-for="block in view.blocked"
    :key="block"
    role="alert"
  >
    {{ block }}
  </p>
  <p
    v-if="view.error"
    role="alert"
  >
    {{ view.state === 'failed' ? '第 ' + (view.index + 1) + ' 步失败，后续步骤已暂停。' : '' }}{{ view.error }}
  </p>
  <section v-if="view.state === 'unknown'">
    <p role="alert">
      {{ view.unknown === "save" ? "存入收集箱" : view.unknown === "append" ? "追加到文章" : "第 " + (view.index + 1) + " 步" }}
      结果未知。请先核实实际状态，无法确定时关闭窗口，稍后再核对。
    </p>
    <p v-if="view.unknownTarget">
      《{{ view.unknownTarget.title }}》 · {{ library.lookup(view.unknownTarget)?.path }} · 版本 {{ view.unknownTarget.version }}
    </p>
    <p v-if="view.result">
      {{ view.result }}
    </p>
    <ElInput
      v-if="view.unknown === 'step'"
      v-model="text"
      aria-label="核实后的实际产出"
      placeholder="已生效时填写实际产出"
      type="textarea"
      :rows="3"
      :disabled="busy"
    />
  </section>
  <section v-else-if="view.source.type === 'workflow' && !view.blocked.length && view.state !== 'done'">
    <p v-if="view.index > 0">
      上一步传入 {{ view.steps[view.index - 1]?.output }}
    </p>
    <label v-if="!view.steps[view.index]?.executor || (view.index > 0 && !view.steps[view.index]?.url)">
      {{ view.steps[view.index]?.executor ? "本步输入，可修订后传入" : "等待人工确认，可修订本步产出" }}
      <ElInput
        v-model="text"
        :aria-label="view.steps[view.index]?.executor ? '本步输入' : '本步产出'"
        type="textarea"
        :rows="3"
        :disabled="busy"
      />
    </label>
    <p>下一步 {{ view.steps[view.index + 1]?.action || "汇总结果" }}</p>
  </section>
</template>

<style scoped>
.step + .step { border-top:1px solid var(--separator); margin-top:8px; padding-top:8px; }
.step[aria-current] b { color:var(--accent-text); }
</style>
