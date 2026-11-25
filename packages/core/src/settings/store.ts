import { promises as fs } from "node:fs";
import path from "node:path";
import { type Settings, settingsSchema } from "../contract/settings.ts";
import type { Logger } from "../logger.ts";
import { isErrno, writeFileAtomic } from "../util/fsx.ts";
import { isPlainObject } from "../util/text.ts";

/** settings.json 的读写（docs/architecture.md 2.4 节）。只有主进程写；MCP 只读。 */
export class SettingsStore {
  readonly file: string;
  #value: Settings;

  private constructor(file: string, value: Settings) {
    this.file = file;
    this.#value = value;
  }

  /** readOnly：只读（MCP，M-1）——文件坏了不另存备份，只记日志 */
  static async load(dataDir: string, logger: Logger, options: { readOnly?: boolean } = {}): Promise<SettingsStore> {
    const file = path.join(dataDir, "settings.json");
    let text: string | null = null;
    try {
      text = await fs.readFile(file, "utf8");
    } catch (error) {
      if (!isErrno(error, "ENOENT")) {
        throw error;
      }
    }
    let raw: unknown = {};
    if (text !== null) {
      try {
        raw = JSON.parse(text);
      } catch {
        if (options.readOnly) {
          logger.warn(`设置文件不是合法的 JSON（${file}），这次用默认设置`);
        } else {
          const backup = path.join(dataDir, `settings.broken-${new Date().toISOString().replace(/[:.]/g, "-")}.json`);
          await fs.copyFile(file, backup);
          logger.warn(`设置文件不是合法的 JSON，已另存为 ${backup}，这次用默认设置`);
        }
      }
    }
    return new SettingsStore(file, settingsSchema.parse(isPlainObject(raw) ? raw : {}));
  }

  get value(): Settings {
    return structuredClone(this.#value);
  }

  async update(patch: Partial<Settings>): Promise<Settings> {
    const next = settingsSchema.parse({ ...this.#value, ...patch });
    await writeFileAtomic(this.file, `${JSON.stringify(next, null, 2)}\n`);
    this.#value = next;
    return structuredClone(next);
  }
}
