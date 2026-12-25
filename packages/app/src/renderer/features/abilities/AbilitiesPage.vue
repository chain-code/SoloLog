<script setup lang="ts">
import { ElButton, ElDialog, ElInput, ElSkeleton } from "element-plus";
import { ArrowLeft, Braces, Ellipsis, FileText, PencilLine } from "lucide-vue-next";
import { MarkoMarkdownBody, type MarkoEditorHost } from "marko-editor";
import { computed, ref } from "vue";
import HistoryButton from "../../components/HistoryButton.vue";
import VisibilitySwitch from "../../components/VisibilitySwitch.vue";
import { useWorkspaceStore } from "../../stores/workspace.ts";
import { useUiStore } from "../../stores/ui.ts";
import { api, messageOf } from "../../api/index.ts";
import AbilityJson from "./AbilityJson.vue";
import { displayName, packageNode, purpose, useAbilityStore, type Kind } from "../../stores/ability.ts";
import { resourceLabels } from "../../stores/resourceUtils.ts";
import { projectKinds } from "../../stores/projects.ts";
import { LIBRARY_ICONS } from "../../shell/navigation.ts";
import AbilityCards from "./AbilityCards.vue";
import AbilityActions from "./AbilityActions.vue";
import { useResourcesStore } from "../../stores/resources.ts";

const ability=useAbilityStore();
const catalog=useResourcesStore();
const item=computed(()=>ability.selected?.item);
const workspace=useWorkspaceStore();
const ui=useUiStore();
const preview=ref(false);
const scope=computed(()=>item.value?.inherited?"上级目录为私有，无法公开":item.value?.private?"不参与站点发布":"允许在下次发布时展示");
async function visibility(value:boolean){
  const selected=item.value;
  const binding=catalog.binding;
  if(!selected || catalog.busy || !await ability.flush())return;
  if(binding!==catalog.binding || selected.id!==item.value?.id)return;
  const base=item.value;
  catalog.busy=true;
  try{
    const next=await api.library.visibility.mutate({...catalog.current(base),private:value});
    if(binding!==catalog.binding)return;
    ability.advance(base,next);
    await Promise.all([catalog.refresh(),workspace.refresh()]);
    if(value)ui.success("已设为私有，已上线的旧版需重新发布后撤下");
  }catch(e){ui.error(messageOf(e));}
  finally{catalog.busy=false;}
}
function manage(event:MouseEvent,action:"install"|"edit"|"menu",file=false){
  if(!item.value)return;
  const node=packageNode(item.value);
  void ability.actions.trigger({node:file?{...node,type:"article",key:ability.key,path:ability.key,title:ability.filename}:node,
    action,anchor:event.currentTarget as HTMLElement});
}
const settings={theme:"solo" as const,keyBindings:{toggleSourceMode:null,toggleFocusMode:null,toggleTypewriterMode:null}};
const host:Partial<MarkoEditorHost>={resolveUrl:()=>"",openLink:()=>{}};
const header=computed(()=>ability.text.match(/^\uFEFF?---[ \t]*\r?\n[\s\S]*?\r?\n---[ \t]*(?:\r?\n|$)(?:\r?\n)?/)?.[0]??"");
const body=computed({
  get:()=>ability.text.slice(header.value.length),
  set:(value:string)=>ability.edit(header.value+value),
});
const footer=computed(()=>{
  const row=ability.selected;
  if(!row)return "";
  if(row.item.type==="agent" && /\.toml$/i.test(row.path))return ".codex/agents/"+row.path;
  if(row.item.type==="agent" && row.path!=="instructions.md" && row.item.fileNames.includes(row.path.replace(/\.md$/,".toml")) && row.path.endsWith(".md"))return ".claude/agents/"+row.path;
  return row.item.title+"/"+row.path;
});
</script>

<template>
  <div class="ability-library">
    <AbilityActions />
    <p
      v-if="ability.issue || ability.bad || catalog.problem || catalog.damage"
      role="alert"
    >
      {{ ability.issue || ability.bad || catalog.problem || catalog.damage }}
    </p>
    <AbilityCards v-if="!item" />
    <article
      v-else
      :class="['ability-page',item.type]"
    >
      <div class="commands">
        <ElButton
          text
          :icon="ArrowLeft"
          @click="ability.back()"
        >
          返回能力库
        </ElButton>
        <ElButton
          :icon="PencilLine"
          @click="manage($event,'edit')"
        >
          修改中文名和用途
        </ElButton>
        <ElButton
          type="primary"
          @click="manage($event,'install')"
        >
          {{ item.type==='workflow'?'在项目启用':'安装到项目' }}
        </ElButton>
        <ElButton
          text
          :icon="Ellipsis"
          :aria-label="displayName(item)+'的操作'"
          @click="manage($event,'menu')"
        />
      </div>
      <header>
        <span class="ability-icon">
          <component
            :is="LIBRARY_ICONS[projectKinds[item.type as Kind].icon]"
            :size="24"
          />
        </span>
        <div>
          <h1>{{ displayName(item) }}</h1>
          <small>{{ resourceLabels[item.type] }}<template v-if="item.title!==displayName(item)"> · {{ item.title }}</template></small>
        </div>
        <HistoryButton />
      </header>
      <div class="access-line">
        <VisibilitySwitch
          :model-value="item.private"
          :inherited="item.inherited"
          :disabled="catalog.busy || !item.version"
          @change="visibility"
        />
        <small>{{ scope }}</small>
        <ElButton
          link
          type="primary"
          @click="preview=true"
        >
          查看公开范围
        </ElButton>
      </div>
      <ElDialog
        v-model="preview"
        title="公开范围"
        width="min(540px,92vw)"
        append-to-body
      >
        <h3>{{ item.title }}</h3>
        <p>{{ scope }}。修改私有设置不会立即改变线上页面。</p>
        <p v-if="item.type==='skill'">
          可展示原名、使用说明与获准的文件信息。脚本、原始包和项目路径不公开。
        </p>
        <p v-else-if="item.type==='agent'">
          可展示角色职责、示例和已公开的依赖名称。指令、权限与会话不公开。
        </p>
        <p v-else>
          可展示工作流目标和获准步骤。内部配置和运行记录不公开。
        </p>
        <small>桌面中文名、用途及本机记录仅自己可见。上级目录私有时整项不发布。</small>
        <template #footer>
          <ElButton
            type="primary"
            @click="preview=false"
          >
            知道了
          </ElButton>
        </template>
      </ElDialog>
      <div class="purpose">
        <small>用途</small>
        <span>{{ purpose(item)||'暂无用途说明' }}</span>
      </div>
      <div class="filebar">
        <FileText :size="16" />
        <b>{{ ability.selected?.path }}</b>
        <small v-if="!ability.binary">{{ ability.bad?'已保留草稿':ability.status||(ability.dirty?'编辑中':'可直接编辑') }}</small>
        <ElButton
          v-if="ability.json && ability.ready && !ability.binary"
          :icon="Braces"
          :disabled="!!ability.bad"
          @click="ability.format()"
        >
          格式化
        </ElButton>
        <ElButton
          text
          :icon="Ellipsis"
          aria-label="文件操作"
          @click="manage($event,'menu',true)"
        />
      </div>
      <ElSkeleton v-if="!ability.ready && !ability.issue" />
      <ElEmpty
        v-else-if="ability.binary"
        description="二进制文件不支持文本编辑"
      />
      <template v-else-if="ability.ready">
        <MarkoMarkdownBody
          v-if="ability.markdown"
          :key="ability.key"
          v-model="body"
          class="reader-body"
          :read-only="false"
          :settings="settings"
          :host="host"
          @save="ability.flush()"
        />
        <AbilityJson
          v-else-if="ability.json"
          :key="ability.key"
        />
        <ElInput
          v-else
          :key="ability.key"
          class="file-text"
          type="textarea"
          :autosize="{minRows:20}"
          aria-label="文件原文"
          :spellcheck="false"
          :model-value="ability.text"
          @update:model-value="ability.edit"
        />
        <footer>
          <span>{{ ability.filename }}</span>
          <span>{{ footer }}</span>
        </footer>
      </template>
    </article>
  </div>
</template>

<style scoped>
.ability-library { container-type:inline-size; }
.ability-library :deep(.skill) { --tone:var(--accent-text); }
.ability-library :deep(.agent) { --tone:var(--tile-purple); }
.ability-library :deep(.workflow) { --tone:var(--success-text); }
.ability-library :deep(.ability-card),.ability-page { --tint:color-mix(in srgb,var(--tone) 10%,var(--window-bg)); }
.ability-library :deep(.ability-icon) { flex:none; display:grid; place-items:center; width:42px; height:42px; border-radius:var(--radius-dialog); background:var(--tint); color:var(--tone); }
.ability-page { max-width:1030px; margin:auto; padding:20px clamp(18px,3.4cqw,46px); }
.commands,header,.filebar,.purpose { display:flex; align-items:center; gap:10px; }
.commands,.filebar { flex-wrap:wrap; gap:6px; }
.commands .el-button,.filebar .el-button { margin:0; }
.commands .el-button:first-child { margin-right:auto; padding-left:4px; color:var(--text-secondary); }
.commands .el-button:last-child,.filebar .el-button:last-child { padding:4px; }
.access-line { display:flex; gap:14px; align-items:center; flex-wrap:wrap; margin:0 0 16px; }
.access-line .el-button { margin-left:auto; }
header { margin:16px 0; gap:13px; overflow-wrap:anywhere; }
h1 { margin:0 0 3px; font-size:var(--resource-title-size); }
small { font-size:var(--font-size-small); color:var(--text-secondary); }
.purpose { padding:12px 15px; background:color-mix(in srgb,var(--accent) 4%,var(--window-bg)); border-radius:var(--radius-group); line-height:1.75; align-items:baseline; }
.purpose small { flex:none; }
.purpose span { white-space:pre-wrap; overflow-wrap:anywhere; }
.filebar { margin-top:20px; border-bottom:1px solid var(--separator); padding-bottom:10px; }
.filebar b { overflow-wrap:anywhere; }
.filebar small { margin-right:auto; }
.reader-body,.file-text { min-height:48vh; }
.reader-body { padding:0; }
.file-text { padding:22px 0; }
.file-text :deep(textarea) { font-family:var(--font-mono); font-size:var(--font-size-lead); line-height:1.75; box-shadow:none; resize:none; tab-size:2; }
footer { display:flex; justify-content:space-between; gap:20px; margin:16px 0 24px; padding-top:12px; border-top:1px solid var(--separator); font-size:var(--font-size-small); color:var(--text-secondary); overflow-wrap:anywhere; }
[role=alert] { position:sticky; top:0; z-index:1; margin:0; padding:8px 30px; background:var(--window-bg); color:var(--el-color-danger); }
</style>
