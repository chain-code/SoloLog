import type { ResourceDetail, ResourceRef, RunAppend, RunView } from "@sololog/core/contract";
import { reactive } from "vue";
import { api, messageOf } from "../../api/index.ts";
import { resourceRef } from "../../stores/resourceUtils.ts";

function form(detail: ResourceDetail) {
  return reactive({
    visible: false, busy: false, running: false, error: "", progress: "",
    input: detail.type === "agent" ? detail.draft!.agent!.example : "", reference: null as ResourceRef | null,
    view: null as RunView | null, text: "", appendix: null as RunAppend | null,
  });
}

function canDiscard(view: RunView | null, adjust: boolean) {
  if (!view || view.state === "unknown") return false;
  return adjust || view.state === "done" || view.index === 0;
}

function handoff(view: RunView): string {
  if (view.state === "unknown") return "";
  return view.steps[view.index]?.input ?? view.steps[view.index - 1]?.output ?? view.input;
}

/** 每次资料绑定各用一份输入。写回或执行时若连接中断，先找本机回执，绝不从异常推定未生效。 */
function runState(binding: string, detail: ResourceDetail) {
  const item = { binding, ref: resourceRef(detail) };
  const state = form(detail);
  const session = () => ({ binding, token: state.view!.token });

  function accept(view: RunView): void {
    state.view = view;
    state.input = view.input;
    const [reference = null] = view.references;
    state.reference = reference;
    state.text = handoff(view);
  }

  async function request(action: () => Promise<void>): Promise<void> {
    if (state.busy) return;
    state.busy = true;
    state.error = "";
    try {
      await action();
    } catch (error) {
      state.error = messageOf(error);
    } finally {
      state.busy = false;
    }
  }

  async function reconcile(action: () => Promise<void>): Promise<void> {
    try {
      await action();
    } catch (error) {
      const pending = await api.runs.pending.query(item);
      if (pending) accept(pending);
      else if (state.view!.state !== "done") state.view = null;
      throw error;
    }
  }
  return { state, item, session, request, accept, reconcile };
}

/** RUN-01～06。确认票据只从主进程本轮返回的预览取得。 */
export function useRun(binding: string, detail: ResourceDetail) {
  const { state, item, session, request, accept, reconcile } = runState(binding, detail);
  const confirmation = () => ({ ...session(), step: state.view!.index, confirmed: true as const });

  async function preview(): Promise<void> {
    const references = state.reference ? [resourceRef(state.reference)] : [];
    accept(await api.runs.prepare.mutate({ ...item, version: detail.version, input: state.input, references }));
  }

  function open() {
    return request(async () => {
      state.visible = true;
      const pending = await api.runs.pending.query(item);
      if (pending) accept(pending);
      else if (detail.type === "tool") await preview();
    });
  }

  function close(adjust: boolean) {
    return request(async () => {
      if (canDiscard(state.view, adjust)) await api.runs.cancel.mutate(session());
      state.view = null;
      state.appendix = null;
      state.visible = adjust;
    });
  }

  async function stop(): Promise<void> {
    state.running = false;
    try {
      await api.runs.cancel.mutate(session());
    } catch (error) {
      state.error = messageOf(error);
    }
  }

  async function execute(): Promise<void> {
    const subscription = api.runs.onEvent.subscribe({ token: session().token }, {
      onData(event) { state.progress = event.message; },
    });
    state.running = true;
    try {
      accept(await api.runs.step.mutate({ ...confirmation(), input: state.text }));
    } finally {
      subscription.unsubscribe();
      state.running = false;
      state.progress = "";
    }
  }

  function resolve(applied: boolean) {
    return request(async () => {
      accept(await api.runs.resolve.mutate({ ...confirmation(), applied, output: applied ? state.text : "" }));
    });
  }

  function save() {
    return request(() => reconcile(async () => {
      state.view!.saved = (await api.runs.save.mutate(session())).id;
    }));
  }

  function review(ref: ResourceRef) {
    return request(async () => {
      state.appendix = await api.runs.review.mutate({ ...session(), ref: resourceRef(ref) });
    });
  }

  function append() {
    return request(() => reconcile(async () => {
      const { ticket } = state.appendix!;
      state.appendix = null;
      await api.runs.append.mutate({ ...session(), ticket, confirmed: true });
      state.view!.appended = true;
    }));
  }

  return Object.assign(state, {
    open, stop, resolve, save, review, append,
    prepare: () => request(preview),
    advance: () => request(() => reconcile(execute)),
    close: () => close(false),
    adjust: () => close(true),
    reveal: (path: string) => request(() => api.runs.reveal.mutate({ ...session(), path })),
  });
}

export type RunSession = ReturnType<typeof useRun>;
