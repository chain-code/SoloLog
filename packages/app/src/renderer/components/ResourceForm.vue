<script setup lang="ts">
import { RESOURCE_FIELDS, type DraftInput, type SkillFile } from "@sololog/core/contract";
import { ElButton, ElCheckbox, ElCheckboxGroup, ElInput, ElOption, ElRadioButton, ElRadioGroup, ElSelect, ElUpload, type UploadFile } from "element-plus";
import { ArrowDown, ArrowUp, FileBox, FileUp, Link2, Plus, X } from "lucide-vue-next";
import { computed, ref } from "vue";
import { moveStep, permissionLabels, resourceKey, resourceLabel, resourceRef, stepInput } from "../stores/resourceUtils.ts";
import { useResourcesStore } from "../stores/resources.ts";
import CardSummary from "./CardSummary.vue";
import ResourcePicker from "./ResourcePicker.vue";
import SkillForm from "./SkillForm.vue";

const generating = defineModel<boolean>("generating",{default:false});
const { workflows } = RESOURCE_FIELDS;
const agents=computed(()=>props.fileDefined
  ? RESOURCE_FIELDS.agents.filter(f=>f.key!=="role"&&f.key!=="instructions")
  : RESOURCE_FIELDS.agents);
const form = defineModel<DraftInput>({ required: true });
const props = defineProps<{
  files: SkillFile[];
  attach: (file: File, path: string, purpose: string) => Promise<boolean>;
  formal?: boolean;
  customSkill?: boolean;
  fileDefined?: boolean;
  duplicate?: boolean;
}>();
const emit = defineEmits<{ remove: [path: string] }>();
const library = useResourcesStore();
const directory = ref("");
const purpose = ref("");
const attachments = computed(() => props.files);
const capabilities = computed(() => library.items.filter(item => item.type === "skill" || item.type === "tool"));
const dependencies = computed({
  get: () => form.value.agent?.dependencies.map(resourceKey) ?? [],
  set: (keys: string[]) => {
    const agent = form.value.agent;
    if (!agent) return;
    const available = [...capabilities.value, ...agent.dependencies];
    agent.dependencies = keys.flatMap(key => {
      const item = available.find(row => resourceKey(row) === key);
      return item ? [resourceRef(item)] : [];
    });
  },
});
const missing = computed(() => form.value.agent?.dependencies.filter(row => !library.lookup(row)) ?? []);

async function onFile(file: UploadFile): Promise<void> {
  if (!file.raw) return;
  const prefix = directory.value.trim().replace(/\/+$/, "");
  const path = prefix ? prefix + "/" + file.name : file.name;
  if (await props.attach(file.raw, path, purpose.value.trim())) purpose.value = "";
}
</script>

<template>
  <section class="resource-form">
    <template v-if="form.tool">
      <ElRadioGroup
        v-model="form.tool.kind"
        aria-label="工具类型"
        @change="kind => { if (form.tool && kind === 'file') form.tool.url = ''; }"
      >
        <ElRadioButton
          value="url"
          :disabled="!!attachments.length"
        >
          <Link2 :size="15" />网址
        </ElRadioButton>
        <ElRadioButton value="file">
          <FileBox :size="15" />本地文件
        </ElRadioButton>
      </ElRadioGroup>
      <slot name="heading" />
      <template v-if="form.tool.kind === 'url'">
        <h2>网址</h2>
        <ElInput
          v-model="form.tool.url"
          data-field="url"
          aria-label="网址"
          placeholder="https://"
        />
      </template>
      <template v-else>
        <h2>本地文件</h2>
        <div
          v-if="attachments[0]"
          class="row"
        >
          <b>{{ attachments[0].path }}</b> {{ attachments[0].size.toLocaleString() }} B
          <ElButton
            text
            :icon="X"
            :aria-label="'移除 ' + attachments[0].path"
            @click="emit('remove',attachments[0].path)"
          />
        </div>
        <ElUpload
          v-else
          drag
          :auto-upload="false"
          :show-file-list="false"
          :on-change="onFile"
        >
          <ElButton
            data-field="files"
            :icon="FileUp"
            text
          >
            选择文件或拖到这里
          </ElButton>
        </ElUpload>
      </template>
      <CardSummary
        v-if="form.tool"
        v-model="form.tool.purpose"
        v-model:title="form.title"
        v-model:busy="generating"
        type="tool"
        :url="form.tool.kind === 'url' ? form.tool.url : undefined"
        :file-name="attachments[0]?.path"
        :platform="form.tool.platform"
        :duplicate="duplicate"
      />
      <template v-if="form.tool?.kind === 'file'">
        <h2>适用平台</h2>
        <ElInput
          v-model="form.tool.platform"
          data-field="platform"
          aria-label="适用平台"
          placeholder="Windows、macOS 或跨平台"
        />
      </template>
    </template>
    <p v-if="fileDefined">
      请在能力库的文件树中编辑{{ form.agent?'客户端角色文件':'工作流定义' }}。
    </p>
    <template v-if="form.agent">
      <template
        v-for="field in agents"
        :key="field.key"
      >
        <h2>{{ field.title }}</h2>
        <template v-if="field.key === 'permissions'">
          <ElCheckboxGroup
            v-model="form.agent.permissions"
            aria-label="权限范围"
          >
            <ElCheckbox
              v-for="(label, key) in permissionLabels"
              :key="key"
              :value="key"
            >
              {{ label }}
            </ElCheckbox>
          </ElCheckboxGroup>
          <p>仅声明角色所需的权限，不授予实际访问权。</p>
        </template>
        <ElSelect
          v-else-if="field.key === 'dependencies'"
          v-model="dependencies"
          data-field="dependencies"
          multiple
          filterable
          clearable
          aria-label="可用 Skill 和工具"
          placeholder="按名称和目录选择"
        >
          <ElOption
            v-for="item in missing"
            :key="resourceKey(item)"
            :value="resourceKey(item)"
            :label="'已失效 · ' + resourceKey(item)"
          />
          <ElOption
            v-for="item in capabilities"
            :key="resourceKey(item)"
            :value="resourceKey(item)"
            :label="resourceLabel(item)"
          />
        </ElSelect>
        <ElInput
          v-else
          v-model="form.agent[field.key]"
          :data-field="field.key"
          :aria-label="field.title"
          :placeholder="field.title"
          type="textarea"
          :autosize="{ minRows: 2 }"
        />
      </template>
    </template>
    <template v-if="form.workflow&&!fileDefined">
      <template
        v-for="field in workflows"
        :key="field.key"
      >
        <h2>{{ field.title }}</h2>
        <template v-if="field.key === 'steps'">
          <section
            v-for="(step, i) in form.workflow.steps"
            :key="i"
            class="stage"
          >
            <header>
              <b>步骤 {{ i + 1 }}</b>
              <ElButton
                text
                :aria-label="'上移步骤 ' + (i+1)"
                :icon="ArrowUp"
                :disabled="i === 0"
                @click="moveStep(form.workflow,i,-1)"
              />
              <ElButton
                text
                :aria-label="'下移步骤 ' + (i+1)"
                :icon="ArrowDown"
                :disabled="i === form.workflow.steps.length-1"
                @click="moveStep(form.workflow,i,1)"
              />
              <ElButton
                text
                :aria-label="'移除步骤 ' + (i+1)"
                :icon="X"
                @click="form.workflow.steps.splice(i,1)"
              />
            </header>
            <p>输入 · {{ stepInput(form.workflow,i) || (i ? "待填写上一步输出" : "待填写初始输入") }}</p>
            <ResourcePicker
              v-model="step.executor"
              :data-field="'steps.' + i + '.executor'"
              human
              :label="'执行者 ' + (i+1)"
              :types="['agent','tool','skill']"
            />
            <ElInput
              v-model="step.action"
              :data-field="'steps.' + i"
              :aria-label="'动作 ' + (i+1)"
              placeholder="动作"
            />
            <ElInput
              v-model="step.output"
              :data-field="'steps.' + i"
              :aria-label="'输出 ' + (i+1)"
              placeholder="输出"
            />
          </section>
          <ElButton
            link
            :icon="Plus"
            data-field="steps"
            @click="form.workflow.steps.push({ executor:null,action:'',output:'' })"
          >
            添加步骤
          </ElButton>
        </template>
        <ElInput
          v-else
          v-model="form.workflow[field.key]"
          :data-field="field.key"
          :aria-label="field.title"
          :placeholder="field.title"
        />
      </template>
    </template>
    <template v-if="customSkill">
      <h2>SKILL.md</h2>
      <p>名称和说明取自文件头中的 name 和 description。</p>
      <ElInput
        v-model="form.body"
        data-field="body"
        aria-label="SKILL.md"
        type="textarea"
        :autosize="{ minRows: 12, maxRows: 26 }"
      />
    </template>
    <SkillForm
      v-else-if="form.type === 'skill'"
      v-model="form.skill"
    />
    <template v-if="!form.tool">
      <h2>组成文件</h2>
      <p v-if="form.type === 'skill' && !customSkill">
        归档时自动生成 SKILL.md。可在下方附上其他文件，保留包内目录。
      </p>
      <p v-if="formal">
        可移除旧文件或用同名文件替换，保存修改后生效。
      </p>
      <div
        v-for="file in attachments"
        :key="file.path"
        class="row"
      >
        <b>{{ file.path }}</b> {{ file.purpose }} · {{ file.size }} B
        <ElButton
          text
          :icon="X"
          :aria-label="'移除 ' + file.path"
          @click="emit('remove',file.path)"
        />
      </div>
      <div
        class="attachment"
      >
        <ElInput
          v-model="directory"
          placeholder="包内目录，如 scripts"
          aria-label="包内目录"
        />
        <ElInput
          v-model="purpose"
          placeholder="文件用途"
          aria-label="文件用途"
        />
        <ElUpload
          :auto-upload="false"
          :show-file-list="false"
          :on-change="onFile"
        >
          <ElButton
            data-field="files"
            :icon="Plus"
          >
            添加文件
          </ElButton>
        </ElUpload>
      </div>
    </template>
  </section>
</template>

<style scoped>
h2 {
  margin: 24px 0 10px;
  font-size: var(--font-size-title);
}
p {
  margin: 8px 0;
  color: var(--text-secondary);
  font-size: var(--font-size-ui);
  overflow-wrap: anywhere;
}
.resource-form { padding-top: 12px; }
.resource-form :deep(.el-radio-group) { display:flex; }
.resource-form :deep(.el-radio-button) { flex:1; }
.resource-form :deep(.el-radio-button__inner) {
  width:100%; display:inline-flex; gap:6px; align-items:center; justify-content:center;
}
.resource-form:has(.el-radio-group) h2 { margin:12px 0 6px; font-size:var(--font-size-ui); font-weight:500; }
.resource-form:has(.el-radio-group) :deep(.el-upload-dragger) { padding:8px; }
.stage {
  padding: 12px 16px 16px;
  margin-bottom: 12px;
  border-radius: var(--radius-group);
  background: var(--group-bg);
}
header, .row, .attachment {
  display: flex;
  align-items: center;
  gap: 10px;
  overflow-wrap: anywhere;
}
header b, .row b { margin-right: auto; }
header .el-button { margin: 0; }
.stage .el-input { margin-top: 8px; }
.attachment { flex-wrap: wrap; margin-top:10px; }
.attachment .el-input { flex: 1 0 140px; }
</style>
