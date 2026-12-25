<script setup lang="ts">
import {ElButton,ElDialog,ElInput,ElMessageBox,ElOption,ElSelect,ElTooltip} from "element-plus";
import {ArrowRight,CircleCheck,CircleX,Cloud,Cpu,LockKeyhole,PlugZap,Plus,RefreshCw,ShieldCheck,TriangleAlert} from "lucide-vue-next";
import {computed,nextTick,onBeforeUnmount,ref} from "vue";
import {memoryTime,useMemoryStore} from "../../stores/memory.ts";
import {useModelForm} from "./useModelForm.ts";

const memory=useMemoryStore();
const stage=computed(()=>memory.progress.stage);
const {profiles,current,active,draft,original,dest,local,same,secret,stored,dirty,mustApply,status,failure,busy,locked,list,
  verified,canFetch,canTest,prompt,summary,load,changeUrl,replaceKey,refreshModels,validate,apply}=useModelForm();
const confirming=ref(false);
const nameBox=ref<InstanceType<typeof ElInput>>();
const tokenBox=ref<InstanceType<typeof ElInput>>();
const failed=computed(()=>!mustApply.value && !!failure.value);
const passed=computed(()=>!failed.value && (current.value.tested || (!mustApply.value && verified.value)));
async function canLeave(){
  if(busy.value || confirming.value) return false;
  if(!dirty.value) return true;
  return ElMessageBox.confirm("刚才修改的连接信息会丢失，当前模型保持不变。","放弃未保存的更改？",{
    confirmButtonText:"放弃更改",cancelButtonText:"继续编辑",confirmButtonClass:"el-button--danger",
    type:"warning",autofocus:false,
  }).then(()=>true,()=>false);
}
memory.guardModel(canLeave);
onBeforeUnmount(()=>memory.guardModel());
async function choose(id:string){
  if(id===draft.value.id || !await canLeave()) return;
  load(id);
  if(!id) await nextTick(()=>nameBox.value?.focus());
}
async function focusKey(){
  replaceKey(true);
  await nextTick(()=>tokenBox.value?.focus());
}
async function confirmSwitch(){
  await apply();
  confirming.value=false;
}
</script>

<template>
  <div class="models">
    <section
      class="activebox"
      data-testid="current"
    >
      <div
        class="avatar"
        :class="{ok:passed}"
      >
        <component
          :is="current.local?Cpu:Cloud"
          :size="22"
          :stroke-width="1.9"
        />
      </div>
      <div class="active-name">
        <div class="eyebrow">
          当前生效
        </div><div
          class="active-title"
          :title="current.name+' · '+current.model"
        >
          {{ current.name }}<span>·</span>{{ current.model }}
        </div>
      </div>
      <div
        :title="current.tested?'上次测试 '+memoryTime(current.tested):undefined"
        :class="['health',passed?'good':'warn']"
      >
        <component
          :is="passed?CircleCheck:TriangleAlert"
          :size="15"
        />{{ passed?'测试通过':failed?'模型未连接':'尚未测试' }}
      </div>
    </section>
    <div class="formhead">
      <h3>连接配置</h3><span
        v-if="draft.id!==active||dirty"
        class="unsaved"
      ><i class="dot" />{{ dirty?'未保存':'待切换' }}</span>
      <ElButton
        link
        type="primary"
        :disabled="locked||!draft.id"
        data-testid="new"
        @click="choose('')"
      >
        <Plus :size="15" />新增配置
      </ElButton>
    </div>
    <div class="box">
      <div class="field">
        <div class="caption">
          {{ draft.id?'常用配置':'配置名称' }}
        </div>
        <div
          v-if="draft.id"
          class="expand"
          data-testid="profile"
        >
          <ElSelect
            :model-value="draft.id"
            :disabled="locked"
            aria-label="常用配置"
            @change="choose"
          >
            <template #prefix>
              <component
                :is="original.local?Cpu:Cloud"
                :size="16"
                class="selectoricon"
              />
            </template>
            <ElOption
              v-for="p in profiles"
              :key="p.id"
              :value="p.id"
              :label="p.name"
            >
              <span>{{ p.name }}</span><span class="model-tail">{{ p.id===active?'当前生效':p.model }}</span>
            </ElOption>
          </ElSelect>
        </div>
        <div
          v-else
          class="expand"
          data-testid="name"
        >
          <ElInput
            ref="nameBox"
            v-model="draft.name"
            :disabled="locked"
            placeholder="如「工作室 AI」"
            aria-label="配置名称"
            maxlength="24"
          />
        </div>
      </div>
      <div class="field">
        <label
          class="caption"
          for="address"
        >服务地址</label>
        <div
          data-testid="url"
          class="expand"
        >
          <ElInput
            id="address"
            :model-value="draft.url"
            :disabled="locked"
            placeholder="https://example.com/v1"
            :spellcheck="false"
            autocomplete="off"
            @update:model-value="changeUrl"
          />
        </div>
      </div>
      <div class="field">
        <span class="caption">访问令牌</span>
        <div
          v-if="local"
          class="muted inline"
        >
          <ShieldCheck :size="15" />本机 Ollama 无需令牌
        </div>
        <template v-else-if="stored">
          <div class="stored expand">
            <span aria-label="已保存的令牌">••••••••••••</span><small><LockKeyhole :size="12" />已保存</small>
          </div>
          <ElButton
            data-testid="replace"
            :disabled="locked"
            @click="focusKey()"
          >
            更换
          </ElButton>
        </template>
        <template v-else>
          <div
            data-testid="token"
            class="expand"
          >
            <ElInput
              ref="tokenBox"
              v-model="secret"
              type="password"
              :disabled="locked"
              autocomplete="new-password"
              aria-label="新令牌"
              placeholder="输入新令牌，使用系统加密保存"
            />
          </div>
          <ElButton
            v-if="original.key&&same"
            link
            :disabled="locked"
            @click="replaceKey(false)"
          >
            取消
          </ElButton>
        </template>
      </div>
      <div class="field">
        <div class="caption">
          提取模型
        </div>
        <div
          class="expand"
          data-testid="model"
        >
          <ElInput
            v-if="!list.length"
            v-model="draft.model"
            :disabled="!canFetch"
            aria-label="模型 ID"
            placeholder="输入模型 ID 或获取模型"
            :spellcheck="false"
            autocomplete="off"
          />
          <ElSelect
            v-else
            v-model="draft.model"
            :disabled="!canFetch"
            filterable
            default-first-option
            :reserve-keyword="false"
            aria-label="提取模型"
            placeholder="搜索文本生成模型"
          >
            <ElOption
              v-for="m in list"
              :key="m.id"
              :label="m.id"
              :value="m.id"
            >
              <span>{{ m.id }}</span><span class="model-tail">{{ m.context?Math.round(m.context/1024)+'K':'' }}</span>
            </ElOption>
            <template #footer>
              <ElButton
                data-testid="manual"
                link
                type="primary"
                @click="list=[];draft.model=''"
              >
                手动输入模型 ID
              </ElButton>
            </template>
          </ElSelect>
        </div>
        <ElTooltip
          content="仅查询当前服务的文本模型"
          :show-after="450"
        >
          <span><ElButton
            data-testid="refresh"
            :disabled="!canFetch"
            :loading="busy==='refresh'"
            @click="refreshModels"
          ><RefreshCw
            v-if="busy!=='refresh'"
            :size="14"
          />{{ list.length?'刷新':'获取模型' }}</ElButton></span>
        </ElTooltip>
      </div>
    </div>
    <div class="under">
      <span>兼容 OpenAI 的接口</span><span class="mid">·</span>向量检索和排序继续在本机运行
    </div>
    <div class="checkline">
      <ElButton
        :type="!verified&&mustApply?'primary':'default'"
        data-testid="test"
        :disabled="!canTest"
        :loading="busy==='test'"
        @click="validate"
      >
        <PlugZap
          v-if="busy!=='test'"
          :size="16"
        />{{ busy==='test'?'测试中…':verified?'重新测试':'测试连接' }}
      </ElButton>
      <div
        data-testid="result"
        class="feedback"
        aria-live="polite"
        :class="{good:!failure&&!prompt&&!!status,warn:!failure&&prompt,red:failure}"
      >
        <component
          :is="failure?CircleX:CircleCheck"
          v-if="failure||status"
          :size="16"
        />
        <span>{{ busy?stage||'正在处理…':failure||prompt||status||'测试只发送内置样例，会消耗少量模型额度。' }}</span>
      </div>
    </div>
    <footer>
      <span class="privacy"><ShieldCheck :size="16" />{{ summary }}</span>
      <ElButton
        v-if="dirty||draft.id!==active"
        :disabled="locked"
        data-testid="discard"
        @click="load(active)"
      >
        取消
      </ElButton>
      <ElButton
        type="primary"
        :disabled="!verified||!mustApply||locked"
        data-testid="apply"
        @click="confirming=true"
      >
        {{ !mustApply?'已应用':draft.id===active?'保存并应用':'保存并切换' }}
      </ElButton>
    </footer>

    <ElDialog
      v-model="confirming"
      title="应用记忆模型"
      append-to-body
      align-center
      width="min(450px,94vw)"
      :close-on-click-modal="!busy"
      :close-on-press-escape="!busy"
      :show-close="!busy"
    >
      <div class="confirm-sheet">
        <p>此设置影响本机 Hindsight 的所有记忆库。切换时服务将短暂重启，请先暂停其他助手写入。</p>
        <div class="compare">
          <div><small>当前</small><strong>{{ current.name }}</strong><span>{{ current.model }}</span></div>
          <ArrowRight :size="17" />
          <div><small>切换后</small><strong>{{ draft.name }}</strong><span>{{ draft.model }}</span></div>
        </div>
        <div class="target">
          <span>目标地址</span><code>{{ dest?.base }}</code>
        </div>
        <p>{{ local?'模型将在本机处理内容。':'应用后，待提取的对话和参与归纳的记忆会发送至上述地址。' }}本地数据卷保留，不会自动导入历史会话。</p>
        <p class="muted">
          若新服务未通过检查，将恢复原配置。
        </p>

        <p
          v-if="busy"
          role="status"
        >
          {{ stage }}
        </p>
      </div>
      <template #footer>
        <ElButton
          data-testid="cancel-confirm"
          :disabled="!!busy"
          @click="confirming=false"
        >
          取消
        </ElButton>
        <ElButton
          type="primary"
          data-testid="confirm"
          :loading="busy==='apply'"
          @click="confirmSwitch"
        >
          {{ busy==='apply'?'正在切换…':'确认应用并重启' }}
        </ElButton>
      </template>
    </ElDialog>
  </div>
</template>

<style scoped>
.models{width:100%;display:flex;flex:1;flex-direction:column;line-height:1.5;}
.activebox,.health,.formhead,.field,.under,.checkline,.feedback,footer,.privacy,.stored,.stored small,.unsaved,.inline,.target{display:flex;align-items:center;}
.activebox{border:1px solid var(--separator);border-radius:var(--radius-popover);background:var(--control-bg);padding:12px 16px;gap:13px;}
.avatar{width:39px;height:39px;display:grid;place-items:center;border-radius:var(--radius-popover);color:var(--text-secondary);background:var(--group-bg);flex-shrink:0;}
.avatar.ok{background:var(--accent-soft);color:var(--accent-text);}
.active-name{min-width:0;flex:1;}
.eyebrow,.under,.feedback,.muted,.privacy,.compare small,.compare span,.target{font-size:var(--font-size-small);color:var(--text-secondary);}
.active-title{font-weight:600;font-size:var(--font-size-title);margin-top:2px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;}
.active-title span,.mid{padding:0 7px;color:var(--text-secondary);}
.good{color:var(--success-text);}
.warn{color:var(--warning-text);}
.red{color:var(--danger-text);}
.health{font-size:var(--font-size-small);gap:5px;padding:4px 9px;border-radius:var(--radius);white-space:nowrap;}
.health.warn{background:color-mix(in srgb,var(--warning) 10%,transparent);}
.health.good{background:color-mix(in srgb,var(--success) 10%,transparent);}
.formhead{gap:10px;margin:17px 2px 10px;}
h3{font-size:var(--font-size-lead);margin:0;}
.formhead .el-button{margin-left:auto;}
.unsaved{font-size:var(--font-size-small);gap:5px;color:var(--accent-text);}
.dot{border-radius:50%;background:currentColor;height:5px;width:5px;}
.box{padding:0 16px;border-radius:var(--radius-popover);background:var(--group-bg);box-shadow:var(--shadow-group);}
.field{min-height:52px;gap:10px;}
.field+.field{border-top:1px solid var(--separator);}
.caption{width:84px;flex-shrink:0;font-weight:500;}
.expand{flex:1;min-width:0;}
.field .el-button{min-width:68px;padding:0 11px;height:30px;}
.field :deep(.el-input__wrapper),.field :deep(.el-select__wrapper){min-height:31px;}
.field .el-button.is-link{min-width:auto;padding:0 3px;}
.stored{justify-content:space-between;color:var(--text-secondary);letter-spacing:2px;font-size:var(--font-size-lead);}
.stored small{gap:4px;font-size:var(--font-size-tiny);letter-spacing:0;}
.under{margin:9px 1px 0;}
.checkline{margin:16px 0;gap:13px;}
.feedback,.inline{gap:6px;}
.models :deep(svg){flex-shrink:0;}
.models :deep(.el-button>span){gap:4px;}
.models :deep(.el-select){width:100%;}
.selectoricon,.model-tail{color:var(--text-secondary);}
.model-tail{float:right;margin-left:18px;font-size:var(--font-size-small);}
footer{position:sticky;bottom:-20px;z-index:2;gap:10px;justify-content:flex-end;margin-top:auto;border-top:1px solid var(--separator);padding:14px 0 16px;background:var(--popover-bg);}
footer .el-button{margin:0;}
.privacy{gap:7px;flex:1;overflow-wrap:anywhere;}
.confirm-sheet{line-height:1.65;overflow-wrap:anywhere;}
.confirm-sheet p{margin:0 0 9px;}
.compare{display:grid;grid-template-columns:1fr 20px 1fr;align-items:center;gap:9px;margin:16px 0;padding:12px 14px;background:var(--group-bg);border-radius:var(--radius-group);}
.compare small,.compare strong,.compare span{display:block;}
.compare>div:last-child strong{color:var(--accent-text);}
.target{gap:10px;margin-bottom:12px;}
.target span{flex-shrink:0;}
.target code{color:var(--text);}
@media(max-height:745px){.field{min-height:46px;}.checkline,.formhead{margin-block:10px;}}
</style>
