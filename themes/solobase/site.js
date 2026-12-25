/* global document, window, history, fetch, matchMedia */
import MiniSearch from "minisearch";
import { queryWords, tokenize } from "../../packages/core/src/index/tokenize.ts";
import { bookmarkOrder } from "../../packages/core/src/contract/resourceFields.ts";

// WEB-01 只消费同一构建的公开搜索记录。Hextra 负责弹窗、键盘和结果渲染。
const source = document.currentScript.dataset.index;
const dialog = document.querySelector("#hextra-search-dialog");
const input = dialog.querySelector(".hextra-search-input");
const retry = document.createElement("button");
retry.textContent = "重试";
const failure = document.createElement("p");
failure.hidden = true;
failure.className = "sb-search-error";
failure.setAttribute("role", "alert");
failure.append("公开索引加载失败，可以关闭搜索浏览目录。", retry);
dialog.querySelector(".hextra-search").append(failure);
retry.addEventListener("click", async () => {
  retry.disabled = true;
  try {
    await preload();
    input.focus();
    input.dispatchEvent(new window.Event("input"));
  } catch {
    // 保留同一个错误提示，恢复按钮焦点。
  } finally {
    retry.disabled = false;
    if (!failure.hidden) retry.focus();
  }
});
let scope = "";
let pending;
async function loadIndex() {
  const response = await fetch(source, { mode: "same-origin" });
  if (!response.ok) throw new Error("公开检索数据不可用");
  const pages = await response.json();
  const index = new MiniSearch({ fields: ["title", "content", "path"], tokenize });
  index.addAll(pages.map((page, id) => ({
    ...page, id, path: page.breadcrumbs.join("/") + " " + page.route,
    content: [page.content, ...page.headings.flatMap(h => [h.title, h.text])].join("\n"),
  })));
  failure.hidden = true;
  return { pages, index };
}

function preload() {
  pending ??= loadIndex().catch(error => {
    pending = undefined;
    failure.hidden = false;
    throw error;
  });
  return pending;
}

function pageResult(page, id, query) {
  const { title, route, content, breadcrumbs, headings } = page;
  const text = query.toLowerCase();
  const matches = headings
    .filter(h => h.title.toLowerCase().includes(text) || h.text?.toLowerCase().includes(text))
    .map((h, i) => ({ id: `h-${id}-${i}`, route: route + "#" + h.anchor, title: h.title }));
  if (!matches.length && content) {
    const start = Math.max(0, content.toLowerCase().indexOf(text) - 24);
    matches.push({ id: "m-" + id, route, title, content: content.slice(start, start + 100) });
  }
  const target = matches.length && !title.toLowerCase().includes(text) ? matches[0].route : route;
  return { id: "p-" + id, title, route: target, breadcrumbs, matches };
}

async function search(query) {
  const { pages, index } = await preload();
  const words = queryWords(query);
  const terms = words.flatMap(word => word.terms);
  const results = index.search(query, {
    tokenize: () => terms, combineWith: "AND", boost: { title: 3 },
    prefix: (_, i) => i === terms.length - 1 && words.at(-1)?.prefix,
    filter: result => !scope || pages[result.id].section === scope,
  });
  return results.slice(0, 30).map(({ id }) => pageResult(pages[id], id, query));
}
window.hextraSearch = { preload, search };

// FIND-01 搜索页和 Hextra 弹窗只载入一份站内索引。输入变化后不呈现旧结果。
const queryBox = document.querySelector("#query");
const hits = document.querySelector("#search-hits");
function resultRow(page) {
  const item = document.createElement("div");
  const link = document.createElement("a");
  const match = page.matches[0];
  link.href = match?.route || page.route;
  link.textContent = [...page.breadcrumbs, page.title].join(" / ");
  if (match && match.title !== page.title) link.textContent += " · " + match.title;
  item.append(link);
  return item;
}

async function showResults() {
  const query = queryBox.value.trim();
  hits.replaceChildren();
  if (!query) return;
  try {
    const results = await search(query);
    if (queryBox.value.trim() !== query) return;
    hits.replaceChildren(...results.map(resultRow));
    if (!results.length) hits.textContent = "没有匹配的公开资料";
  } catch {
    hits.textContent = "搜索暂不可用，请重试或浏览目录。";
  }
}
queryBox?.addEventListener("input", showResults);

const sort = document.querySelector("#bookmark-sort");
for (const stamp of document.querySelectorAll(".sb-card-facts time[datetime]")) {
  stamp.textContent = new Date(stamp.dateTime).toLocaleString("zh-CN");
}
if (sort) {
  const grid = document.querySelector(".sb-bookmarks");
  const cards = [...grid.children].map(node => ({
    node, title: node.querySelector(".sb-bookmark-title").textContent,
    pushedAt: node.dataset.pushed, added: Number(node.dataset.recent),
    stars: node.dataset.stars === undefined ? undefined : Number(node.dataset.stars),
  }));
  sort.addEventListener("change", () => {
    const ordered = cards.slice().sort((a, b) => bookmarkOrder(sort.value, a, b));
    grid.replaceChildren(...ordered.map(item => item.node));
  });
}
dialog.addEventListener("close", () => {
  scope = "";
  input.value = "";
  input.dispatchEvent(new window.Event("input"));
});
document.querySelectorAll("[data-search-open]").forEach(button => {
  button.addEventListener("click", () => {
    scope = button.dataset.section || "";
    closePane();
  });
});

const filter = document.querySelector("#filter");
const folders = [...document.querySelectorAll(".sb-tree details")];
let beforeFilter;
const rows = [...document.querySelectorAll(".sb-tree li")];
filter?.addEventListener("input", () => {
  const query = filter.value.trim().toLowerCase();
  beforeFilter ??= folders.map(folder => folder.open);
  folders.forEach((folder, i) => { folder.open = query ? true : beforeFilter[i]; });
  if (!query) beforeFilter = null;
  // 和桌面一致，命中目录可查看所有后代，命中条目可见完整路径。
  for (const row of rows) row.hidden = Boolean(query);
  if (!query) return;
  for (const row of rows) {
    if (!row.querySelector("a").textContent.toLowerCase().includes(query)) continue;
    for (let item = row; item; item = item.parentElement.closest("li")) item.hidden = false;
    for (const child of row.querySelectorAll("li")) child.hidden = false;
  }
});
document.querySelectorAll("[data-history]").forEach(button => {
  button.addEventListener("click", () => history.go(Number(button.dataset.history)));
});

const outline = document.querySelector("#outline");
const progress = document.querySelector(".sb-progress");
const chapters = [...document.querySelectorAll("#outline nav a")].map(link => ({
  link, heading: document.getElementById(decodeURIComponent(link.hash.slice(1))),
})).filter(row => row.heading);

function markChapter(row) {
  if (!row || row.link.hasAttribute("aria-current")) return;
  outline.querySelector("nav [aria-current]")?.removeAttribute("aria-current");
  row.link.setAttribute("aria-current", "location");
  const area = outline.getBoundingClientRect();
  const position = row.link.getBoundingClientRect();
  if (position.top < area.top || position.bottom > area.bottom) outline.scrollTop += position.top - area.top - area.height / 2;
}

function updateReading() {
  const range = document.documentElement.scrollHeight - window.innerHeight;
  if (progress) progress.value = range > 0 ? window.scrollY / range : 1;
  // 第一个标题尚在首屏下方时，仍标记第一节。
  markChapter(chapters.findLast((row, i) => i === 0 || row.heading.getBoundingClientRect().top <= 80));
}

if (chapters.length || progress) {
  updateReading();
  window.addEventListener("scroll", updateReading, { passive: true });
  window.addEventListener("resize", updateReading);
  window.addEventListener("load", updateReading);
  window.addEventListener("hashchange", () => markChapter(chapters.find(row => row.heading.matches(":target"))));
}

// 静态 HTML 按顺序保留三个区块。启用脚本后，刷新和前进后退均跟随原生锚点。
const tabs = [...document.querySelectorAll(".sb-skill-tabs a")];
function showResourcePanel() {
  const active = document.getElementById(window.location.hash.slice(1))?.closest(".sb-skill-panel");
  for (const tab of tabs) {
    const panel = document.getElementById(tab.hash.slice(1));
    panel.hidden = active ? active !== panel : tab !== tabs[0];
    if (panel.hidden) tab.removeAttribute("aria-current");
    else tab.setAttribute("aria-current", "page");
  }
}
if (tabs.length) {
  window.addEventListener("hashchange", showResourcePanel);
  showResourcePanel();
}

const shade = document.querySelector(".sb-shade");
let opener;
function closePane() {
  if (!opener) return;
  document.getElementById(opener.getAttribute("aria-controls")).classList.remove("sb-open");
  opener.setAttribute("aria-expanded", "false");
  shade.hidden = true;
  opener.focus();
  opener = undefined;
}
document.querySelectorAll(".sb-bar [aria-expanded]").forEach(button => {
  button.addEventListener("click", () => {
    const same = opener === button;
    closePane();
    if (same) return;
    opener = button;
    const pane = document.getElementById(button.getAttribute("aria-controls"));
    pane.classList.add("sb-open");
    shade.hidden = false;
    button.setAttribute("aria-expanded", "true");
    pane.tabIndex = -1;
    pane.focus();
  });
});
document.addEventListener("click", event => {
  if (event.target === shade || event.target.closest(".sb-pane a")) closePane();
});
document.addEventListener("keydown", event => {
  if (event.key === "Escape") closePane();
  // 上游视 button 为编辑控件。本库搜索关闭、焦点回到按钮后仍能用全局快捷键。
  if (!dialog.open && event.target.tagName === "BUTTON" && event.key === "k" && (event.ctrlKey || event.metaKey)) {
    event.preventDefault();
    document.querySelector(".sb-bar [data-search-open]").click();
  }
});
for (const width of [899, 1249]) matchMedia(`(max-width: ${width}px)`).addEventListener("change", closePane);
