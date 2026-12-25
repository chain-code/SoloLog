import type { LibraryKey } from "../contract/libraries.ts";

export type PageLinks = ReadonlyMap<string, { aliases?: string[]; relations?: string[]; incoming?:string[] }>;

/** WEB-01 只接受指定栏目的公开地址，入口文件名和相对路径均由适配器生成。 */
export function publicSegments(route: string, library: LibraryKey): string[] {
  const [root, ...parts] = route.split("/");
  const invalid = parts.some((part) => !/^[\p{L}\p{N}_+-][\p{L}\p{N} _.+@&（）、()-]*$/u.test(part) || /^_?index$/i.test(part) || /[ .]$/.test(part));
  if (root !== library || !parts.length || invalid) throw new Error(`无效的公开地址：${route}`);
  return parts;
}

export function addressKey(route: string) {
  return route.normalize("NFC").toLowerCase().replace(/[&（）、()]/g,"").replace(/ +/g, "-");
}

export function pageWriter(files: Record<string, string>) {
  const routes = new Map<string, string>();
  return (route: string, suffix: string, page: { title: string }) => {
    const key = addressKey(route);
    const file = route + suffix;
    const contents = JSON.stringify(page) + "\n";
    if (routes.has(key)) {
      if (suffix === "/_index.md" && routes.get(key) === file && files[file] === contents) return;
      throw new Error(`公开地址重复：${route}`);
    }
    routes.set(key, file);
    files[file] = contents;
  };
}

export function writeGrouped(write: ReturnType<typeof pageWriter>, library: LibraryKey,
  entry: { route: string; folders: readonly string[] }, page: { title: string }) {
  const parts = publicSegments(entry.route, library);
  if (parts.length !== entry.folders.length + 1) throw new Error(`公开目录不匹配：${entry.route}`);
  let parent: string = library;
  for (const [index, title] of entry.folders.entries()) {
    parent += "/" + parts[index];
    write(parent, "/_index.md", { title });
  }
  write(entry.route, ".md", page);
}
