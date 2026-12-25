import { useLocalStorage, useTimeoutFn } from "@vueuse/core";
import { defineStore } from "pinia";
import { ref } from "vue";

export interface UiMessage {
  tone: "success" | "error";
  text: string;
  /** 消息后面带的一个操作，比如存为文章后的「打开」（A-6）、保存失败的「重试」（E-3） */
  action?: { label: string; run: () => void };
}

/** 设置窗口的分类（CFG-01～03、AI-03）。MCP 服务从主导航单独打开。 */
export type SettingsPage = "vault" | "image" | "ai" | "site" | "memory";

/** 窄窗口时浮出来的是哪一侧的边栏（U-5） */
export type Overlay = "navigation" | "sidebar" | "inspector" | "assistant" | null;

/** 右边栏的页签（U-1）：大纲、属性、AI 助手（A-2） */
export type InspectorTab = "outline" | "properties";

/** 成功的消息停多久（U-3）；失败的一直留着 */
export const MESSAGE_MS = 4000;

/** 消息提示（U-3）、对话框、左右边栏的开关和宽窄（U-1、U-5） */
export const useUiStore = defineStore("ui", () => {
  const message = ref<UiMessage | null>(null);
  const settingsOpen = ref(false);
  const mcpOpen = ref(false);
  /** 设置窗口打开时在哪一页；还没配图床、AI 出错时「打开设置」直接到那一页（E-10、A-2） */
  const settingsPage = ref<SettingsPage>("vault");
  /** 正在保存设置：这时不能重新加载（K-5） */
  const settingsSaving = ref(false);
  /** 左、右边栏展开着没有；记在本机，重启后还是这样（U-1） */
  const sidebarVisible = useLocalStorage("sololog.sidebarVisible", true);
  const inspectorVisible = useLocalStorage("sololog.inspectorVisible", true);
  /** 拖出来的宽度（px）；实际用多宽由外壳按窗口的宽度算（shell/layout.ts） */
  const sidebarWidth = useLocalStorage("sololog.sidebarWidth", 260);
  const inspectorWidth = useLocalStorage("sololog.inspectorWidth", 280);
  const overlay = ref<Overlay>(null);
  /** 右边栏选中的页签；这个页签现在没有（首页没有大纲）时显示第一个 */
  const inspectorTab = ref<InspectorTab>("outline");

  const messageTimer = useTimeoutFn(
    () => {
      message.value = null;
    },
    MESSAGE_MS,
    { immediate: false },
  );

  function show(tone: UiMessage["tone"], text: string, action?: UiMessage["action"]): void {
    message.value = action ? { tone, text, action } : { tone, text };
    // 成功的自己收起；换成失败的时，前一条的计时也停掉
    if (tone === "success") {
      messageTimer.start();
    } else {
      messageTimer.stop();
    }
  }

  function openSettings(page: SettingsPage): void {
    settingsPage.value = page;
    settingsOpen.value = true;
  }

  return {
    message,
    settingsOpen,
    mcpOpen,
    settingsPage,
    openSettings,
    settingsSaving,
    sidebarVisible,
    inspectorVisible,
    sidebarWidth,
    inspectorWidth,
    overlay,
    inspectorTab,
    success: (text: string, action?: UiMessage["action"]) => show("success", text, action),
    error: (text: string, action?: UiMessage["action"]) => show("error", text, action),
    clearMessage: () => {
      messageTimer.stop();
      message.value = null;
    },
    closeOverlay: () => {
      overlay.value = null;
    },
  };
});
