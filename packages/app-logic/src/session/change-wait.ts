import { createChangeWaitDelay } from "@trafficflow/core/drain-policy";
import type { WakeStreamLike } from "./sync-scheduler.js";

type Send = (path: string, init: RequestInit) => Promise<Response>;

/** Present a sequence of single replies to the same foreground scheduler as EventSource. */
export function changeWait(
  send: Send,
  checkHost?: (signal: AbortSignal) => Promise<boolean>,
  native = false,
): WakeStreamLike {
  const listeners = new Map<string, Set<() => void>>();
  let state = 0;
  let after = "start";
  let deadline: ReturnType<typeof setTimeout> | undefined;
  let next: ReturnType<typeof setTimeout> | undefined;
  const life = new AbortController();
  const delay = createChangeWaitDelay();
  const emit = (type: string) => {
    for (const listener of listeners.get(type) ?? []) listener();
  };
  const close = () => {
    state = 2;
    clearTimeout(next);
    clearTimeout(deadline);
    life.abort();
  };
  const fail = () => {
    if (life.signal.aborted) return;
    close();
    emit("error");
  };
  async function listen() {
    const signal = life.signal;
    deadline = setTimeout(fail, native ? 195_000 : 30_000);
    try {
      if (checkHost) {
        if (!(await checkHost(signal))) return fail();
        if (signal.aborted) return;
        checkHost = undefined;
      }
      const started = Date.now();
      const res = await send(native ? "/events?stream=native-phone" : "/events", {
        signal,
        headers: { "x-ohmail-wait": after },
      });
      if (res.status !== 200 || !res.headers.get("content-type")?.startsWith("application/json")) {
        void res.body?.cancel().catch(() => {});
        return fail();
      }
      const seq: unknown = (await res.json())?.seq;
      if (signal.aborted) return;
      if (typeof seq !== "string" || !/^(0|[1-9][0-9]{0,18})$/.test(seq)) return fail();
      if (after === "start") {
        state = 1;
        emit("open");
        if (!signal.aborted) emit("ready");
      } else {
        emit(after === seq ? "ping" : "sync");
      }
      after = seq;
      // Coalesce a burst and bound a host returning immediately.
      if (!signal.aborted) next = setTimeout(listen, delay(Date.now() - started));
    } catch {
      fail();
    } finally {
      clearTimeout(deadline);
    }
  }
  void listen();
  return {
    get readyState() {
      return state;
    },
    addEventListener(type, listener) {
      const set = listeners.get(type) ?? new Set();
      set.add(listener);
      listeners.set(type, set);
    },
    close,
  };
}

/** A paired phone learns support once. A transient failure can be tried again. */
export function phoneChangeWait(send: Send, native = false): () => WakeStreamLike | null {
  let supported: boolean | undefined;
  const check = async (signal: AbortSignal) => {
    const answer = await send("/hello", { signal });
    if (!answer.ok) return false;
    const hello = await answer.json();
    if (signal.aborted) return false;
    supported = hello?.features?.syncWait === true;
    return supported;
  };
  return () => (supported === false ? null : changeWait(send, supported ? undefined : check, native));
}
