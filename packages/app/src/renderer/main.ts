// 组件库、Marko 的样式最先载入（Marko 又带一份 Element Plus 的），后面我们自己的样式（tokens、主题变量、各组件）才能盖过它们
import "element-plus/dist/index.css";
import "marko-editor";
import "./styles/tokens.css";
import "./styles/element.css";
import "./styles/base.css";
import { createPinia } from "pinia";
import { createApp } from "vue";
import App from "./App.vue";
import { router } from "./router.ts";

// 按平台加样式（macOS 的红绿灯按钮、Windows 的窗口按钮位置，docs/architecture.md 1.7 节）
document.documentElement.classList.add(`platform-${window.sololog.platform}`);

createApp(App).use(createPinia()).use(router).mount("#app");
