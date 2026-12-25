<script setup lang="ts">
import { validWebAddress } from "@sololog/core/contract";
import { useDebounceFn } from "@vueuse/core";
import { ElButton, ElInput } from "element-plus";
import { Check, Sparkles } from "lucide-vue-next";
import { computed, onBeforeUnmount, ref, watch } from "vue";
import { api, messageOf } from "../api/index.ts";
import { useResourcesStore } from "../stores/resources.ts";
import { confirmDanger } from "./confirm.ts";

const props = defineProps<{ type:"tool"|"bookmark"; url?:string; fileName?:string; platform?:string; duplicate?:boolean }>();
const title = defineModel<string>("title",{required:true});
const description = defineModel<string>({required:true});
const busy = defineModel<boolean>("busy",{default:false});
const catalog = useResourcesStore();
const problem = ref("");
const generated = ref("");
const named = ref("");
const isTool = computed(() => props.type === "tool");
const label = computed(() => isTool.value ? "用途" : "中文简介");
const source = computed(() => props.fileName || props.url?.trim() || "");
const valid = computed(() => !props.duplicate && (!!props.fileName || validWebAddress(source.value)));
let generation = 0;

function clear() {
  generation++;
  pending.cancel();
  busy.value = false;
}

async function generate(manual: boolean) {
  if (!valid.value || busy.value || generated.value) return;
  pending.cancel();
  const key = ++generation;
  const previous = description.value;
  const original = title.value;
  if (previous && (!manual || !await confirmDanger("用 AI 生成的文字替换当前" + label.value + "？", "保留手写内容", "确认替换"))) return;
  if (key !== generation) return;
  busy.value = true;
  problem.value = "";
  try {
    const result = await api.library.summarize.mutate({
      binding:catalog.binding, type:props.type, title:original || undefined,
      url:props.url?.trim() || undefined, fileName:props.fileName, platform:props.platform,
    });
    if (key !== generation || description.value !== previous) return;
    if (!title.value) title.value = named.value = result.title;
    description.value = generated.value = result.description;
  } catch (error) {
    if (key === generation) problem.value = messageOf(error) + "。可以重试或手动填写。";
  } finally {
    if (key === generation) busy.value = false;
  }
}

const pending = useDebounceFn(() => generate(false), 650);
watch(source, () => {
  clear();
  problem.value = "";
  if (description.value === generated.value) description.value = "";
  if (title.value === named.value) title.value = "";
  generated.value = named.value = "";
  if (valid.value && !description.value) void pending();
});
onBeforeUnmount(clear);
</script>

<template>
  <div class="summary-label">
    <span>{{ label }}</span>
    <ElButton
      text
      type="primary"
      :icon="generated ? Check : Sparkles"
      :loading="busy"
      :disabled="!valid || !!generated"
      @click="generate(true)"
    >
      {{ busy ? "正在生成…" : generated ? "AI 已生成" : isTool ? "AI 获取用途" : "AI 生成简介" }}
    </ElButton>
  </div>
  <ElInput
    v-model="description"
    :data-field="isTool ? 'purpose' : 'description'"
    :aria-label="label"
    type="textarea"
    :rows="3"
    placeholder="添加时由 AI 生成，可自行修改"
    @input="clear"
  />
  <p :class="{ error:problem }">
    {{ problem || (fileName || url === undefined ? "只参考名称、文件名和平台，不执行、不上传原件。" : "只在添加时总结公开页面，后续刷新保留你的文字。") }}
  </p>
</template>

<style scoped>
.summary-label { margin:10px 0 5px; display:flex; align-items:center; justify-content:space-between; }
.summary-label .el-button { padding:4px; height:26px; }
p { margin:6px 0; color:var(--text-secondary); font-size:var(--font-size-small); overflow-wrap:anywhere; }
.error { color:var(--warning-text); }
</style>
