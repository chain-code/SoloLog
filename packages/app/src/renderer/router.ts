import { LIBRARIES } from "@sololog/core/contract";
import { createRouter, createWebHashHistory } from "vue-router";

/**
 * 只用路由记导航（R-9）：当前文章、锚点在查询参数里；页面始终是同一个外壳，所以路由组件是空的。
 */
const Empty = { render: () => null };

export const router = createRouter({
  history: createWebHashHistory(),
  routes: [
    { path: "/home", name: "home", component: Empty },
    { path: "/memory", name: "memory", component: Empty },
    { path: "/abilities", name: "abilities", component: Empty },
    { path: "/inbox", name: "inbox", component: Empty },
    { path: "/projects", name: "projects", component: Empty },
    { path: "/about", name: "about", component: Empty },
    ...LIBRARIES.map(({ key }) => ({ path: key === "docs" ? "/" : `/${key}`, name: key, component: Empty })),
    { path: "/:pathMatch(.*)*", redirect: "/" },
  ],
});
