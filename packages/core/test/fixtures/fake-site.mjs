// 受管发布的临时工程。仅从本次输入生成相应文件，真实主题和搜索由 test:site 覆盖。
import { createHash } from "node:crypto";
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { parse } from "smol-toml";

const { baseURL: base } = parse(readFileSync("hugo.toml","utf8"));
const files = readdirSync("content",{recursive:true}).filter(name=>name.endsWith(".md"));
const index = [];
const out = (name,data)=>{
  const file = path.join("public",name);
  mkdirSync(path.dirname(file),{recursive:true});
  writeFileSync(file,data);
};
const command = process.argv[2];
if (command==="config") {
  console.log(JSON.stringify({baseurl:base,theme:["solobase","hextra"],publishdir:"public",contentdir:"content",
    disablekinds:["taxonomy","term","RSS","sitemap","robotsTXT"],security:{exec:{allow:["^$"]},http:{urls:["^$"]}}}));
} else {
  if (command==="list") console.log("path,draft,permalink");
  for (const name of files) {
    const key = name.split(path.sep).join("/");
    const route = key.replace(/(?:^|\/)_index\.md$|\.md$/,"").toLowerCase().replace(/ +/g,"-");
    const url = new URL(route ? route+"/" : "",base);
    if (command==="list") {
      console.log(["content/"+key,false,url.href].join(","));
      continue;
    }
    const text = readFileSync(path.join("content",name),"utf8");
    const meta = text.startsWith("{") ? JSON.parse(text.split("\n",1)[0]) : {};
    const head = '<link rel="canonical" href="'+url.href+'">';
    out(path.join(route,"index.html"),head+text.replaceAll("<","&lt;"));
    for (const alias of meta.aliases ?? []) out(alias.slice(1)+"index.html",head);
    if (!name.endsWith("_index.md")) index.push({route:url.pathname,section:route.split("/")[0],title:meta.title,headings:[]});
  }
  if (command!=="list") {
    const data = JSON.stringify(index);
    out("search."+createHash("sha256").update(data).digest("hex")+".json",data);
    out("404.html","404");
  }
}
