import { EventEmitter } from "node:events";
import { unavailableAi } from "./ai/backend.ts";
import { AppError } from "./contract/errors.ts";
import type { ImageBackend } from "./images/service.ts";
import { createWorkspace } from "./library/application/collection.ts";
import { cardActions, projectSuggestion } from "./library/check.ts";
import { repositoryCards } from "./library/bookmarks/service.ts";
import { createLibrary } from "./library/application/service.ts";
import { createCaptures } from "./library/intake/capture.ts";
import { installationAccess } from "./library/installation.ts";
import { createInstall } from "./install/service.ts";
import { createRuns } from "./runs/service.ts";
import { createRunResources } from "./composition/execution.ts";
import { createStepJobs } from "./jobs/steps.ts";
import { createProjects } from "./projects/service.ts";
import { originalCatalog } from "./library/project.ts";
import { installedOrigins } from "./install/origins.ts";
import { withInventory } from "./projects/inventory.ts";
import { createAssets } from "./library/authorized.ts";
import { History } from "./library/history/service.ts";
import { JobRunner } from "./jobs/runner.ts";
import { consoleLogger } from "./logger.ts";
import { noPlatform } from "./platform.ts";
import { createPublication } from "./publish/service.ts";
import { createMemory } from "./memory/index.ts";
import { projectRegistry } from "./settings/projects.ts";
import { IMAGE_HOST_SECRET, SecretStore } from "./settings/secrets.ts";
import { StateStore } from "./settings/state.ts";
import { SettingsStore } from "./settings/store.ts";
import { createMcpAccess } from "./workspace/access.ts";
import { createMcpNotes } from "./workspace/notes.ts";
import { readGuide } from "./vault/guide.ts";
import { normalizeRelPath } from "./vault/paths.ts";
import type { Core, CoreOptions, CoreEvents } from "./composition/api.ts";
import { createBinding } from "./workspace/binding.ts";
import { createPreferences } from "./workspace/preferences.ts";
import { createArticles } from "./library/application/articles.ts";
import { delivery } from "./composition/delivery.ts";
import { assistant } from "./composition/assistant.ts";
export type { Core, CoreOptions, CoreEvents, CoreMode } from "./composition/api.ts";
export type { SettingsPatch } from "./workspace/preferences.ts";

const NO_IMAGES = "这里不能传图（只有应用里能传）";

/** 没有注入图床时（MCP，3.7 节）：传图、导入报 not_configured，测试说明原因 */
function unavailableImages(): ImageBackend {
  const fail = async (): Promise<never> => {
    throw new AppError("not_configured", NO_IMAGES);
  };
  return { upload: fail, test: async () => ({ ok: false, message: NO_IMAGES }), importPicgo: fail };
}

/** 装配 core（docs/architecture.md 1.3 节）。应用的主进程和 MCP 各调一次。 */
export async function createCore(options: CoreOptions): Promise<Core> {
  const logger = options.logger ?? consoleLogger;
  const platform = options.platform ?? noPlatform;
  const settings = await SettingsStore.load(options.dataDir, logger, { readOnly: options.mode === "mcp" });
  const states = new StateStore(options.dataDir);
  const events = new EventEmitter<CoreEvents>();
  const runner = new JobRunner({
    onState: (state) => events.emit("job.state", state),
    onLog: (event) => events.emit("job.log", event),
  });
  function resetPlans() {
    projects.reset();
    install.reset();
    publish.reset();
    runs.reset();
  }
  const binding = createBinding(options,settings,logger,platform,
    status => events.emit("index.progress",status),
    event => events.emit("vault.changed",event),
    async () => {
      resetPlans();
      await mcp.close();
    });
  const { session, access, requireVault, requireVaultPath, context, invalidateTree, vaultStatus,
    cachedTree, treeOf } = binding;
  const workspace = createWorkspace(access, session.current, invalidateTree);
  const publish = createPublication({access,settings:()=>settings.value,dataDir:options.dataDir,themePath:options.themePath});
  const versions = new History();
  const registry = projectRegistry(options.dataDir, () => settings.value, requireVault);
  const memory=createMemory({
    dataDir:options.dataDir, projects: { list: registry.list, project: registry.project }, cipher:options.mode==="mcp"?undefined:options.cipher,
    repositories:()=>[settings.value.vaultUrl,settings.value.deployRepoUrl],
    emit:event=>events.emit("memory.event",event),
  });
  const captures = createCaptures(session, requireVault);
  const projects = withInventory(createProjects({
    registry, settings: () => settings.value, binding: session.current,
    aiStatus: () => ai.status(), model: options.projectModel, captures, emit: event => events.emit("projects.event", event),
  }),session.current,originalCatalog(access,versions),installedOrigins(options.dataDir),
  projectSuggestion(session.current,()=>settings.value.ai,()=>ai.status(),options.projectModel));
  const install = createInstall({
    dataDir: options.dataDir,
    projects: { project:id=>projects.project(id), unbind:id=>projects.unbind(id) },
    access: installationAccess(access), binding: session.current, probe: options.installProbe,
  });
  const cards = repositoryCards(options.github,options.githubEndpoint);
  const library = {
    ...createLibrary(access, {cards}, context, versions, install.installed, publish.published,
      binding.relationVersion),
    ...cardActions(access,session.current,cards,()=>settings.value.ai,()=>ai.status(),options.projectModel),
  };
  const assets = createAssets(session, requireVault);
  const mcp = createMcpAccess({ session, dataDir: options.dataDir, root: requireVaultPath, binding: session.current, external: options.mode === "mcp" });
  const { vault, readArticle, writeArticle, mcpWrites } = createArticles(binding,versions);
  const runs = createRuns({
    ...createRunResources({
      access,
      workspace: { save:input=>workspace.save(input), draft:input=>workspace.draft(input) },
      write:writeArticle, show:options.showOriginal, openWebsite:options.openWebsite,
    }),
    dataDir: options.dataDir, binding:session.current, settings: () => ({ai:settings.value.ai}),
    jobs:createStepJobs(), model:options.projectModel,
    emit:event => events.emit("runs.event",event),
  });
  const ai = (options.ai ?? unavailableAi)({
    mcpTurn: mcp.turn,
    dataDir: options.dataDir,
    logger,
    settings: () => settings.value,
    vaultRoot: requireVault,
    // 一次 AI 操作开始时定下的仓库：中途换了仓库照样读原来的（7.1 节）
    readDoc: readArticle,
    materials: {
      current:session.current,
      library: {
        list:input=>library.list(input),
        detail:input=>library.detail(input),
        update:input=>library.update(input),
      },
      draft:input => workspace.draft(input),
      read: async docPath => readArticle(await requireVault(),docPath),
      write: writeArticle,
    },
    guide: readGuide,
    tree: treeOf,
    emit: (event) => events.emit("ai.event", event),
  });

  /** 密钥（X-5）：加解密由装配方给（应用是 safeStorage）；MCP 不给，读不了也存不了 */
  const secretStore = new SecretStore(options.dataDir, options.cipher, logger);
  if (options.mode !== "mcp") {
    await secretStore.prune([IMAGE_HOST_SECRET]).catch((error: unknown) => logger.warn("清理不用的密钥失败", error));
  }
  /** 图床（3.7 节）：只有应用注入；MCP 里传图、测试、导入都报 not_configured，单文件里也没有 ali-oss */
  const images = options.images?.({ logger, settings: () => settings.value, secrets: secretStore }) ?? unavailableImages();

  await binding.start();

  return {
    publish,
    mcp,
    memory,
    mcpNotes: createMcpNotes(requireVault, async refresh => (await cachedTree(!!refresh)).nodes, mcpWrites, readArticle),
    workspace,
    library,
    projects,
    install,
    runs,
    assets,
    events,
    settings: createPreferences(options,settings,ai,vaultStatus,binding.rebind,()=>publish.reset()),
    vault,
    images: {
      upload: (bytes, type) => images.upload(bytes, type),
      test: (config) => images.test(config),
      importPicgo: () => images.importPicgo(),
    },
    secrets: {
      async status() {
        return { filled: (await secretStore.get(IMAGE_HOST_SECRET)) !== null, unavailable: secretStore.unavailableReason() };
      },
      set: (value) => secretStore.set(IMAGE_HOST_SECRET, value),
      clear: () => secretStore.clear(IMAGE_HOST_SECRET),
    },
    state: {
      async get() {
        return states.get(await requireVault());
      },
      async opened(docPath) {
        const vaultPath = await requireVault();
        return states.opened(vaultPath, normalizeRelPath(docPath));
      },
    },
    ...delivery(runner,settings,session,publish,requireVaultPath,logger),
    search: binding.search,
    ai: assistant(ai),
    async close() {
      binding.invalidateBinding();
      resetPlans();
      // 停掉进行中的 AI 生成（等它们存好已经生成的部分）、取消任务（可能要等写 .git/index 的步骤跑完）、
      // 关索引（可能要写缓存）同时做，都在退出的期限里
      await Promise.all([
        ai.close(),
        memory.close(),
        mcp.close(),
        runner.cancelAll(),
        binding.close(),
      ]);
    },
  };
}
