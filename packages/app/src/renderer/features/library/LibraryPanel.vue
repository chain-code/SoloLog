<script setup lang="ts">
import { ElAlert, ElInput } from "element-plus";
import { Search } from "lucide-vue-next";
import { computed, ref } from "vue";
import { libraryNodes } from "../../stores/treeUtils.ts";
import { useVaultStore } from "../../stores/vault.ts";
import ContentTree from "./ContentTree.vue";
import FolderRemoval from "../../components/FolderRemoval.vue";
import MoveDialog from "../../components/MoveDialog.vue";
import SectionPropsDialog from "./SectionPropsDialog.vue";
import { useLibraryActions } from "../../shell/useLibraryActions.ts";

/**
 * 左边栏的「文库」（L-1、L-4、R-10）：按标题过滤的输入框，下面是目录树。
 * 结构操作随时可用（L-7～L-12，通用规则 10）；空白处的右键菜单里有「新建目录」。
 */
defineProps<{ activePath: string }>();
const emit = defineEmits<{ open: [path: string] }>();

const vault = useVaultStore();
const nodes = computed(() => libraryNodes(vault.tree));
const keyword = ref("");

const removal = ref<InstanceType<typeof FolderRemoval> | null>(null);
const move = ref<InstanceType<typeof MoveDialog> | null>(null);
const sectionProps = ref<InstanceType<typeof SectionPropsDialog> | null>(null);
const actions = useLibraryActions({ move, sectionProps, removal });

function onBlankContextMenu(event: MouseEvent): void {
  if ((event.target as Element | null)?.closest(".el-tree-node")) {
    return;
  }
  event.preventDefault();
  void actions.contextMenu(null);
}
</script>

<template>
  <nav
    class="library"
    aria-label="文库"
  >
    <div class="library-search">
      <ElInput
        v-model="keyword"
        class="search-field"
        placeholder="按标题过滤"
        aria-label="按标题过滤"
        :prefix-icon="Search"
        clearable
      />
    </div>
    <div
      class="library-tree"
      @contextmenu="onBlankContextMenu"
    >
      <ElAlert
        v-if="vault.treeError"
        type="error"
        :title="vault.treeError"
        :closable="false"
        show-icon
      />
      <ContentTree
        v-else
        :nodes="nodes"
        :active-path="activePath"
        :open-keys="vault.openKeys"
        :keyword="keyword"
        @expand="vault.expand([$event])"
        @collapse="vault.collapse($event)"
        @select="emit('open', $event)"
        @trash="actions.trashDoc"
        @menu="actions.contextMenu"
        @drop="actions.moveDoc"
        @drop-cancelled="vault.loadTree(true)"
      />
    </div>
    <FolderRemoval
      ref="removal"
      docs
    />
    <MoveDialog ref="move" />
    <SectionPropsDialog ref="sectionProps" />
  </nav>
</template>

<style scoped>
.library {
  display: flex;
  flex-direction: column;
}

.library-search {
  flex: none;
  padding: 0 12px 8px;
}

.library-tree {
  flex: 1;
  min-height: 0;
  overflow-y: auto;
  padding: 0 5px 14px 10px;
}
</style>
