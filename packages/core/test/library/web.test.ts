import { Readable } from "node:stream";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { readWeb } from "../../src/library/web.ts";

const calls = vi.hoisted(() => ({
  request: vi.fn(),
  lookup: vi.fn(),
  dns: vi.fn(),
}));
vi.mock("node:dns/promises",()=>({lookup:calls.lookup}));
vi.mock("node:https",()=>({get:calls.request}));
vi.mock("node:http",()=>({get:vi.fn(() => { throw new Error("错误协议"); })}));

beforeEach(() => {
  vi.stubGlobal("fetch", calls.dns.mockReset());
  calls.lookup.mockReset().mockResolvedValue({address:"8.8.8.8",family:4});
  calls.request.mockReset();
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

function respond(statusCode:number,location?:string, type:string|null="text/html", body="<title>标题</title>") {
  calls.request.mockImplementationOnce((url,options,done) => {
    const peer = vi.fn();
    options.lookup(url.hostname,{},peer);
    expect(peer).toHaveBeenCalledWith(null,"8.8.8.8",4);
    expect(options.agent).toBe(false);
    const res = Object.assign(Readable.from([Buffer.from(body.slice(0,5)),Buffer.from(body.slice(5))]), {statusCode,headers:{"content-type":type,location}});
    done(res);
    return res;
  });
}

const url = "https://example.org/book";
it("RES-07 逐跳检查地址，刷新不取正文",async () => {
  respond(300,"/index");
  respond(200);
  expect(await readWeb(url)).toEqual({title:"标题",description:""});
  expect(calls.request.mock.calls[1][0].pathname).toBe("/index");
  respond(200);
  expect((await readWeb(url,true)).title).toBe("");
  respond(200,undefined,null);
  expect((await readWeb(url)).title).toBe("");
  respond(200,undefined,"application/pdf");
  expect((await readWeb(url)).title).toBe("");
  respond(200,undefined,"text/html"," ".repeat(65535)+"<title>正文</title>");
  expect((await readWeb(url)).title).toBe("");
  expect(calls.dns).not.toHaveBeenCalled();
});
it("WS-06 只访问公开网址，重定向到内网、危险协议、无权限或重定向过多都报告失败",async () => {
  calls.lookup.mockResolvedValueOnce({address:"8.8.8.8",family:4}).mockResolvedValueOnce({address:"10.0.0.1",family:4});
  respond(301,"http://internal.example.org/");
  await expect(readWeb(url)).rejects.toThrow(/无法访问/);
  expect(calls.request).toHaveBeenCalledTimes(1);
  for (const target of ["https://user@x","https://:password@x","file:///text"]) await expect(readWeb(target)).rejects.toThrow(/无法访问/);
  for (const code of [199,300,400,403]) {
    respond(code,code===300?undefined:"/");
    await expect(readWeb(url)).rejects.toThrow(/无法访问/);
  }
  for (let i=0;i<4;i++) respond(302,"/same");
  await expect(readWeb(url)).rejects.toThrow(/无法访问/);
  expect(calls.request).toHaveBeenCalledTimes(9);
});

const fake = {address:"198.18.0.5",family:4};
function answer(ip:string) {
  return Response.json({Status:0,TC:false,Answer:[{type:5,data:"other.example.org."},{type:1,data:ip}]});
}

it("RES-07 RES-01 仅虚拟地址复核域名，标题读取与刷新均固定真实地址",async () => {
  calls.lookup.mockResolvedValue(fake);
  for (const probe of [false,true]) {
    calls.dns.mockResolvedValueOnce(answer("8.8.8.8"));
    respond(200);
    const page=await readWeb(url+"?token=hidden#private",probe);
    expect(page.title).toBe(probe ? "" : "标题");
  }
  expect(calls.dns).toHaveBeenCalledTimes(2);
  for (const [target,options] of calls.dns.mock.calls) {
    expect(String(target)).toBe("https://cloudflare-dns.com/dns-query?name=example.org&type=A");
    expect(options).toMatchObject({headers:{accept:"application/dns-json"},redirect:"error",credentials:"omit"});
  }
  expect(calls.request.mock.calls[0][0].hostname).toBe("example.org");
  expect(calls.request.mock.calls[0][1].signal).toBe(calls.dns.mock.calls[0][1].signal);
});

it("X-6 直输保留地址、本地名称和普通私网解析不触发加密复核",async () => {
  calls.lookup.mockResolvedValueOnce({address:"192.168.0.8",family:4}).mockResolvedValue(fake);
  await expect(readWeb(url)).rejects.toThrow(/公开/);
  for (const host of ["198.18.0.1","198.19.255.255","[::1]","localhost","printer","x.local.","a.lan","test.internal","a.home.arpa","a.localhost","a.invalid","a.test","a.localdomain","a.onion"]) {
    await expect(readWeb("https://"+host)).rejects.toThrow(/公开/);
  }
  expect(calls.dns).not.toHaveBeenCalled();
  expect(calls.request).not.toHaveBeenCalled();
});

it("X-6 禁止携带凭据，禁止跨协议跳转，公网 IP 无需查询",async () => {
  for (const target of ["https://user@example.org","https://:private@example.org","ftp://example.org/file"]) {
    await expect(readWeb(target)).rejects.toThrow(/无法访问/);
  }
  expect(calls.request).not.toHaveBeenCalled();
  respond(200);
  expect((await readWeb("https://8.8.8.8/")).title).toBe("标题");
  expect(calls.lookup).not.toHaveBeenCalled();
  expect(calls.dns).not.toHaveBeenCalled();
});

it("WS-06 复核服务异常、截断或未给出真实公网 A 记录时不连接",async () => {
  calls.lookup.mockResolvedValue({address:"198.19.255.255",family:4});
  const valid={type:1,data:"8.8.8.8"};
  for(const result of [answer("127.0.0.1"),answer(fake.address),answer("2606:4700:4700::1111"),answer("not-ip"),
    Response.json({Status:0,TC:false,Answer:[]}),
    Response.json({Status:0,TC:false}),Response.json({Status:3,TC:false,Answer:[valid]}),
    Response.json({Status:0,TC:true,Answer:[valid]}),new Response("error",{status:503}),new Response("invalid")]) {
    calls.dns.mockResolvedValueOnce(result);
    await expect(readWeb(url)).rejects.toThrow(/代理/);
  }
  calls.dns.mockRejectedValueOnce(new Error("private"));
  await expect(readWeb(url)).rejects.toThrow(/代理/);
  expect(calls.request).not.toHaveBeenCalled();
});

it("X-6 跳转后重新核对代理答复，拦截内网",async () => {
  calls.lookup.mockResolvedValueOnce(fake).mockResolvedValueOnce(fake);
  calls.dns.mockResolvedValueOnce(answer("8.8.8.8")).mockResolvedValueOnce(answer("169.254.169.254"));
  respond(302,"https://elsewhere.org/path");
  await expect(readWeb(url)).rejects.toThrow(/代理/);
  expect(calls.dns).toHaveBeenCalledTimes(2);
  expect(calls.request).toHaveBeenCalledTimes(1);
});

it("WS-06 超时、网站拒绝与普通网络失败分别提示，不透出网址及底层异常",async () => {
  respond(403);
  await expect(readWeb(url)).rejects.toThrow(/拒绝.*403/);
  calls.lookup.mockRejectedValueOnce(new Error("private"));
  await expect(readWeb(url)).rejects.toThrow(/^无法访问公开网址，请检查地址或网络$/);
  calls.lookup.mockRejectedValueOnce(new TypeError("private",{cause:"offline"}));
  await expect(readWeb(url)).rejects.toThrow(/^无法访问公开网址，请检查地址或网络$/);
  const controller=new AbortController();
  const timer=vi.spyOn(AbortSignal,"timeout").mockReturnValue(controller.signal);
  calls.lookup.mockReturnValueOnce(new Promise(()=>{}));
  const pending=readWeb(url);
  controller.abort();
  await expect(pending).rejects.toThrow(/超时/);
  expect(timer).toHaveBeenCalledWith(10000);
});

it("WS-06 网站和代理复核的连接超时均有明确提示", async () => {
  for (const status of [408,504]) {
    respond(status);
    await expect(readWeb(url)).rejects.toThrow(/超时/);
  }
  calls.lookup.mockRejectedValueOnce(Object.assign(new Error("hidden"),{code:"ETIMEDOUT"}));
  await expect(readWeb(url)).rejects.toThrow(/超时/);
  calls.lookup.mockResolvedValue(fake);
  calls.dns.mockRejectedValueOnce(new TypeError("hidden",{cause:{code:"UND_ERR_CONNECT_TIMEOUT"}}));
  await expect(readWeb(url)).rejects.toThrow(/超时/);
  calls.dns.mockResolvedValueOnce(new Response("",{status:504}));
  await expect(readWeb(url)).rejects.toThrow(/超时/);
});
