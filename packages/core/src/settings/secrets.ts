import { promises as fs } from "node:fs";
import path from "node:path";
import { AppError } from "../contract/errors.ts";
import type { Logger } from "../logger.ts";
import { silentLogger } from "../logger.ts";
import { writeFileAtomic } from "../util/fsx.ts";
import { isPlainObject } from "../util/text.ts";

/**
 * 操作系统提供的加密（X-5）：应用里是 Electron 的 safeStorage，只有主进程有；MCP 不传（不读密钥），测试传假的。
 */
export interface SecretCipher {
  /** 这台电脑上能不能加密（Linux 没有钥匙串时不能） */
  available(): boolean;
  encrypt(plain: string): Uint8Array;
  decrypt(encrypted: Uint8Array): string;
}

const FILE_NAME = "secrets.json";

/** 现在只有一个密钥：图床的 AccessKey Secret（X-5、C-3）；这是它在 secrets.json 里的名字 */
export const IMAGE_HOST_SECRET = "imageHost.accessKeySecret";

/**
 * 密钥（X-5，docs/architecture.md 3.7 节）：加密后转 base64 存在 <数据目录>/secrets.json，按名字存取。
 * 界面只拿到「填没填」；明文只在主进程里解出来，不进日志。
 */
export class SecretStore {
  readonly #file: string;
  readonly #cipher: SecretCipher | undefined;
  readonly #logger: Logger;
  /** 解不开、已经记过日志的密文（状态常被查：同一个值只记一次） */
  readonly #warned = new Map<string, string>();
  /** 写入排队：同时改两个密钥时后一次在前一次写完之后再读、再写 */
  #queue: Promise<unknown> = Promise.resolve();

  constructor(dataDir: string, cipher: SecretCipher | undefined, logger: Logger = silentLogger) {
    this.#file = path.join(dataDir, FILE_NAME);
    this.#cipher = cipher;
    this.#logger = logger;
  }

  /** 能不能存密钥：没有加密能力时（MCP、Linux 没有钥匙串）不能，给出原因 */
  unavailableReason(): string | null {
    if (!this.#cipher) {
      return "这里不能读写密钥";
    }
    return this.#cipher.available() ? null : "这台电脑上没有可用的系统加密（比如 Linux 没有钥匙串服务），不能保存密钥";
  }

  async #read(): Promise<Record<string, string>> {
    try {
      const parsed: unknown = JSON.parse(await fs.readFile(this.#file, "utf8"));
      if (!isPlainObject(parsed)) {
        return {};
      }
      return Object.fromEntries(Object.entries(parsed).filter((entry): entry is [string, string] => typeof entry[1] === "string"));
    } catch {
      return {};
    }
  }

  #serialize<T>(task: () => Promise<T>): Promise<T> {
    const next = this.#queue.then(task, task);
    this.#queue = next.catch(() => undefined);
    return next;
  }

  /** 解出明文；没填、解不开（换了电脑、钥匙串变了）时是 null，界面提示重新填 */
  async get(name: string): Promise<string | null> {
    const encoded = (await this.#read())[name];
    if (!encoded || !this.#cipher?.available()) {
      return null;
    }
    try {
      return this.#cipher.decrypt(Buffer.from(encoded, "base64"));
    } catch (error) {
      if (this.#warned.get(name) !== encoded) {
        this.#warned.set(name, encoded);
        this.#logger.warn(`密钥解不开（${name}），要重新填`, error);
      }
      return null;
    }
  }

  async set(name: string, value: string): Promise<void> {
    const plain = value.trim();
    if (!plain) {
      throw new AppError("bad_request", "密钥不能为空");
    }
    const reason = this.unavailableReason();
    if (reason || !this.#cipher) {
      throw new AppError("not_configured", reason ?? "不能保存密钥");
    }
    const encoded = Buffer.from(this.#cipher.encrypt(plain)).toString("base64");
    await this.#serialize(async () => {
      const stored = await this.#read();
      await writeFileAtomic(this.#file, `${JSON.stringify({ ...stored, [name]: encoded }, null, 2)}\n`);
    });
  }

  /** 清掉不认识的：以前的版本存过的 AI、向量服务的密钥，现在没有地方用、界面上也清不掉 */
  async prune(known: readonly string[]): Promise<void> {
    await this.#serialize(async () => {
      const stored = await this.#read();
      const kept = Object.fromEntries(Object.entries(stored).filter(([name]) => known.includes(name)));
      if (Object.keys(kept).length < Object.keys(stored).length) {
        await writeFileAtomic(this.#file, `${JSON.stringify(kept, null, 2)}\n`);
      }
    });
  }

  async clear(name: string): Promise<void> {
    await this.#serialize(async () => {
      const stored = await this.#read();
      if (!(name in stored)) {
        return;
      }
      const { [name]: _removed, ...rest } = stored;
      await writeFileAtomic(this.#file, `${JSON.stringify(rest, null, 2)}\n`);
    });
  }
}
