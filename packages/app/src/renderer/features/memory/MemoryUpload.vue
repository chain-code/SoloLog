<script setup lang="ts">
import { ElButton,ElDialog,ElInput } from "element-plus";
import { BookOpen,ChevronRight,Database } from "lucide-vue-next";
import { ref,shallowRef,watch } from "vue";
import { useLocalStorage } from "@vueuse/core";
import type { MemoryBackup } from "@sololog/core/contract";
import { api,messageOf } from "../../api/index.ts";
import { confirmDanger } from "../../components/confirm.ts";
import { useMemoryStore } from "../../stores/memory.ts";
import { useUiStore } from "../../stores/ui.ts";

defineEmits<{library:[]}>();
const memory=useMemoryStore();
const ui=useUiStore();
const repo=useLocalStorage("solobase.hindsight.privateRepo","");
const backup=shallowRef<MemoryBackup|null>();
const busy=ref(false);
const error=ref("");
const uploaded=ref(false);
watch(repo,()=>{uploaded.value=false;error.value="";});
async function execute(action:()=>Promise<void>){
  busy.value=true;
  error.value="";
  try {await action();}
  catch(e){error.value=messageOf(e);}
  finally {busy.value=false;}
}
function show(){
  memory.choosing=false;
  memory.uploading=true;
  void memory.refresh();
  if(!busy.value) void execute(async()=>{backup.value=await api.memory.backupInfo.query();});
}
async function generate(){
  if(!await memory.flush()) return;
  const instance=memory.instance;
  if(backup.value && !await confirmDanger("新包校验通过后将覆盖本机原有的 hindsight.zip。远端文件在确认上传后才会替换。","重新导出全部记忆？","覆盖本地包")) return;
  await execute(async()=>{
    backup.value=await api.memory.backup.mutate({instance,confirmed:true});
    uploaded.value=false;
  });
}
async function upload(){
  if(!backup.value) return;
  const target={repo:repo.value.trim(),digest:backup.value.digest};
  await execute(async()=>{
    const remote=await api.memory.preview.query(target);
    const path=target.repo+" · "+remote.branch+" / hindsight.zip";
    if(!await confirmDanger("私有仓库 "+path+"。仓库读者可读取全部记忆与历史版本。",remote.sha?"覆盖远端旧记忆包？":"上传完整记忆包？",remote.sha?"确认覆盖":"确认上传")) return;
    await api.memory.push.mutate({...target,confirmed:true,head:remote.head});
    uploaded.value=true;
    ui.success("远端 ZIP 已核验");
  });
}
</script>

<template>
  <ElDialog
    v-model="memory.choosing"
    width="min(450px,94vw)"
    title="选择上传内容"
    align-center
  >
    <ElButton
      class="choice"
      text
      aria-label="个人记忆"
      @click="show"
    >
      <Database /><span><b>个人记忆</b><small>导出完整 ZIP，替换私有 Git 仓库中的同名包</small></span><ChevronRight />
    </ElButton>
    <ElButton
      class="choice"
      text
      aria-label="资料库"
      @click="memory.choosing=false;$emit('library')"
    >
      <BookOpen /><span><b>资料库</b><small>上传资料仓库，不包含个人记忆</small></span><ChevronRight />
    </ElButton>
  </ElDialog>
  <ElDialog
    v-model="memory.uploading"
    width="min(510px,94vw)"
    title="上传个人记忆"
    align-center
  >
    <div class="backup">
      <b>全部记忆库 · hindsight.zip</b>
      <p>导出 public 架构下的文档、附件、配置和运行记录。新包覆盖同名旧包，Git 历史仍会保留。</p>
      <p v-if="memory.ready">
        {{ memory.status?.host?.name }} · {{ memory.status?.host?.volume }}
      </p>
      <ElButton
        v-if="memory.ready"
        :disabled="busy || memory.progress.busy"
        @click="generate"
      >
        {{ backup?'重新导出':'导出记忆包' }}
      </ElButton>
      <ElButton
        v-else
        link
        type="primary"
        @click="memory.uploading=false;ui.openSettings('memory')"
      >
        接入 Hindsight 后导出
      </ElButton>
      <div
        v-if="backup"
        class="receipt"
      >
        <b>{{ uploaded?'已上传并核验':'本地导出包' }} · {{ (backup.size/1024/1024).toFixed(2) }} MB</b>
        <small>{{ new Date(backup.at).toLocaleString() }} · {{ backup.version }}</small>
        <small>{{ backup.file }}</small>
        <small>SHA256 {{ backup.digest }}</small>
      </div>
      <label>独立的 GitHub 私有仓库</label>
      <ElInput
        v-model.trim="repo"
        :disabled="busy"
        aria-label="私有仓库"
        placeholder="所有者/仓库名"
      />
      <small>使用本机已登录的 GitHub CLI 核对私有性。失败时保留本地包，可以直接重试。</small>
      <div
        v-if="error"
        role="alert"
      >
        {{ error }}
      </div>
      <p v-if="memory.progress.busy">
        {{ memory.progress.stage }}…
      </p>
    </div>
    <template #footer>
      <ElButton @click="memory.uploading=false">
        关闭
      </ElButton>
      <ElButton
        type="primary"
        :loading="busy"
        :disabled="!repo || !backup || uploaded || memory.progress.busy"
        @click="upload"
      >
        核对并上传
      </ElButton>
    </template>
  </ElDialog>
</template>

<style scoped>
.choice {width:100%;margin:0;height:auto;white-space:normal;padding:14px;text-align:left;}
.choice :deep(>span) {display:grid;grid-template-columns:30px 1fr 18px;align-items:center;gap:10px;width:100%;}
.choice svg {color:var(--el-color-primary);}
.choice small,.receipt small {display:block;margin-top:6px;}
.backup,.choice {line-height:1.6;}
.backup {display:flex;flex-direction:column;gap:12px;align-items:flex-start;overflow-wrap:anywhere;}
p {margin:0;}
small {color:var(--el-text-color-secondary);font-weight:400;}
.receipt {padding:12px;background:var(--el-fill-color-lighter);border-radius:var(--radius-group);user-select:text;width:100%;}
[role=alert] {color:var(--el-color-danger);}
</style>
