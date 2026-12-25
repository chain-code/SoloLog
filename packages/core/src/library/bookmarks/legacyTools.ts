import type { ToolFields } from "../../contract/resources.ts";

type LegacyTool = Pick<ToolFields, "purpose" | "usage" | "output"> & { title: string; folder: string; url?: string };

// RES-01 旧页里多项标题都是「在线思维导图」。按原项目或网址匹配确认稿中的 20 项工具。
export const legacyTools = new Map<string, LegacyTool>([
  ["plait-board/drawnix", {
    title:"Drawnix", folder:"设计绘图/白板与图表", url:"https://drawnix.com/",
    purpose:"在线绘制思维导图、流程图和手绘草图，适合整理想法或梳理业务流程。",
    usage:"选择白板或思维导图，添加主题，再拖动分支调整层级。", output:"可继续编辑的白板与导出的图片。",
  }],
  ["www.processon.com", {
    title:"ProcessOn", folder:"设计绘图/白板与图表",
    purpose:"在线创建流程图、思维导图和架构图。",
    usage:"选择合适的图表类型，从空白画布或模板开始。", output:"在线图表和可分享的文档。",
  }],
  ["excalidraw.com", {
    title:"Excalidraw", folder:"设计绘图/白板与图表",
    purpose:"用手绘风格的草图快速描述想法与逻辑。",
    usage:"选择图形工具，拖动画布上的元素，再用箭头连接。", output:"草图文件或导出的图片。",
  }],
  ["lmbtfy.cn", {
    title:"图标素材", folder:"设计绘图/图标与模板",
    purpose:"原工具分组中的图标网站。",
    usage:"在站点中查找需要的图标。", output:"适用的图标或图标链接。",
  }],
  ["fontawesome.com", {
    title:"Font Awesome", folder:"设计绘图/图标与模板",
    purpose:"浏览适合博客和网站的图标。",
    usage:"按用途查找图标，查看图标名及用法。", output:"图标名称和使用示例。",
  }],
  ["sc.chinaz.com", {
    title:"前端网页模板", folder:"设计绘图/图标与模板",
    purpose:"查找可参考的前端页面样式和网页模板。",
    usage:"在模板列表中按主题浏览。", output:"网页设计参考和模板链接。",
  }],
  ["microsoft/markitdown", {
    title:"MarkItDown", folder:"文档处理/格式转换",
    purpose:"把 Office 文档、PDF 等资料转换为 Markdown。",
    usage:"在原项目中查看安装说明，选择要转换的文档。", output:"Markdown 文档。",
  }],
  ["www.cleverpdf.com", {
    title:"CleverPDF", folder:"文档处理/格式转换",
    purpose:"在线转换 PDF 文件与其他文档格式。",
    usage:"选择需要的转换类型，按网站提示操作。", output:"转换后的文档。",
  }],
  ["srbhr/resume-matcher", {
    title:"Resume Matcher", folder:"文档处理/写作",
    purpose:"对照岗位介绍梳理简历，检查需要补充的内容。",
    usage:"在项目说明中查看使用条件与输入格式。", output:"内容匹配结果和修改建议。",
  }],
  ["www.bejson.com/convert/filesize/", {
    title:"文件大小换算", folder:"开发工具/在线换算",
    purpose:"换算字节、KB、MB、GB 等文件大小单位。",
    usage:"输入已知的文件大小与单位。", output:"换算后的数值。",
  }],
  ["www.bejson.com/json/format/", {
    title:"JSON 格式化", folder:"开发工具/在线换算",
    purpose:"将 JSON 整理成便于阅读的结构。",
    usage:"在网站里粘贴示例内容，选择格式化。", output:"整理缩进后的 JSON。",
  }],
  ["gpac.github.io", {
    title:"MP4Box.js", folder:"开发工具/文件解析",
    purpose:"查看 MP4 文件的封装结构。",
    usage:"选择一个示例视频文件，展开节点查看信息。", output:"视频容器结构与媒体信息。",
  }],
  ["beekeeper-studio/beekeeper-studio", {
    title:"Beekeeper Studio", folder:"开发工具/数据库",
    purpose:"管理数据库连接、浏览表和编写 SQL。",
    usage:"到项目主页查看支持的平台和安装方式。", output:"数据库浏览与查询结果。",
  }],
  ["asyncfuncai/deepwiki-open", {
    title:"DeepWiki Open", folder:"开发工具/代码阅读",
    purpose:"从仓库代码生成便于阅读的项目说明。",
    usage:"查看项目说明，按其支持的方式选择仓库。", output:"项目结构说明与文档。",
  }],
  ["programming-idioms.org", {
    title:"Go 与 Python 速查表", folder:"开发工具/代码阅读",
    purpose:"按编程任务比较 Go 和 Python 的写法。",
    usage:"搜索想查的操作，对照两种语言。", output:"代码写法参考。",
  }],
  ["namazso/openhashtab", {
    title:"OpenHashTab", folder:"系统工具/Windows",
    purpose:"在文件属性中查看和核对文件校验值。",
    usage:"从原项目的发行页选择适用版本。", output:"文件校验结果。",
  }],
  ["tw93/mole", {
    title:"Mole", folder:"系统工具/macOS",
    purpose:"用于 macOS 的系统清理与维护。",
    usage:"在项目主页了解功能、安装步骤与使用说明。", output:"系统维护信息。",
  }],
  ["yeongpin/cursor-free-vip", {
    title:"cursor-free-vip", folder:"开发工具/编辑器",
    purpose:"原收藏页工具分组中的 Cursor 相关项目。",
    usage:"查看原项目说明。", output:"项目文档。",
  }],
  ["www.neatdownloadmanager.com", {
    title:"Neat Download Manager", folder:"系统工具/下载管理",
    purpose:"桌面下载管理工具的官网。",
    usage:"按操作系统查找合适的版本。", output:"软件发行页面。",
  }],
  ["duomoyu.com", {
    title:"多摸鱼", folder:"信息整理/资讯聚合",
    purpose:"查看不同来源的热点资讯。",
    usage:"选择感兴趣的来源浏览。", output:"资讯列表。",
  }],
]);
