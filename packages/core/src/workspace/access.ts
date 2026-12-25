import { randomBytes, randomUUID } from "node:crypto";
import { readFile, rm } from "node:fs/promises";
import path from "node:path";
import { z } from "zod";
import { AppError } from "../contract/errors.ts";
import { mcpInputs, mcpTools, storedMcpRights, type McpRights, type McpView } from "../contract/mcp.ts";
import { silentLogger } from "../logger.ts";
import { credential } from "../util/credential.ts";
import { isErrno, writeFileAtomic } from "../util/fsx.ts";
import { sha256Hex } from "../util/hash.ts";
import { VaultLock } from "../util/vaultLock.ts";
import { mcpGovernance, mcpMarker } from "../vault/captureRecords.ts";
import { inspectFormat } from "../vault/format.ts";
import type { VaultSession } from "../vault/session.ts";
import { WorkspaceFiles } from "../vault/workspace.ts";

const registration = z.object({ id: z.hash("sha256"), rights: storedMcpRights, revision: z.uuid() }).strict();
const policy = z.object({ sourceId: z.uuid(), clients: z.array(registration) }).strict();
const turn = z.object({
  sourceId: z.string(), root: z.string(), purpose: z.literal("assistant"), subject: z.string().min(1), expires: z.number(),
}).strict();
const deny: McpRights = { name: "", read: [], write: false, includePrivate: false, publish: false, capture: false };
type Policy = z.infer<typeof policy>;
type Item = z.infer<typeof registration>;
type Command<Name extends keyof typeof mcpInputs> = z.infer<typeof mcpInputs[Name]>;
interface Host { dataDir: string; root(): string; binding(): string; external: boolean; session: VaultSession }
interface Request { token?: string; readOnly: boolean }
type Basis = { sourceId: string; binding: string; root: string };
const nonce = () => randomBytes(32).toString("hex");
const clientId = (sourceId: string, token: string) => sha256Hex(JSON.stringify([sourceId, token]));

function refuse(message = "授权已变化，请在 MCP 服务中重新核实"): never {
  throw new AppError("bad_request", message);
}

async function stored<T>(file: string, schema: z.ZodType<T>): Promise<T | undefined> {
  try {
    return schema.parse(JSON.parse(await readFile(file, "utf8")));
  } catch (error) {
    if (isErrno(error, "ENOENT")) return;
    refuse("本机 MCP 授权记录无法核实，请检查登记");
  }
}

async function basis(host: Host): Promise<Basis> {
  const binding = host.binding();
  const root = host.root();
  const format = await inspectFormat(root);
  if (format.problem) refuse("无法核实资料源，请先检查资料仓库");
  return { binding, root, sourceId: format.sourceId ?? "" };
}

function matches(a: Basis, input: Pick<Basis, "sourceId" | "binding">) {
  return a.binding === input.binding && a.sourceId === input.sourceId;
}

function findClient(record: Policy, id: string) {
  const client = record.clients.find(item => item.id === id);
  if (!client) refuse();
  return client;
}

function grant(current: Basis, rights: McpRights, opts: Request, client?: Item) {
  const effective = opts.readOnly
    ? { ...rights, write: false, capture: false, publish: false, read: rights.read.filter(type => type === "article") }
    : rights;
  return {
    ...effective, registrationId: client?.id ?? "", sourceId: current.sourceId,
    tools: mcpTools(effective, opts.readOnly, !!client), revision: client?.revision ?? "",
  };
}

function notes(current: Basis, request: Request, includePrivate: boolean) {
  const write = !request.readOnly;
  return grant(current, { ...deny, read: ["article"], includePrivate, write, publish: write }, request);
}

/** MCP-01 授权只在本机保存。传给客户端的凭据只返回一次，登记库只存摘要。 */
export class McpAccess {
  private readonly host: Host;
  private readonly lock: VaultLock;
  private readonly dir: string;
  private readonly leases = new Set<() => Promise<void>>();

  constructor(host: Host) {
    this.host = host;
    this.dir = path.join(host.dataDir, "mcp");
    this.lock = new VaultLock(path.join(this.dir, "clients"), silentLogger);
  }

  private file(id: string) {
    return path.join(this.dir, id + ".json");
  }

  private ticket(digest: string) {
    return path.join(this.dir, "turns", digest + ".json");
  }

  private async read(current: Basis): Promise<Policy | undefined> {
    if (!current.sourceId) return;
    const files = new WorkspaceFiles(current.root, () => {});
    const marker = await files.json(mcpMarker, mcpGovernance);
    const value = await stored(this.file(current.sourceId), policy);
    if (!value && !marker) return;
    if (marker?.sourceId !== current.sourceId) refuse("授权治理标记缺失或与资料源不符");
    if (value && value.sourceId !== current.sourceId) refuse();
    return value ?? { sourceId: current.sourceId, clients: [] };
  }

  private async edit<T>(input: Pick<Basis, "sourceId" | "binding">, modify: (value: Policy) => T) {
    if (this.host.external) refuse();
    return this.lock.strict(async held => {
      const current = await basis(this.host);
      if (!matches(current, input)) refuse();
      const value = await this.read(current);
      if (!value) refuse();
      const result = modify(value);
      if (!matches(await basis(this.host), current)) refuse();
      held();
      await writeFileAtomic(this.file(current.sourceId), JSON.stringify(value));
      return result;
    });
  }

  private async access(current: Basis, request: Request) {
    const record = await this.read(current);
    if (request.token === undefined) {
      if (!record) return notes(current, request, !request.readOnly);
      return grant(current, deny, request);
    }
    const id = clientId(current.sourceId, request.token);
    const client = record?.clients.find(item => item.id === id);
    if (client) return grant(current, client.rights, request, client);
    const lease = request.readOnly && await stored(this.ticket(sha256Hex(request.token)), turn);
    if (lease && matchesTurn(lease, current)) return notes(current, request, true);
    return grant(current, deny, request);
  }

  connect(request: Request) {
    const start = basis(this.host).catch(() => null);
    const scope = async () => {
      const first = await start;
      const current = await basis(this.host);
      return first && matches(first, current) ? this.access(current, request) : grant(current, deny, request);
    };
    return async () => {
      const auth = await scope();
      return {
        ...auth,
        async verify() {
          if (!auth.tools.length || JSON.stringify(auth) !== JSON.stringify(await scope())) refuse();
        },
      };
    };
  }

  turn = async (root: string, subject: string, signal: AbortSignal) => {
    const initial = await basis(this.host);
    if (this.host.external || initial.root !== root || signal.aborted) refuse();
    const token = nonce();
    const location = this.ticket(sha256Hex(token));
    const lease = turn.parse({ sourceId: initial.sourceId, root, subject, purpose: "assistant", expires: Date.now() + 15 * 60_000 });
    await writeFileAtomic(location, JSON.stringify(lease));
    const close = async () => {
      signal.removeEventListener("abort", abort);
      this.leases.delete(close);
      await rm(location, { force: true });
    };
    const abort = () => { void close().catch(() => undefined); };
    signal.addEventListener("abort", abort, { once: true });
    this.leases.add(close);
    if (signal.aborted || initial.binding !== this.host.binding()) {
      await close();
      refuse();
    }
    return { env: { SOLOBASE_MCP_TOKEN: token }, close };
  };

  checkOutput(value: string) {
    if (credential(value)) refuse("结果含疑似凭据，已阻止返回，请在桌面端核实原件");
  }

  async close() {
    await Promise.all([...this.leases].map(close => close()));
  }

  async view(): Promise<McpView> {
    if (this.host.external) refuse();
    const current = await basis(this.host);
    const record = await this.read(current);
    const clients = record?.clients.map(({ id, rights }) => ({ id, rights, tools: mcpTools(rights) })) ?? [];
    return { ...current, managed: !!record, clients };
  }

  async migrate(input: Command<"mcp.migrate">) {
    if (this.host.external) refuse();
    const command = mcpInputs["mcp.migrate"].parse(input);
    await this.host.session.managed(this.host.root(), async files => {
      const current = await basis(this.host);
      if (!matches(current, command) || await this.read(current)) refuse();
      await files.create(mcpMarker, JSON.stringify({ version: 1, sourceId: current.sourceId }));
    });
  }

  async register(input: Command<"mcp.register">) {
    const command = mcpInputs["mcp.register"].parse(input);
    return this.edit(command, record => {
      const token = command.originalToken ?? nonce();
      const id = clientId(command.sourceId, token);
      if (record.clients.some(item => item.id === id)) refuse("本机已登记这份凭据，请直接调整权限");
      record.clients.push({ id, rights: command.rights, revision: randomUUID() });
      return { id, token, root: this.host.root() };
    });
  }

  async change(input: Command<"mcp.change">) {
    const command = mcpInputs["mcp.change"].parse(input);
    await this.edit(command, record => {
      const item = findClient(record, command.id);
      item.rights = command.rights;
      item.revision = randomUUID();
    });
  }

  async revoke(input: Command<"mcp.revoke">) {
    const command = mcpInputs["mcp.revoke"].parse(input);
    await this.edit(command, record => {
      findClient(record, command.id);
      record.clients = record.clients.filter(item => item.id !== command.id);
    });
  }

}

function matchesTurn(lease: z.infer<typeof turn>, current: Basis) {
  return lease.sourceId === current.sourceId && lease.root === current.root && lease.expires > Date.now();
}

export function createMcpAccess(host: Host) {
  return new McpAccess(host);
}

export type McpScope = Awaited<ReturnType<ReturnType<McpAccess["connect"]>>>;
