// RES-06 使用全新目录输出。只生成内容副本，不改源库或发布。
import { copyArticles } from "../packages/core/src/vault/hugoArticle.ts";

const [source,destination] = process.argv.slice(2);
if (!source || !destination) throw new Error("请指定原资料目录和不存在的独立输出目录");
const {articles,assets,changed} = await copyArticles(source,destination);
console.log(`已核对 ${articles} 份 Markdown，统一 ${changed} 份文章头，保留 ${assets} 份附件`);
