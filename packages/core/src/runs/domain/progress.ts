import { AppError } from "../../contract/errors.ts";
import type { RunArgs, RunView } from "../../contract/runs.ts";

export function stale(): never {
  throw new AppError("conflict", "资料、依赖或授权已变化，请重新预览");
}

export function resultTitle(view: RunView) {
  return (view.source.title + " · 运行结果").slice(0, 200);
}

export function uncertain(view: RunView) {
  view.state = "unknown";
  const target = view.unknown === "save" ? `待办《${resultTitle(view)}》` : "上次操作";
  view.error = target + "结果未知，请先核实是否已生效，确认前不会重试";
}

export function currentStep(view: RunView, args: RunArgs<"runs.step">) {
  const current = view.steps[args.step];
  if (!current || args.step !== view.index || view.unknown || view.blocked.length) stale();
  if (!args.step && current.executor && !current.url && args.input !== view.input) stale();
  return current;
}

export function markFailure(view: RunView, error: unknown) {
  if (view.unknown) uncertain(view);
  else {
    view.state = "failed";
    view.error = error instanceof AppError ? error.message : "本步未完成，请核对输入和执行环境后重试";
  }
  return structuredClone(view);
}

export function canAppend(view: RunView) {
  if (view.state !== "done" || view.source.type !== "agent" || view.appended) stale();
}

export function completeStep(view:RunView,output:string) {
  if (!output.trim()) throw new AppError("bad_request", "请填写本步产出");
  view.steps[view.index++].output = output;
  delete view.unknown;
  delete view.error;
  view.state = "ready";
  if (view.index === view.steps.length) {
    view.state = "done";
    view.result = output;
  }
}
