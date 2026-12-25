import path from "node:path";
import type { ResourceDetail } from "../../contract/library.ts";
import type { RunFile } from "../../contract/runs.ts";
import { nativeFiles } from "../../contract/workspace.ts";
import { credential } from "../../util/credential.ts";

const interpreters = new Map(Object.entries({
  ".py": "Python", ".sh": "Shell", ".ps1": "PowerShell", ".js": "Node.js",
  ".mjs": "Node.js", ".cmd": "cmd", ".bat": "cmd", ".rb": "Ruby",
}));

function fileKind(ext: string) {
  if (interpreters.has(ext)) return "脚本";
  if ([".zip", ".tar", ".gz", ".7z", ".rar", ".tgz", ".xz"].includes(ext)) return "压缩包";
  if ([".msi", ".pkg", ".dmg", ".deb", ".rpm"].includes(ext)) return "安装包";
  return "程序或文件";
}

/** 原件已由 readPackage 逐项核对。没有受控执行或解压环境时只给定位信息。 */
export function toolFiles(item: ResourceDetail): RunFile[] {
  if (item.type !== "tool") return [];
  const tool = item.draft!.tool!;
  if (tool.kind !== "file") return [];
  return item.files.filter(f => !nativeFiles.tool.includes(f.path)).map(file => {
    const ext = path.extname(file.path).toLowerCase();
    const kind = fileKind(ext);
    return {
      ...file, platform: tool.platform, version: tool.version, parameters: tool.usage,
      kind, interpreter: interpreters.get(ext) || "",
      target: kind === "压缩包" ? "未授权解压目标" : "",
      conflict: kind === "压缩包" ? "未解压，不写入或覆盖文件" : "",
    };
  });
}

export function website(item: ResourceDetail) {
  const tool = item.draft!.tool!;
  if (tool.kind !== "url" || credential(tool.url)) return;
  const url = URL.parse(tool.url);
  if (url && /^https?:$/.test(url.protocol) && !url.username && !url.password) return tool.url;
}
