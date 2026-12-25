/** RES-09、WEB-01 显示名不受公开路径分隔符及 Hugo 的 index 保留字影响。 */
function segment(value: string) {
  const clean = value.normalize("NFC").replaceAll("/", "-")
    .replace(/[^\p{L}\p{N} _+.-]/gu, ch=>"-u"+ch.codePointAt(0)!.toString(16)+"-")
    .replace(/^[. ]|[. ]$/g,"-");
  return /^_?index$/i.test(clean) ? "_page-"+clean : clean;
}

export function resourceRoute(type:string,folder:string,title:string) {
  return [type+"s", ...folder.split("/").filter(Boolean).map(segment),segment(title)].join("/");
}
