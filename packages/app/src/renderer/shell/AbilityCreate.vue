<script setup lang="ts">
import { ElButton, ElInput, ElPopover, type InputInstance } from "element-plus";
import { onClickOutside, useEventListener } from "@vueuse/core";
import { ChevronLeft, FilePlus2, FolderPlus } from "lucide-vue-next";
import { nextTick, ref, shallowRef, watch } from "vue";
import { api, messageOf } from "../api/index.ts";
import { fileKey, join, newLabel, useAbilityStore, type AbilityNode } from "../stores/ability.ts";
import { useWorkspaceStore } from "../stores/workspace.ts";
import { useResourcesStore } from "../stores/resources.ts";
import { createResourceFolder } from "./folderActions.ts";

const props=defineProps<{anchor:HTMLElement; target:true|AbilityNode; directory:boolean}>();
const emit=defineEmits<{close:[]}>();
const ability=useAbilityStore();
const catalog=useResourcesStore();
const workspace=useWorkspaceStore();
const panel=ref<HTMLElement>();
const input=ref<InputInstance>();
const node=shallowRef(props.target===true?undefined:props.target);
const folder=ref(props.directory);
const name=ref("");
const description=ref("");
const error=ref("");
const busy=ref(false);
const binding=catalog.binding;

function close(){
  if(!busy.value)emit("close");
}
onClickOutside(panel,close,{ignore:[props.anchor]});
useEventListener("keydown",event=>{if(event.key==="Escape")close();});
watch([node,folder],async()=>{error.value="";await nextTick();input.value?.focus();},{immediate:true});

async function create(target:AbilityNode,title:string){
  const {kind,item}=target;
  const parent=target.path??"";
  if(item){
    const file=!folder.value&&!title.includes(".")?title+".md":title;
    await ability.change(item,{action:folder.value?"mkdir":"create",path:join(parent,file)});
  }else if(folder.value){
    await createResourceFolder(kind,parent,title);
  }else{
    const row=await api.library.createAbility.mutate({binding,type:kind,title,folder:parent,description:description.value.trim()});
    if(binding!==catalog.binding)return;
    await catalog.refresh();
    const first=ability.rows.find(entry=>entry.item.id===row.id);
    if(first)await ability.open(fileKey(row.id,first.path));
  }
  ability.opened.add(target.key);
}
async function submit(){
  const title=name.value.trim();
  if(!node.value||busy.value)return;
  if(!title)return error.value="请填写名称";
  if(/[\\/:*?"<>|]/.test(title)||/^\.{1,2}$/.test(title))return error.value="名称不能包含路径符号";
  busy.value=true;
  try{
    if(!await ability.flush())return error.value=ability.issue;
    if(!await workspace.enable())return error.value=workspace.list.problem??"";
    if(binding!==catalog.binding)return;
    await create(node.value,title);
    emit("close");
  }catch(e){error.value=messageOf(e);}
  finally{busy.value=false;}
}
</script>

<template>
  <ElPopover
    :visible="true"
    :virtual-ref="anchor"
    virtual-triggering
    placement="bottom-end"
    :offset="6"
    :show-arrow="false"
    :width="node?270:174"
    @after-enter="input?.focus()"
  >
    <div
      ref="panel"
      class="folder-menu"
      @keydown.stop
    >
      <form
        v-if="node"
        @submit.prevent="submit"
        @keydown.esc="close"
      >
        <b>{{ folder ? '新建子目录' : newLabel(node) }}</b>
        <ElInput
          ref="input"
          v-model="name"
          aria-label="名称"
          placeholder="输入名称"
          :disabled="busy"
          :maxlength="200"
          @input="error=''"
        />
        <ElInput
          v-if="!node.item && !folder"
          v-model="description"
          aria-label="用途"
          placeholder="用途（选填）"
          :disabled="busy"
        />
        <span
          v-if="error"
          role="alert"
        >{{ error }}</span>
        <div class="actions">
          <ElButton
            text
            :disabled="busy"
            :icon="folder || target===true ? ChevronLeft : FolderPlus"
            @click="target===true ? node=undefined : folder=!folder"
          >
            {{ folder || target===true ? '返回' : '新建子目录' }}
          </ElButton>
          <ElButton
            type="primary"
            native-type="submit"
            :loading="busy"
          >
            创建
          </ElButton>
        </div>
      </form>
      <template v-else>
        <ElButton
          v-for="root in ability.roots"
          :key="root.key"
          text
          :icon="FilePlus2"
          @click="node=root"
        >
          {{ newLabel(root) }}
        </ElButton>
      </template>
    </div>
  </ElPopover>
</template>

<style scoped>
.folder-menu, form { display:grid; gap:8px; grid-template-columns:minmax(0,1fr); }
.folder-menu > .el-button { margin:0; justify-content:flex-start; }
.actions { display:flex; justify-content:space-between; }
[role=alert] { color:var(--el-color-danger); overflow-wrap:anywhere; }
</style>
