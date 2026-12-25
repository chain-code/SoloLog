import { randomUUID } from "node:crypto";
import { AppError } from "../../contract/errors.ts";
import { reference, type ResourceRef } from "../../contract/resources.ts";
import type { RunAppend, RunArgs, RunView } from "../../contract/runs.ts";
import type { RunDependencies, RecordState, Receipts } from "../dependencies.ts";
import { credential } from "../../util/credential.ts";
import { execute, resultBody } from "./execute.ts";
import { plan } from "./plan.ts";
import { canAppend, completeStep, currentStep, markFailure, resultTitle, stale, uncertain } from "../domain/progress.ts";

type Item = RunArgs<"runs.pending">;
type Task = RunArgs<"runs.cancel">;
type Session = RecordState & { receipts:Receipts; binding: string; file: string; review?: RunAppend };

function busy(): never {
  throw new AppError("busy", "请等待当前操作完成或先核实上次操作");
}

function verify(signal: AbortSignal) {
  if (signal.aborted) throw new AppError("cancelled", "已取消本次操作");
}

async function rebuild(deps:RunDependencies,binding:string,view:RunView){
  return plan(deps,{binding,ref:reference(view.source),version:view.source.version,input:view.input,references:view.references.map(reference)});
}

async function recheck(deps: RunDependencies, session: Session, signal: AbortSignal) {
  const { binding, view } = session;
  const fresh=await rebuild(deps,binding,view);
  verify(signal);
  if (deps.binding() !== binding || session.digest !== fresh.digest) stale();
  return fresh;
}

async function advance(session: Session, output: string) {
  const { view, file } = session;
  completeStep(view,output);
  await session.receipts.checkpoint(file, session);
  return structuredClone(view);
}

function validateInput(args: RunArgs<"runs.step">, url?: string) {
  if ((!url && !args.input.trim()) || credential(args.input)) {
    throw new AppError("bad_request", "请补充本步输入并移除凭据");
  }
}

/** 宿主动作前先写回执。写不下时未调用宿主，仍允许取消或重新核对。 */
async function beforeExternal(session: Session, kind: NonNullable<RunView["unknown"]>, signal: AbortSignal) {
  const { view } = session;
  view.unknown = kind;
  try {
    await session.receipts.checkpoint(session.file, session);
  } catch {
    delete view.unknown;
    delete view.unknownTarget;
    delete session.draftId;
    throw new AppError("internal", "未能保存本机回执，操作尚未执行");
  }
  verify(signal);
}

async function perform(deps: RunDependencies, session: Session, args: RunArgs<"runs.step">, signal: AbortSignal) {
  const { view } = session;
  const current = currentStep(view, args);
  validateInput(args, current.url);
  const fresh = await recheck(deps, session, signal);
  if (fresh.view.steps[args.step].url !== current.url) stale();
  current.input = current.executor ? args.input : args.step ? view.steps[args.step - 1].output : view.input;
  if (current.url) await beforeExternal(session, "step", signal);
  deps.emit({ token: view.token, index: view.index, message: "正在执行第 " + (view.index + 1) + " 步" });
  let output: string;
  try {
    output = await execute(deps, fresh, args.step, args.input, signal);
  } catch (error) {
    verify(signal);
    return markFailure(view, error);
  }
  verify(signal);
  return advance(session, output);
}

async function settle(session: Session, args: RunArgs<"runs.resolve">) {
  const { view } = session;
  if (!view.unknown || view.index !== args.step) stale();
  if (args.applied) {
    if (view.unknown === "step") return advance(session, args.output);
    if (view.unknown === "append") view.appended = true;
    else view.saved = session.draftId;
  }
  view.state = view.unknown === "step" ? "ready" : "done";
  delete session.draftId;
  delete view.unknownTarget;
  delete view.unknown;
  delete view.error;
  await session.receipts.checkpoint(session.file, session);
  return structuredClone(view);
}

async function writeResult(session: Session, signal: AbortSignal, kind: "append" | "save", write: () => Promise<void>) {
  const { view, file } = session;
  await beforeExternal(session, kind, signal);
  try {
    await write();
  } catch (error) {
    if (error instanceof AppError && error.code === "conflict") {
      delete view.unknown;
      delete view.unknownTarget;
      await session.receipts.checkpoint(file, session);
      throw error;
    }
    uncertain(view);
    throw new AppError("conflict", view.error!);
  }
  if (kind === "save") view.saved = session.draftId;
  else view.appended = true;
  delete view.unknown;
  delete session.draftId;
  delete view.unknownTarget;
  await session.receipts.checkpoint(file, session);
}

function sessionStore(deps: RunDependencies, receipts: Receipts) {
  const sessions = new Map<string, Session>();

  async function identify({ binding, ref }: Item) {
    if (binding !== deps.binding()) stale();
    const source = await deps.source(binding);
    if (!source || binding !== deps.binding()) stale();
    return receipts.location(source, ref);
  }

  function sessionOf({ binding, token }: Task) {
    const session = Array.from(sessions.values()).find(item => item.view.token === token);
    if (session?.binding !== binding || deps.binding() !== binding) stale();
    return session;
  }

  return { sessions, identify, sessionOf, receipts };
}

async function save(deps: RunDependencies, session: Session, signal: AbortSignal) {
  const { view } = session;
  if (view.state !== "done" || view.saved) stale();
  const id = randomUUID();
  session.draftId = id;
  await writeResult(session, signal, "save", () => deps.save(session.binding, id, resultTitle(view), resultBody(view)));
  return { id };
}

async function review(deps: RunDependencies, session: Session, ref: ResourceRef) {
  canAppend(session.view);
  if (ref.type !== "article") stale();
  const { title, version } = await deps.article(session.binding, ref);
  session.review = { ticket: randomUUID(), target: { ...ref, title, version }, text: session.view.result! };
  return structuredClone(session.review);
}

async function append(deps: RunDependencies, session: Session, ticket: string, signal: AbortSignal) {
  canAppend(session.view);
  const review = session.review;
  if (!review || review.ticket !== ticket) stale();
  delete session.review;
  const { target, text } = review;
  const ref = reference(target);
  if ((await deps.article(session.binding, ref)).version !== target.version) stale();
  session.view.unknownTarget = target;
  await writeResult(session, signal, "append", () => deps.append(session.binding, ref, target.version, text));
}

function plans(deps: RunDependencies, store: ReturnType<typeof sessionStore>) {
  const { sessions, identify, receipts } = store;
  return {
    async pending(args: Item): Promise<RunView | null> {
      const file = await identify(args);
      return deps.jobs.run(file, async signal => {
        const record = sessions.get(file) || await receipts.recover(file);
        if (!record) return null;
        verify(signal);
        if (args.binding !== deps.binding()) stale();
        sessions.set(file, { receipts, ...record, file, binding: args.binding });
        return structuredClone(record.view);
      });
    },
    async prepare(args: RunArgs<"runs.prepare">) {
      const file = await identify(args);
      return deps.jobs.run(file, async signal => {
        if (await receipts.recover(file)) busy();
        const { view, digest } = await plan(deps, args);
        verify(signal);
        if (args.binding !== deps.binding()) stale();
        sessions.set(file, { receipts, file, binding: args.binding, digest, view });
        return structuredClone(view);
      });
    },
  };
}

export function createRunner(deps: RunDependencies, receipts: Receipts) {
  const store = sessionStore(deps,receipts);
  const { sessions, identify, sessionOf } = store;
  async function task<T>(args: Task, run: (session: Session, signal: AbortSignal) => Promise<T>) {
    const session = sessionOf(args);
    return deps.jobs.run(session.file, async signal => {
      const key = await identify({ binding: args.binding, ref:session.view.source });
      verify(signal);
      if (key !== session.file) stale();
      return run(session, signal);
    });
  }

  return {
    ...plans(deps, store),
    step: (args: RunArgs<"runs.step">) => task(args, (session, signal) => perform(deps, session, args, signal)),
    resolve: (args: RunArgs<"runs.resolve">) => task(args, session => settle(session, args)),
    async cancel(args: Task) {
      const session = sessionOf(args);
      if (session.view.unknown) busy();
      deps.jobs.cancel(session.file);
      sessions.delete(session.file);
      await receipts.clear(session.file);
    },
    reveal: (args: RunArgs<"runs.reveal">) => task(args, async (session, signal) => {
      const { view } = await recheck(deps, session, signal);
      if (!view.files.some(file => file.path === args.path)) stale();
      await deps.reveal(args.binding, reference(view.source), view.source.version, args.path);
    }),
    save: (args: Task) => task(args, (session, signal) => save(deps, session, signal)),
    review: (args: RunArgs<"runs.review">) => task(args, session => review(deps, session, args.ref)),
    append: (args: RunArgs<"runs.append">) => task(args, (session, signal) => append(deps, session, args.ticket, signal)),
    reset() {
      deps.jobs.reset();
      sessions.clear();
    },
  };
}
