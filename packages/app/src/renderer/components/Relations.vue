<script setup lang="ts">
import type { Relation, ResourceRef, ResourceSummary } from "@sololog/core/contract";
import { useElementVisibility } from "@vueuse/core";
import { ElButton, ElInput } from "element-plus";
import { ref, watch } from "vue";
import { api, messageOf } from "../api/index.ts";
import { useNavigation } from "../shell/navigation.ts";
import { useResourcesStore } from "../stores/resources.ts";
import { resourceKey, resourceRef } from "../stores/resourceUtils.ts";
import { useUiStore } from "../stores/ui.ts";
import { useWorkspaceStore } from "../stores/workspace.ts";
import ResourcePicker from "./ResourcePicker.vue";
import { confirmDanger } from "./confirm.ts";

const props = defineProps<{ item: ResourceSummary }>();
const library = useResourcesStore();
const workspace = useWorkspaceStore();
const ui = useUiStore();
const nav = useNavigation();
const edges = ref<Relation[]>([]);
const error = ref("");
const adding = ref(false);
const busy = ref(false);
const target = ref<ResourceRef | null>(null);
const reason = ref("");
const labels = {
  source: ["提炼自", "提炼为"], body: ["正文引用", "被正文引用"],
  dependency: ["使用", "被使用"], manual: ["手动关联", "手动关联"],
};
const section = ref<HTMLElement>();
const visible = useElementVisibility(section);
const loading = ref(false);
let serial = 0;

function subject() {
  return { binding: library.binding, ref: resourceRef(props.item) };
}

async function load(key: number): Promise<void> {
  try {
    const result = await api.library.links.query(subject());
    if (key === serial) edges.value = result;
  } catch (failure) {
    if (key === serial) error.value = messageOf(failure);
  } finally {
    if (key === serial) loading.value = false;
  }
}

// 卡片直接进入编辑，不让路过的页面把全库关联查询排到下一次点击前面。
watch([
  () => resourceKey(props.item),
  () => props.item.title,
  () => props.item.folder,
  () => props.item.type === "tool" || props.item.type === "bookmark" ? props.item.path : props.item.version,
  () => library.items,
], (_, _old, cleanup) => {
  const key = ++serial;
  edges.value = [];
  error.value = "";
  loading.value = true;
  if (props.item.type !== "tool" && props.item.type !== "bookmark") {
    void load(key);
    return;
  }
  let timer: ReturnType<typeof setTimeout>;
  const stop = watch(visible, shown => {
    clearTimeout(timer);
    if (shown) timer = setTimeout(() => {
      stop();
      void load(key);
    }, 180);
  }, { immediate: true });
  cleanup(() => {
    stop();
    clearTimeout(timer);
  });
}, { immediate: true });

async function update(id?: string): Promise<void> {
  if (busy.value) return;
  busy.value = true;
  try {
    if (id) {
      if (!await confirmDanger("仅解除这条手动关联，正文链接和依赖不变。", "解除关联", "确认解除")) return;
      await api.library.unlink.mutate({ ...subject(), id });
    } else {
      if (!target.value || !reason.value.trim()) return;
      if (!await workspace.enable()) {
        if (workspace.list.problem) ui.error(workspace.list.problem);
        return;
      }
      await api.library.link.mutate({ ...subject(), target: resourceRef(target.value), reason: reason.value.trim() });
    }
    adding.value = false;
    target.value = null;
    reason.value = "";
    await library.refresh();
  } catch (failure) {
    ui.error(messageOf(failure));
  } finally {
    busy.value = false;
  }
}
function go(edge: Relation): void {
  const row = library.lookup(edge.target);
  if (row) void nav.openResource(row);
  else ui.error("关联目标已失效，请重新定位");
}
</script>

<template>
  <section
    ref="section"
    class="relations"
  >
    <div
      v-for="edge in edges"
      :key="edge.id || edge.kind + edge.incoming + resourceKey(edge.target)"
      class="edge"
    >
      <small>{{ labels[edge.kind][edge.incoming ? 1 : 0] }}</small>
      <ElButton
        link
        type="primary"
        :disabled="edge.missing"
        :title="edge.path"
        @click="go(edge)"
      >
        {{ edge.title || resourceKey(edge.target) }}{{ edge.missing ? "（已失效）" : "" }}
      </ElButton>
      <p v-if="edge.reason">
        {{ edge.reason }}
      </p>
      <ElButton
        v-if="edge.kind === 'manual' && edge.id"
        link
        :disabled="busy"
        @click="update(edge.id)"
      >
        解除关联
      </ElButton>
    </div>
    <p
      v-if="!edges.length"
      class="sb-empty-message"
    >
      {{ loading ? "正在读取关联…" : error || "暂无关联资源" }}
    </p>
    <div
      v-if="adding"
      class="add"
    >
      <ResourcePicker
        v-model="target"
        label="关联目标"
        :exclude="item"
      />
      <ElInput
        v-model="reason"
        aria-label="关联原因"
        placeholder="关联原因，仅自己可见"
        type="textarea"
      />
      <div>
        <ElButton
          text
          @click="adding = false"
        >
          取消
        </ElButton>
        <ElButton
          type="primary"
          :loading="busy"
          :disabled="!target || !reason.trim()"
          @click="update()"
        >
          保存关联
        </ElButton>
      </div>
    </div>
    <ElButton
      v-else
      link
      type="primary"
      @click="adding = true"
    >
      添加关联
    </ElButton>
  </section>
</template>

<style scoped>
.relations { overflow-wrap: anywhere; font-size:var(--font-size-ui); }
.edge { padding-block: 12px; border-bottom:1px solid var(--separator); }
small { color:var(--text-secondary); margin-right: 8px; }
.edge .el-button { white-space:normal; text-align:left; }
.add { display:grid; gap:10px; }
</style>
