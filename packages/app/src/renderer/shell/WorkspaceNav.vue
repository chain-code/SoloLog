<script setup lang="ts">
import { isAbilityLibrary, LIBRARIES, type LibraryKey } from "@sololog/core/contract";
import { onClickOutside, onKeyStroke } from "@vueuse/core";
import { ElButton, ElPopover, ElTooltip } from "element-plus";
import { Blocks, Brain, Cable, ChevronDown, ChevronRight, Ellipsis, FolderGit2, FolderMinus, Folders, House, Inbox, Info, PanelLeft, Plus, Settings2 } from "lucide-vue-next";
import { useAbilityStore } from "../stores/ability.ts";
import { computed, ref, shallowRef } from "vue";
import ProjectDialog from "../features/projects/ProjectDialog.vue";
import { useProjectsStore } from "../stores/projects.ts";
import { useUiStore } from "../stores/ui.ts";
import { useWorkspaceStore } from "../stores/workspace.ts";
import { keysOf, runCommand } from "./commands.ts";
import { LIBRARY_ICONS, useNavigation } from "./navigation.ts";
import ToolbarButton from "./ToolbarButton.vue";

const { library, inMemory, inAbilities, openPage, inInbox, inAbout, inProjects, projectId, openProject } = useNavigation();
const ability=useAbilityStore();
const projects = useProjectsStore();
const projectsOpen = ref(true);
const menu = shallowRef<{id:string;anchor:HTMLElement}>();
const panel = ref<HTMLElement>();
onClickOutside(panel,()=>{menu.value=undefined;});
onKeyStroke("Escape",()=>{menu.value=undefined;});

function projectMenu(event:MouseEvent,id:string) {
  if (event.currentTarget instanceof HTMLElement) {
    menu.value = menu.value?.id===id ? undefined : {id,anchor:event.currentTarget};
  }
}
const projectDialog = ref<InstanceType<typeof ProjectDialog>>();
const workspace = useWorkspaceStore();
const ui = useUiStore();
const pending = computed(()=>workspace.list.drafts.length);
const libraries = LIBRARIES.filter(row=>!isAbilityLibrary(row.key));

function go(key: LibraryKey | "memory" | "abilities" | "home" | "inbox" | "about"): void {
  ui.closeOverlay();
  if (key !== library.value?.key && !(key === "inbox" && inInbox.value)) {
    if(key==="abilities")void ability.browse();
    else void openPage(key);
  }
}
</script>

<template>
  <nav
    class="sb-nav chrome"
    aria-label="主导航"
  >
    <div class="nav-top drag-region">
      <ToolbarButton
        command="view.navigation"
        :icon="PanelLeft"
        label="显示 / 隐藏主导航"
      />
    </div>
    <div class="sb-brand drag-region">
      <img
        src="/logo.png"
        alt=""
      >
      SoloBase
    </div>
    <div class="sb-links">
      <ElButton
        class="sb-link"
        text
        :aria-current="library || inMemory || inAbilities || inInbox || inProjects || inAbout ? undefined : 'page'"
        @click="go('home')"
      >
        <House />首页
      </ElButton>
      <ElTooltip
        content="查看待办，完成后归档到对应资源库"
        :trigger="['hover','focus']"
      >
        <ElButton
          class="sb-link"
          text
          aria-label="收集箱"
          :aria-current="inInbox ? 'page' : undefined"
          @click="go('inbox')"
        >
          <Inbox />收集箱
          <small v-if="pending">{{ pending }}</small>
        </ElButton>
      </ElTooltip>
      <ElButton
        class="sb-link"
        text
        :aria-current="inMemory ? 'page' : undefined"
        @click="go('memory')"
      >
        <Brain />个人记忆
      </ElButton>
      <div class="sb-label">
        资源库
      </div>
      <ElTooltip
        v-for="item in libraries"
        :key="item.key"
        :content="`${item.kind}。 ${item.description}`"
        :trigger="['hover', 'focus']"
        :show-after="400"
        placement="right"
      >
        <ElButton
          class="sb-link"
          text
          :data-library="item.key"
          :aria-current="library?.key === item.key ? 'page' : undefined"
          @click="go(item.key)"
        >
          <component :is="LIBRARY_ICONS[item.icon]" />{{ item.title }}
        </ElButton>
      </ElTooltip>
      <ElButton
        class="sb-link"
        text
        :aria-current="inAbilities || isAbilityLibrary(library?.key) ? 'page' : undefined"
        @click="go('abilities')"
      >
        <Blocks />能力库
      </ElButton>
      <div class="projects-heading">
        <ElButton
          class="sb-link"
          text
          :aria-expanded="projectsOpen"
          @click="projectsOpen = !projectsOpen"
        >
          <Folders />本机项目
          <component
            :is="projectsOpen ? ChevronDown : ChevronRight"
            class="disclosure"
          />
        </ElButton>
        <ElTooltip content="接入本机项目，可提炼资料或安装能力，项目代码只读">
          <ElButton
            text
            class="project-add"
            aria-label="接入本机项目"
            @click="projectsOpen = true; projectDialog?.show()"
          >
            <Plus :size="16" />
          </ElButton>
        </ElTooltip>
      </div>
      <div
        v-show="projectsOpen"
        class="project-tree"
      >
        <div
          v-for="project in projects.items"
          :key="project.id"
          class="project-row"
          @contextmenu.prevent="projectMenu($event,project.id)"
        >
          <ElButton
            class="sb-link"
            text
            :title="project.name"
            :aria-current="inProjects && projectId === project.id ? 'page' : undefined"
            @click="ui.closeOverlay(); openProject(project.id)"
          >
            <FolderGit2 /><span class="project-name">{{ project.name }}</span>
          </ElButton>
          <ElButton
            class="project-more"
            text
            :aria-label="project.name+' 的更多操作'"
            :aria-expanded="menu?.id===project.id"
            @click.stop="projectMenu($event,project.id)"
          >
            <Ellipsis :size="16" />
          </ElButton>
        </div>
        <ElPopover
          v-if="menu"
          :key="menu.id"
          :visible="true"
          :virtual-ref="menu.anchor"
          virtual-triggering
          placement="bottom-end"
          :offset="4"
          :show-arrow="false"
          :width="154"
          :popper-style="{padding:'4px'}"
        >
          <div ref="panel">
            <ElButton
              text
              type="danger"
              class="remove-project"
              :icon="FolderMinus"
              @click="projects.removeId=menu.id; menu=undefined"
            >
              移除项目
            </ElButton>
          </div>
        </ElPopover>
      </div>
      <ProjectDialog ref="projectDialog" />
    </div>
    <div class="nav-bottom">
      <ElButton
        class="sb-link"
        text
        :aria-current="inAbout ? 'page' : undefined"
        @click="go('about')"
      >
        <Info />关于本站
      </ElButton>
      <ElButton
        class="sb-link"
        text
        @click="runCommand('app.mcp')"
      >
        <Cable />MCP 服务
      </ElButton>
      <ElTooltip
        :content="`设置（${keysOf('app.settings')}）`"
        :show-after="400"
      >
        <ElButton
          class="sb-link"
          text
          @click="runCommand('app.settings')"
        >
          <Settings2 />设置
        </ElButton>
      </ElTooltip>
    </div>
  </nav>
</template>

<style scoped>
.nav-top {
  display: flex;
  flex: none;
  height: var(--toolbar-height);
  align-items: center;
  justify-content: flex-end;
}

.projects-heading {
  display: flex;
  align-items: center;
  margin-top: 12px;
  padding-top: 10px;
  border-top: 1px solid var(--separator);
}

.projects-heading .sb-link {
  flex: 1;
  min-width: 0;
}

.sb-nav .sb-link .disclosure {
  width: 13px;
  margin-left: -6px;
}

.projects-heading .project-add {
  width: 28px;
  height: 28px;
  margin: 0 4px 3px 0;
  padding: 0;
}

.project-tree {
  margin-left: 20px;
  border-left: 1px solid var(--separator);
  padding-left: 4px;
}

.project-row { position: relative; }
.project-row .project-more {
  position: absolute;
  top: 4px;
  right: 4px;
  height: 24px;
  width: 26px;
  padding: 0;
  color: var(--icon);
  opacity: 0;
}
.project-row:is(:hover,:focus-within) .project-more,
.project-more[aria-expanded="true"],
.project-row [aria-current] + .project-more { opacity: 1; }
.project-row [aria-current] + .project-more { color: var(--accent-text); }
.remove-project { width: 100%; justify-content: flex-start; }
.project-tree .sb-link {
  padding-right: 32px;
  gap: 9px;
  height: 32px;
  font-size: var(--font-size-ui);
}

.project-tree .sb-link svg {
  width: 16px;
  height: 16px;
}

.project-name {
  overflow: hidden;
  text-overflow: ellipsis;
}
</style>
