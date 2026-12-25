<script setup lang="ts">
import { defaultKeymap, history, historyKeymap } from "@codemirror/commands";
import { json } from "@codemirror/lang-json";
import { defaultHighlightStyle, syntaxHighlighting } from "@codemirror/language";
import { EditorView, keymap, lineNumbers } from "@codemirror/view";
import { onBeforeUnmount, onMounted, ref, watch } from "vue";
import { useAbilityStore } from "../../stores/ability.ts";

const ability=useAbilityStore();
const mount=ref<HTMLElement>();
let editor:EditorView|undefined;

onMounted(()=>{
  editor=new EditorView({
    parent:mount.value,
    doc:ability.text,
    extensions:[
      lineNumbers(),EditorView.lineWrapping,
      json(),syntaxHighlighting(defaultHighlightStyle),
      history(),keymap.of([...defaultKeymap,...historyKeymap]),
      EditorView.contentAttributes.of({"aria-label":"文件原文",spellcheck:"false"}),
      EditorView.updateListener.of(update=>{
        if(update.docChanged)ability.edit(update.state.doc.toString());
      }),
    ],
  });
});

// 格式化走同一个编辑历史，允许撤销。
watch(()=>ability.text,text=>{
  if(!editor || editor.state.doc.toString()===text)return;
  editor.dispatch({changes:{from:0,to:editor.state.doc.length,insert:text}});
});
onBeforeUnmount(()=>editor?.destroy());
</script>

<template>
  <div
    ref="mount"
    class="json-source"
  />
</template>

<style scoped>
.json-source { flex:1; padding:24px 24px 0 14px; }
.json-source :deep(.cm-editor) { min-height:50vh; outline:none; }
.json-source :deep(.cm-scroller) { font:var(--font-size-lead)/1.8 var(--font-mono); }
.json-source :deep(.cm-gutters) { background:transparent; border:0; color:var(--text-tertiary); margin-right:12px; user-select:none; }
</style>
