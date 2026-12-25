<script setup lang="ts">
import type { ResourceDetail } from "@sololog/core/contract";
import { ElButton } from "element-plus";
import { useInstallStore } from "../../stores/install.ts";
import { useProjectsStore } from "../../stores/projects.ts";
import { useResourcesStore } from "../../stores/resources.ts";
import { useVaultStore } from "../../stores/vault.ts";

const props = defineProps<{ detail:ResourceDetail }>();
const install = useInstallStore();
const projects = useProjectsStore();
const vault = useVaultStore();
const library = useResourcesStore();

function open() {
  const {type} = props.detail;
  if (type !== "skill" && type !== "agent" && type !== "workflow") return;
  const projectId = projects.items.length === 1 ? projects.items[0]!.id : "";
  void install.start({binding:library.binding,projectId,client:vault.view!.settings.ai.tool,item:{...props.detail,type}});
}
</script>

<template>
  <ElButton
    v-if="['skill','agent','workflow'].includes(detail.type)"
    text
    @click="open"
  >
    {{ detail.type === 'workflow' ? '在项目启用' : '安装到项目' }}
  </ElButton>
</template>
