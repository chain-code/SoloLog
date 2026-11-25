import { useLocalStorage } from "@vueuse/core";
import { defineStore } from "pinia";
import { ref } from "vue";

export interface UiMessage {
  tone: "success" | "error";
  text: string;
  /** 消息后面带的一个操作，比如快速记录后的「打开」（S-6） */
  action?: { label: string; run: () => void };
}

/** 窄窗口时浮出来的是哪一侧的边栏（U-5） */
export type Overlay = "sidebar" | "inspector" | null;

/** 右边栏的页签（U-1）：大纲、属性、链接、AI 助手（A-2） */
export type InspectorTab = "outline" | "properties" | "links" | "assistant";

/** 阅读、编辑模式（E-1），默认阅读 */
export type Mode = "read" | "edit";

/** 消息提示（U-3）、对话框、左右边栏的开关（U-1、U-5） */
export const useUiStore = defineStore("ui", () => {
  const message = ref<UiMessage | null>(null);
  const settingsOpen = ref(false);
  /** 正在保存设置：这时不能重新加载（K-5） */
  const settingsSaving = ref(false);
  /** 左、右边栏展开着没有；记在本机，重启后还是这样（U-1） */
  const sidebarVisible = useLocalStorage("sololog.sidebarVisible", true);
  const inspectorVisible = useLocalStorage("sololog.inspectorVisible", true);
  const overlay = ref<Overlay>(null);
  const mode = ref<Mode>("read");
  /** 每次切回阅读模式加一：结构操作的窗口（移动到…、目录属性）看到它变了就关掉（E-1） */
  const editDialogsEpoch = ref(0);
  /** 右边栏选中的页签；这个页签现在没有（首页没有大纲）时显示第一个 */
  const inspectorTab = ref<InspectorTab>("outline");

  return {
    mode,
    message,
    settingsOpen,
    settingsSaving,
    sidebarVisible,
    inspectorVisible,
    overlay,
    editDialogsEpoch,
    inspectorTab,
    success: (text: string, action?: UiMessage["action"]) => {
      message.value = action ? { tone: "success", text, action } : { tone: "success", text };
    },
    error: (text: string) => {
      message.value = { tone: "error", text };
    },
    clearMessage: () => {
      message.value = null;
    },
    closeOverlay: () => {
      overlay.value = null;
    },
  };
});
