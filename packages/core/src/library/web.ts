import { lookup } from "node:dns/promises";
import { get as http, type IncomingMessage } from "node:http";
import { get as https } from "node:https";
import { BlockList, isIP, isIPv4, isIPv6 } from "node:net";
import { aborted } from "node:util";
import { parse, type DefaultTreeAdapterMap } from "parse5";
import { z } from "zod";
import { AppError, isRequestTimeout } from "../contract/errors.ts";

const blocked = new BlockList();
for (const subnet of ["0.0.0.0/8","10.0.0.0/8","100.64.0.0/10","127.0.0.0/8","169.254.0.0/16","172.16.0.0/12","192.0.0.0/24","192.0.2.0/24","192.88.99.0/24","192.168.0.0/16","198.18.0.0/15","198.51.100.0/24","203.0.113.0/24","224.0.0.0/3"]) {
  const [address, prefix] = subnet.split("/");
  blocked.addSubnet(address, Number(prefix));
}
export function publicAddress(ip:string) {
  if (isIPv4(ip)) return !blocked.check(ip);
  return isIPv6(ip) && /^[23][\da-f]{3}:/i.test(ip) && !/^(?:2001:(?:0*:|db8:)|2002:)/i.test(ip);
}

function children(node?:DefaultTreeAdapterMap["node"]) {
  return node && "childNodes" in node ? node.childNodes : [];
}

function headFields(html:string) {
  const root = children(parse(html)).find(node => node.nodeName === "html");
  const head = children(root).find(node => node.nodeName === "head");
  const values = new Map<string,string>();
  for (const node of children(head)) {
    if (!("tagName" in node)) continue;
    if (node.tagName === "title") values.set("title",node.childNodes.map(n => "value" in n ? n.value : "").join("").trim());
    if (node.tagName === "meta") {
      const attrs = Object.fromEntries(node.attrs.map(a => [a.name,a.value]));
      values.set((attrs.property || attrs.name || "").toLowerCase(),attrs.content);
    }
  }
  return values;
}

export function webMetadata(html:string) {
  const values = headFields(html);
  return {title:values.get("og:title") || values.get("title") || "",description:values.get("og:description") || values.get("description") || ""};
}

const unavailable = (reason="请检查地址或网络") => new AppError("bad_request","无法访问公开网址，"+reason);
const timeout = () => unavailable("连接超时，请稍后重试");
const dnsReply = z.object({
  Status:z.literal(0), TC:z.literal(false),
  Answer:z.array(z.object({type:z.number(),data:z.string()})),
});

/** X-6 仅复核域名，不向解析服务发送完整网址，也不连接虚拟地址。 */
async function verifyProxy(host:string,signal:AbortSignal) {
  try {
    const response=await fetch("https://cloudflare-dns.com/dns-query?name="+host+"&type=A",{
      headers:{accept:"application/dns-json"},credentials:"omit",redirect:"error",signal,
    });
    if (isRequestTimeout(response.status)) throw timeout();
    if (response.ok) {
      const {Answer}=dnsReply.parse(await response.json());
      const record=Answer.find(item=>item.type===1);
      if (record && isIPv4(record.data) && publicAddress(record.data)) return {address:record.data,family:4};
    }
  } catch (error) {
    if (error instanceof AppError || isRequestTimeout(error)) throw error;
  }
  throw unavailable("无法核验代理返回的虚拟地址，请检查代理的 DNS 设置");
}

function publicHost(host:string) {
  return /^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z][a-z0-9-]{1,62}$/.test(host)
    && !/\.(?:localhost|local|localdomain|lan|internal|home|corp|arpa|test|invalid|example|onion)$/.test(host);
}

async function destination(url:URL,signal:AbortSignal) {
  const host=url.hostname.replace(/^\[|\]$|\.$/g,"");
  const family=isIP(host);
  if (family) {
    if (!publicAddress(host)) throw unavailable("仅支持公网地址");
    return {address:host,family};
  }
  if (!publicHost(host)) throw unavailable("仅支持公网域名");
  const result=await Promise.race([lookup(host),aborted(signal,url)]);
  if (!result) throw timeout();
  if (/^198\.(18|19)\./.test(result.address)) return verifyProxy(host,signal);
  if (!publicAddress(result.address)) throw unavailable("域名指向非公网地址");
  return result;
}

/** 地址核验后固定本次连接目标，不复用连接，不携带凭据。每跳重新核验。 */
async function connect(url:URL,signal:AbortSignal) {
  if (!/^https?:$/.test(url.protocol) || url.username || url.password) throw unavailable();
  const {address,family} = await destination(url,signal);
  const get = url.protocol === "https:" ? https : http;
  return new Promise<IncomingMessage>((resolve,reject) => {
    get(url,{signal,agent:false,family,lookup:(_host,_options,done)=>done(null,address,family)},resolve).on("error",reject);
  });
}

async function metadata(response:IncomingMessage, probe:boolean) {
  if (probe || !response.headers["content-type"]?.includes("text/html")) return {title:"",description:""};
  const chunks:Buffer[] = [];
  let available = 65536;
  for await (const chunk of response) {
    const part: Buffer = chunk.subarray(0,available);
    chunks.push(part);
    available -= part.length;
    if (!available) break;
  }
  return webMetadata(Buffer.concat(chunks).toString());
}

function checkStatus(status:number) {
  if (isRequestTimeout(status)) throw timeout();
  if ([401,403,429].includes(status)) throw unavailable(`网站拒绝访问（HTTP ${status}）`);
  if (status>=400) throw unavailable(`网站返回 HTTP ${status}`);
}

async function follow(url:URL,probe:boolean,signal:AbortSignal) {
  for (let hop=0;hop<=3;hop++) {
    const response = await connect(url,signal);
    try {
      const status = response.statusCode;
      if (!status) break;
      if (status>=200 && status<300) return await metadata(response,probe);
      checkStatus(status);
      if (status<300 || !response.headers.location) break;
      url = new URL(response.headers.location,url);
    } finally {
      response.destroy();
    }
  }
  throw unavailable();
}

export async function readWeb(value:string,probe=false) {
  const signal = AbortSignal.timeout(10000);
  try {
    return await follow(new URL(value),probe,signal);
  } catch (error) {
    if (signal.aborted || isRequestTimeout(error)) throw timeout();
    if (error instanceof AppError) throw error;
    throw unavailable();
  }
}
