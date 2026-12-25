<script setup lang="ts">
import { ElButton, ElDropdown, ElDropdownItem, ElDropdownMenu, ElInput } from "element-plus";
import { LIBRARIES, type DraftInput } from "@sololog/core/contract";
import { ListFilter, PanelLeft, Plus, Search, Trash2 } from "lucide-vue-next";
import { useInboxActions } from "./useInboxActions.ts";
import { computed, watch } from "vue";
import { runCommand } from "../../shell/commands.ts";
import { libraryKey, resourceLabels } from "../../stores/resourceUtils.ts";
import { LIBRARY_ICONS, useNavigation } from "../../shell/navigation.ts";
import ToolbarButton from "../../shell/ToolbarButton.vue";
import { useUiStore } from "../../stores/ui.ts";
import { dayGroup } from "../../stores/inboxList.ts";
import { draftLabel, draftOrigin, useWorkspaceStore } from "../../stores/workspace.ts";

const workspace = useWorkspaceStore();
const ui = useUiStore();
const nav = useNavigation();
const {discard}=useInboxActions();
const count=computed(()=>workspace.list.drafts.length);
function selected(id:string){
  return id===workspace.form?.id;
}
const actions = (["article", "skill", "tool", "agent", "workflow"] as const).map(type => ({
  type, command: type === "article" ? "inbox.article" : type + ".create",
  label: "新建" + (type === "skill" || type === "agent" ? " " : "") + resourceLabels[type],
  library: LIBRARIES.find(item => item.key === libraryKey(type))!,
}));
const groups = computed(() => {
  const now = new Date();
  const groups: Record<string, typeof workspace.filtered> = {};
  for (const item of workspace.filtered) (groups[dayGroup(item.updated, now)] ??= []).push(item);
  return Object.entries(groups);
});

function icon(type: DraftInput["type"]) {
  return LIBRARY_ICONS[actions.find(action => action.type === type)!.library.icon];
}
function time(updated: number, group: string) {
  const format: Intl.DateTimeFormatOptions = group === "更早" ? {month:"numeric", day:"numeric"} : {hour:"2-digit", minute:"2-digit", hour12:false};
  return new Date(updated).toLocaleString("zh-CN", format);
}
function select(id: string) {
  ui.closeOverlay();
  if (workspace.form?.id !== id) void nav.openDraft(id);
}
// 只响应主动筛选。自动暂存带来的重新排序不抢走编辑中的草稿。
watch([() => workspace.filter, () => workspace.query], () => {
  const items = workspace.filtered;
  const first=items[0];
  if(first && !items.some(item=>selected(item.id))) {
    void nav.openDraft(first.id);
  }
});
</script>

<template>
  <section class="inbox chrome">
    <header>
      <b>收集箱</b><small title="未完成">{{ count }}</small>
      <ElDropdown
        trigger="click"
        @command="runCommand"
      >
        <ElButton
          class="add"
          aria-label="新建待办"
          title="新建待办"
        >
          <Plus :size="16" />
        </ElButton>
        <template #dropdown>
          <ElDropdownMenu>
            <ElDropdownItem
              v-for="action in actions"
              :key="action.type"
              :command="action.command"
            >
              <ElButton
                text
                :icon="icon(action.type)"
                :title="action.library.kind"
              >
                {{ action.label }}
              </ElButton>
            </ElDropdownItem>
          </ElDropdownMenu>
        </template>
      </ElDropdown>
      <ToolbarButton
        command="view.sidebar"
        :icon="PanelLeft"
        label="显示 / 隐藏左边栏"
      />
    </header>
    <div
      v-if="count"
      class="search"
    >
      <ElInput
        v-model="workspace.query"
        size="default"
        :prefix-icon="Search"
        aria-label="搜索待办"
        placeholder="搜索待办"
        clearable
      />
      <ElDropdown
        trigger="click"
        @command="workspace.filter = $event"
      >
        <ElButton
          text
          :icon="ListFilter"
          aria-label="按类型筛选"
          :type="workspace.filter === 'all' ? 'default' : 'primary'"
        >
          {{ workspace.filter === "all" ? "" : resourceLabels[workspace.filter] }}
        </ElButton>
        <template #dropdown>
          <ElDropdownMenu>
            <ElDropdownItem command="all">
              全部待办 · {{ count }}
            </ElDropdownItem>
            <ElDropdownItem
              v-for="{type} in actions"
              :key="type"
              :command="type"
            >
              {{ resourceLabels[type] }} · {{ workspace.list.drafts.filter(item => item.type === type).length }}
            </ElDropdownItem>
          </ElDropdownMenu>
        </template>
      </ElDropdown>
    </div>
    <div class="list">
      <small v-if="workspace.list.problem">{{ workspace.list.problem }}</small>
      <div
        v-for="[group, items] in groups"
        :key="group"
      >
        <h3>{{ group }}</h3>
        <div
          v-for="item in items"
          :key="item.id"
          class="inbox-row"
        >
          <ElButton
            text
            class="entry"
            :aria-current="selected(item.id) ? 'page' : undefined"
            @click="select(item.id)"
          >
            <span
              class="badge"
              :class="item.type"
            ><component
              :is="icon(item.type)"
              :size="15"
            /></span>
            <b>{{ draftLabel(workspace.form?.id===item.id?workspace.form:item) }}</b>
            <time>{{ time(item.updated,group) }}</time>
            <small>{{ resourceLabels[item.type]+' · '+draftOrigin(item) }}</small>
          </ElButton>
          <ElButton
            text
            type="danger"
            class="trash"
            :icon="Trash2"
            :aria-label="'删除待办 '+draftLabel(item)"
            @click="discard(item.id)"
          />
        </div>
      </div>
      <p v-if="!count">
        点击上方「＋」新建待办
      </p>
      <p v-else-if="workspace.noMatches">
        没有匹配的待办
      </p>
    </div>
  </section>
</template>

<style scoped>
.inbox { height: 100%; display: flex; flex-direction: column; font-size: var(--font-size-ui); }
header, .search { display: flex; align-items: center; gap: 4px; padding: 0 10px 8px 14px; }
header { padding: 16px 14px; gap: 8px; }
.add { width: 27px; height: 27px; border-radius: var(--radius); color: var(--text-secondary); }
header small { margin-right: auto; }
.el-dropdown .el-button { padding: 6px; }
small, time, h3, p { font-size: var(--font-size-small); color: var(--text-secondary); }
.list { overflow-y: auto; padding: 0 8px 12px; }
h3, p { margin: 12px 8px 6px; font-weight: 500; }
.inbox-row { position:relative; }
.list .trash { position:absolute; bottom:3px; right:3px; padding:5px; height:24px; }
.list .entry { width: 100%; height: auto; margin: 0; padding: 13px 9px; border-radius: var(--radius-group); }
.list .el-button[aria-current] { background: var(--accent-soft); color: var(--accent-text); }
.list :deep(.entry > span) { width: 100%; display: grid; grid-template-columns: 28px minmax(0, 1fr) auto; gap: 7px 9px; text-align: left; }
.list b { overflow: hidden; text-overflow: ellipsis; font-weight: 550; }
.list small { grid-column: 2 / 4; padding-right:23px; overflow:hidden; text-overflow:ellipsis; }
.badge {
  display: grid;
  place-items: center;
  grid-row: span 2;
  align-self: start;
  width: 28px;
  height: 28px;
  border-radius: var(--radius);
  color: var(--accent);
  background: color-mix(in srgb, currentColor 8%, var(--window-bg));
}
.list .skill { color: var(--tile-purple); }
.list .tool { color: var(--tile-green); }
.list .agent { color: var(--tile-orange); }
</style>
