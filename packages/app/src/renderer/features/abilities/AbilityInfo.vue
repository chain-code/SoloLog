<script setup lang="ts">
import { ABILITY_TYPES, type ResourceSummary } from "@sololog/core/contract";
import { ElButton, ElDialog, ElInput, ElOption, ElSelect } from "element-plus";
import { Sparkles } from "lucide-vue-next";
import { ref, shallowRef, watch } from "vue";
import { api, messageOf } from "../../api/index.ts";
import { displayName, purpose, useAbilityStore, type Kind } from "../../stores/ability.ts";
import { resourceLabels } from "../../stores/resourceUtils.ts";
import { useResourcesStore } from "../../stores/resources.ts";
import { useWorkspaceStore } from "../../stores/workspace.ts";

const props=defineProps<{item?:ResourceSummary;initialKind:Kind}>();
const emit=defineEmits<{close:[]}>();
const library=useResourcesStore();
const ability=useAbilityStore();
const workspace=useWorkspaceStore();
const item=props.item;
const binding=library.binding;
const kind=ref<Kind>(item?.type as Kind??props.initialKind);
const title=ref(item?displayName(item):"");
const description=ref(item?purpose(item):"");
const previous=shallowRef<{title:string;description:string}>();
const generating=ref(false);
const saving=ref(false);
const error=ref("");
const open=ref(true);
watch(()=>library.binding,()=>{open.value=false;});

function restore(){
  if(!previous.value)return;
  title.value=previous.value.title;
  description.value=previous.value.description;
  previous.value=undefined;
}

async function generate(){
  if(!item || generating.value || saving.value)return;
  const before={title:title.value,description:description.value};
  generating.value=true;
  error.value="";
  try{
    const result=await api.library.summarizeAbility.mutate({binding,ref:{type:kind.value,id:item.id},version:item.version});
    if(!open.value || library.binding!==binding || before.title!==title.value || before.description!==description.value)return;
    if(library.lookup(item)?.version!==item.version)throw new Error("原件已变化，请重新打开。");
    previous.value??=before;
    title.value=result.title;
    description.value=result.description;
  }catch(e){error.value=messageOf(e);}
  finally{generating.value=false;}
}

async function save(){
  const name=title.value.trim();
  if(!name || generating.value || saving.value)return;
  saving.value=true;
  error.value="";
  try{
    if(!item && !await workspace.enable())return error.value=workspace.list.problem??"";
    if(!open.value || binding!==library.binding)return;
    const info={title:name,description:description.value.trim()};
    const row=item
      ? await api.library.update.mutate({...library.current(item),abilityInfo:info})
      : await api.library.createAbility.mutate({binding,type:kind.value,folder:kind.value===ability.kind?ability.folder:"",...info});
    if(binding!==library.binding)return;
    if(item)ability.advance(item,row);
    await library.refresh();
    if(binding!==library.binding)return;
    if(!item)await ability.files(row.id);
    open.value=false;
  }catch(e){error.value=messageOf(e);}
  finally{saving.value=false;}
}
</script>

<template>
  <ElDialog
    v-model="open"
    append-to-body
    :title="item?'修改中文名和用途':'新建 '+resourceLabels[kind]"
    width="min(480px,94vw)"
    :close-on-click-modal="!saving"
    :close-on-press-escape="!saving"
    :show-close="!saving"
    @closed="emit('close')"
  >
    <form
      @submit.prevent="save"
      @keydown.stop
    >
      <div
        v-if="item"
        class="intro"
      >
        <span>{{ resourceLabels[kind] }} · {{ item.title }}</span>
        <ElButton
          :icon="Sparkles"
          text
          :loading="generating"
          :disabled="saving"
          @click="generate"
        >
          {{ generating ? "正在生成…" : "AI 生成中文名和用途" }}
        </ElButton>
      </div>
      <template v-else>
        <label>类型</label>
        <ElSelect
          v-model="kind"
          aria-label="类型"
          :disabled="saving"
        >
          <ElOption
            v-for="type in ABILITY_TYPES"
            :key="type"
            :value="type"
            :label="resourceLabels[type]"
          />
        </ElSelect>
      </template>
      <div
        v-if="previous"
        class="generated"
      >
        已生成，可继续修改。
        <ElButton
          text
          type="primary"
          :disabled="generating || saving"
          @click="restore"
        >
          还原
        </ElButton>
      </div>
      <label>{{ item?'中文名':'名称' }}</label>
      <ElInput
        v-model="title"
        :aria-label="item?'中文名':'名称'"
        placeholder="例如，发布前检查"
        :maxlength="200"
        :disabled="saving || generating"
        autofocus
      />
      <label>用途<small v-if="!item"> 选填</small></label>
      <ElInput
        v-model="description"
        type="textarea"
        aria-label="用途"
        :rows="3"
        placeholder="用一句话说明什么时候用它、能得到什么结果。"
        :disabled="saving || generating"
        @keydown.ctrl.enter.prevent="save"
        @keydown.meta.enter.prevent="save"
      />
      <small>{{ item?'只更新能力库里的显示信息，保留原始标识和文件内容。':'创建后会打开入口文件，可以直接编辑。' }}</small>
      <p
        v-if="error"
        role="alert"
      >
        {{ error }}
      </p>
      <footer>
        <ElButton
          :disabled="saving"
          @click="open=false"
        >
          取消
        </ElButton>
        <ElButton
          native-type="submit"
          type="primary"
          :loading="saving"
          :disabled="!title.trim()||generating"
        >
          {{ item?'保存':'创建' }}
        </ElButton>
      </footer>
    </form>
  </ElDialog>
</template>

<style scoped>
.intro,.generated,footer { display:flex; align-items:center; justify-content:space-between; gap:8px; }
.intro span { overflow:hidden; white-space:nowrap; text-overflow:ellipsis; color:var(--text-secondary); }
.intro .el-button { min-width:148px; color:var(--tile-purple); font-size:var(--font-size-small); padding-right:2px; }
.intro .el-button.is-loading {
  color:color-mix(in srgb, var(--tile-purple) 80%, var(--text));
  background:color-mix(in srgb, var(--tile-purple) 10%, transparent);
}
.intro .el-button.is-loading::before { display:none; }
.generated { background:var(--accent-soft); padding:3px 10px; border-radius:var(--radius); }
label { display:block; margin:14px 0 8px; font-weight:550; }
small { font-size:var(--font-size-small); color:var(--text-secondary); font-weight:400; }
form > small { display:block; margin-top:6px; }
footer { justify-content:flex-end; margin-top:23px; }
footer .el-button { margin:0; }
[role=alert] { color:var(--danger-text); overflow-wrap:anywhere; }
</style>
