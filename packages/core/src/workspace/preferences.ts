import { type AiBackend } from "../ai/backend.ts";
import { supportsAiOptions } from "../contract/ai.ts";
import type { CommandArgs } from "../contract/commands.ts";
import { AppError } from "../contract/errors.ts";
import type { Settings, SettingsView } from "../contract/settings.ts";
import type { VaultStatus } from "../contract/vault.ts";
import { cloneRepo, inspectRepo } from "../git/git.ts";
import { buildArgs, checkPublication } from "../publish/configuration.ts";
import { SettingsStore } from "../settings/store.ts";
import { checkConnections, checkSource, cloneTarget } from "../settings/vaultCheck.ts";

export type SettingsPatch = CommandArgs<"settings.save">;
export interface Preferences {
  view(): Promise<SettingsView>;
  checkVault(input: CommandArgs<"settings.checkVault">): ReturnType<typeof checkSource>;
  clone(input: CommandArgs<"settings.clone">, signal?: AbortSignal): ReturnType<typeof checkSource>;
  checkSite(input: CommandArgs<"settings.checkSite">): ReturnType<typeof checkPublication>;
  /** 保存设置（C-1～C-4、C-7）：路径不合格时报 bad_request（details.field 指出是哪一项），不保存 */
  save(patch: SettingsPatch): Promise<SettingsView>;
}
/** 其他页随表单带回的旧偏好无需重新选择。只有改动 AI 选项时才核对清单。 */
async function checkAiPreference(before: Settings["ai"], next: Settings["ai"], ai: Pick<AiBackend,"status">) {
  if (next.tool === before.tool && next.model === before.model && next.effort === before.effort) return before;
  if (!supportsAiOptions(next, next.model ? await ai.status() : null)) {
    throw new AppError("bad_request", "模型或思考强度不可用，请在 AI 助手设置中重新选择");
  }
  return next;
}

/** 配置检查通过后再提交，检查与克隆本身不切换当前文库。 */
async function checkPatch(patch: SettingsPatch, settings:SettingsStore, ai:Pick<AiBackend,"status">): Promise<Partial<Settings>> {
  const next = await checkConnections(patch, settings.value, inspectRepo);
  if (patch.buildCommand !== undefined) {
    buildArgs(patch.buildCommand);
    next.buildCommand = patch.buildCommand.trim();
  }
  if (patch.imageHost !== undefined) {
    next.imageHost = patch.imageHost;
  }
  if (patch.vaultName !== undefined) {
    next.vaultName = patch.vaultName;
  }
  if (patch.ai !== undefined) {
    next.ai = await checkAiPreference(settings.value.ai, patch.ai, ai);
  }
  return next;
}

export function createPreferences(options: {mode:string;themePath?:string},
  settings: SettingsStore, ai: Pick<AiBackend,"status">,
  vaultStatus: () => Promise<VaultStatus>, rebind: () => Promise<void>, resetPublication: () => void): Preferences {
  async function view(): Promise<SettingsView> {
    return { settings: settings.value, vault: await vaultStatus() };
  }

  return {
    view,
    checkVault: (input) => checkSource(input, settings.value, inspectRepo),
    async clone(input, signal) {
      if (options.mode === "mcp") throw new AppError("bad_request", "MCP 服务不能克隆资料仓库");
      const { dir, url } = await cloneTarget(input, settings.value);
      await cloneRepo(dir, url, signal);
      return checkSource(input, settings.value, inspectRepo);
    },
    async checkSite(input) {
      if (options.mode === "mcp") throw new AppError("bad_request", "MCP 服务不能检查发布配置");
      return checkPublication(input,settings.value,options.themePath);
    },
    async save(patch) {
      if (options.mode === "mcp") {
        throw new AppError("bad_request", "MCP 服务不能改应用的设置");
      }
      const next = await checkPatch(patch,settings,ai);
      const before = settings.value.vaultPath;
      await settings.update(next);
      resetPublication();
      if (settings.value.vaultPath !== before) {
        await rebind();
      }
      return view();
    },
  };
}
