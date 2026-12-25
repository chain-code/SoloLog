<script setup lang="ts">
import { ABILITY_TYPES, abilityFileNames, type ResourceSummary } from "@sololog/core/contract";
import { ElButton, ElDropdown, ElDropdownMenu, ElDropdownItem, ElEmpty, ElInput } from "element-plus";
import { ChevronDown, Download, Globe, Lock, Ellipsis, Files, PencilLine, Plus, Search } from "lucide-vue-next";
import { computed } from "vue";
import { displayName, packageNode, purpose, useAbilityStore } from "../../stores/ability.ts";
import { resourceLabels } from "../../stores/resourceUtils.ts";
import { projectKinds } from "../../stores/projects.ts";
import { LIBRARY_ICONS } from "../../shell/navigation.ts";

const ability=useAbilityStore();
const filters=computed(()=>[undefined,...ABILITY_TYPES].map(kind=>({
  kind,label:kind?projectKinds[kind].label:"全部",
  count:ability.packages.filter(row=>!kind||kind===row.type).length,
})));
function create(kind:string){
  const node=ability.roots.find(row=>row.kind===kind);
  if(node)void ability.actions.trigger({node,action:"new"});
}
function action(item:ResourceSummary,event:MouseEvent,action:"install"|"menu"|"edit"="menu"){
  void ability.actions.trigger({node:packageNode(item),action,anchor:event.currentTarget as HTMLElement});
}
function drag(event:DragEvent,row:ResourceSummary){
  ability.dragging=packageNode(row);
  event.dataTransfer?.setData("text/plain",displayName(row));
}
</script>

<template>
  <section class="gallery">
    <header>
      <h1>{{ ability.title }}</h1>
      <small>{{ ability.visible.length }}</small>
      <ElInput
        v-model="ability.query"
        :prefix-icon="Search"
        aria-label="搜索名称或用途"
        placeholder="搜索中文名、原名或用途"
        clearable
        @keydown.esc="ability.query=''"
      />
      <ElDropdown
        trigger="click"
        @command="create"
      >
        <ElButton
          type="primary"
          :icon="Plus"
        >
          新建<ChevronDown :size="14" />
        </ElButton>
        <template #dropdown>
          <ElDropdownMenu>
            <ElDropdownItem
              v-for="type in ABILITY_TYPES"
              :key="type"
              :command="type"
            >
              新建{{ type==='workflow'?'工作流':' '+resourceLabels[type] }}
            </ElDropdownItem>
          </ElDropdownMenu>
        </template>
      </ElDropdown>
    </header>
    <div class="filters">
      <button
        v-for="f in filters"
        :key="f.label"
        :aria-pressed="ability.kind===f.kind"
        @click="ability.browse(f.kind)"
      >
        {{ f.label }} <small>{{ f.count }}</small>
      </button>
    </div>
    <div class="cards">
      <article
        v-for="row in ability.visible"
        :key="row.id"
        :class="['ability-card',row.type]"
        draggable="true"
        @dragstart="drag($event,row)"
        @dragend="ability.dragging=undefined"
        @click="ability.files(row.id)"
        @contextmenu.prevent="action(row,$event)"
      >
        <div class="heading">
          <span class="ability-icon">
            <component
              :is="LIBRARY_ICONS[projectKinds[row.type as keyof typeof projectKinds].icon]"
              :size="22"
            />
          </span>
          <div class="titles">
            <ElButton
              text
              :title="displayName(row)"
              :aria-describedby="'purpose-'+row.id"
              class="name"
            >
              {{ displayName(row) }}
            </ElButton>
            <span>{{ row.title }}</span>
          </div>
          <ElButton
            text
            class="more"
            :icon="Ellipsis"
            :aria-label="displayName(row)+'的操作'"
            @click.stop="action(row,$event)"
          />
        </div>
        <p
          v-if="purpose(row)"
          :id="'purpose-'+row.id"
          :title="purpose(row)"
        >
          {{ purpose(row) }}
        </p>
        <div
          v-else
          :id="'purpose-'+row.id"
          class="missing"
        >
          暂无用途说明
          <ElButton
            text
            type="primary"
            :icon="PencilLine"
            @click.stop="action(row,$event,'edit')"
          >
            补充用途
          </ElButton>
        </div>
        <footer>
          <b>{{ resourceLabels[row.type] }}</b>
          <span
            :class="{public:!row.private&&!row.inherited}"
            class="scope"
          >
            <component
              :is="row.private||row.inherited?Lock:Globe"
              :size="13"
            />
            {{ row.inherited?'上级私有':row.private?'私有':'公开' }}
          </span>
          <Files :size="13" />{{ abilityFileNames(row).length }} 个文件
          <ElButton
            link
            type="primary"
            :icon="Download"
            @click.stop="action(row,$event,'install')"
          >
            {{ row.type==='workflow'?'在项目启用':'安装到项目' }}
          </ElButton>
        </footer>
      </article>
    </div>
    <ElEmpty
      v-if="!ability.visible.length"
      :image-size="70"
      :description="ability.query?'没有匹配的资源':'这里还没有资源'"
    >
      <ElButton
        v-if="ability.query"
        @click="ability.query=''"
      >
        清空搜索
      </ElButton>
    </ElEmpty>
  </section>
</template>

<style scoped>
.gallery { max-width:1040px; margin:auto; padding:28px clamp(20px,3.4cqw,46px); }
header,.heading,footer,.missing { display:flex; align-items:center; gap:10px; }
header { flex-wrap:wrap; margin-bottom:22px; }
h1 { margin:0; font-size:var(--resource-title-size); max-width:100%; overflow-wrap:anywhere; }
small { padding:3px 7px; background:var(--group-bg); color:var(--text-secondary); border-radius:var(--radius); font-size:var(--font-size-small); }
header .el-input { margin-left:auto; width:clamp(190px,25cqw,300px); }
.cards { display:grid; gap:12px; grid-template-columns:repeat(auto-fill,minmax(min(100%,350px),1fr)); }
.ability-card { min-width:0; display:flex; flex-direction:column; padding:14px 16px 0; border-radius:var(--radius-dialog); border:1px solid var(--separator); cursor:pointer; }
.ability-card:hover,.ability-card:focus-within { border-color:color-mix(in srgb,var(--accent) 40%,transparent); box-shadow:0 4px 14px var(--hover); }
.titles { min-width:0; flex:1; }
.name { max-width:100%; padding:0; height:auto; font-weight:600; font-size:var(--font-size-title); }
.name :deep(span),.titles > span { display:block; overflow:hidden; text-overflow:ellipsis; white-space:nowrap; }
.titles > span { margin-top:4px; font-size:var(--font-size-small); color:var(--text-secondary); }
.more { align-self:flex-start; margin:-6px -8px 0 0; padding:5px; color:var(--text-secondary); }
p,.missing { min-height:1.6em; font-size:var(--font-size-ui); line-height:1.6; margin:10px 0 13px; }
p { display:-webkit-box; -webkit-line-clamp:2; -webkit-box-orient:vertical; overflow:hidden; overflow-wrap:anywhere; }
.missing { color:var(--text-secondary); gap:4px; justify-content:space-between; }
footer { border-top:1px solid var(--separator); height:44px; color:var(--text-secondary); font-size:var(--font-size-small); gap:5px; margin-top:auto; }
footer .el-button { margin-left:8px; font-size:inherit; }
.scope { display:flex; align-items:center; gap:4px; margin:0 auto 0 4px; }
.public { color:var(--success-text); }
.filters { display:flex; gap:22px; margin-bottom:16px; border-bottom:1px solid var(--separator); }
.filters button { color:var(--text-secondary); font:inherit; background:none; border:none; padding:0 0 10px; border-bottom:2px solid transparent; cursor:pointer; }
.filters [aria-pressed=true] { color:var(--accent-text); border-color:var(--accent); }
.filters [aria-pressed=true] small { background:var(--accent-soft); color:inherit; }
footer b { padding:2px 7px; border-radius:var(--radius-small); font-weight:500; background:var(--tint); color:var(--tone); }
@container (max-width:590px) {
  header .el-input { order:4; width:100%; }
  header .el-button { margin-left:auto; }
  h1 { font-size:var(--font-size-large); }
}
</style>
