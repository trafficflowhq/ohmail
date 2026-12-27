import { createChangeWaitDelay } from "@trafficflow/core/drain-policy";
import type { WakeStreamLike } from "./sync-scheduler.js";

type Send = (path: string, init: RequestInit) => Promise<Response>;

/** Keep cuts across re-dials, including a scheduler restart in this page. */
export function waitPolicy() {
  let cuts = 0;
  let clean = 0;
  let retryAt = 0;
  return {
    allowed: () => performance.now() >= retryAt,
    clean: () => {
      if (++clean >= 6) cuts = 0;
    },
    cut: () => {
      clean = 0;
      retryAt = ++cuts === 1 ? performance.now() + 600_000 : Infinity;
    },
    missed: () => {
      retryAt = Infinity;
    },
  };
}
const page = waitPolicy();
interface WaitOptions {
  holdMs?: number;
  receivedAt?: number;
  online?: () => boolean;
  renew?: () => Promise<boolean>;
  policy?: ReturnType<typeof waitPolicy>;
}

function browserHold(requested: number | undefined): number {
  return requested && Number.isInteger(requested) && requested > 24_000 && requested <= 100_000
    ? requested
    : 0;
}

function isJsonMedia(headers: Headers): boolean {
  return headers.get("content-type")?.toLowerCase().startsWith("application/json") === true;
}

/** Present a sequence of single replies to the same foreground scheduler as EventSource. */
export function changeWait(
  send: Send,
  checkHost?: (signal: AbortSignal) => Promise<boolean>,
  native = false,
  after = "start",
  options: WaitOptions = {},
): WakeStreamLike {
  const listeners = new Map<string, Set<() => void>>();
  const policy = options.policy ?? page;
  let hold = 0;
  let due = 0;
  let clockOffset = 0;
  const age = options.receivedAt === undefined ? Infinity : Date.now() - options.receivedAt;
  const fresh = after !== "start" && age >= 0 && age < 5_000;
  let state = fresh ? 1 : 0;
  let renew = false;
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
  const recordCut = () => {
    if (!hold || life.signal.aborted || options.online?.() === false) return;
    // Sleep can interrupt the network even before the deadline if the elapsed clock paused.
    const now = performance.now();
    if (now <= due + 1000 && Math.abs(Date.now() - now - clockOffset) <= 1000) policy.cut();
  };
  const fail = (cut = false) => {
    if (life.signal.aborted) return;
    if (cut) recordCut();
    close();
    emit("error");
  };
  async function listen() {
    const signal = life.signal;
    const previous = hold;
    hold = native ? 0 : browserHold(options.holdMs);
    if (hold && !policy.allowed()) hold = 0;
    const budget = native ? 195_000 : hold ? hold + 8_000 : 30_000;
    if (hold) {
      const now = performance.now();
      clockOffset = Date.now() - now;
      due = now + budget;
    }
    deadline = setTimeout(() => fail(true), budget);
    if (state === 1 && previous !== hold) emit("ready");
    try {
      if (checkHost) {
        if (!(await checkHost(signal))) return fail();
        if (signal.aborted) return;
        checkHost = undefined;
      }
      if (renew && options.renew) {
        if (!(await options.renew())) return fail();
        if (signal.aborted) return;
        renew = false;
      }
      const started = performance.now(); // monotonic: a clock correction must not fake a prompt reply
      const res = await send(native ? "/events?stream=native-phone" : "/events", {
        signal,
        headers: { "x-ohmail-wait": after, ...(hold ? { "x-ohmail-wait-ms": String(hold) } : {}) },
      });
      if (res.status !== 200 || !isJsonMedia(res.headers)) {
        void res.body?.cancel().catch(() => {});
        return fail(res.status === 200 || (res.status >= 500 && res.status !== 503));
      }
      const seq: unknown = (await res.json())?.seq;
      if (signal.aborted) return;
      if (typeof seq !== "string" || !/^(0|[1-9][0-9]{0,18})$/.test(seq)) return fail(true);
      const first = state !== 1;
      state = 1;
      if (first) {
        emit("open");
        if (!signal.aborted) emit("ready");
      }
      if (!signal.aborted && after !== "start" && (!first || seq !== after))
        emit(after === seq ? "ping" : "sync");
      const elapsed = performance.now() - started;
      if (hold && elapsed >= 24_000) policy.clean();
      renew = !!hold && res.headers.get("x-ohmail-wait-renew") === "1";
      after = seq;
      if (!signal.aborted) next = setTimeout(listen, delay(elapsed));
    } catch {
      fail(true);
    } finally {
      clearTimeout(deadline);
    }
  }
  if (fresh)
    void Promise.resolve().then(() => {
      if (!life.signal.aborted) emit("ready");
    });
  void listen();
  return {
    get readyState() {
      return state;
    },
    get silenceMs() {
      return hold ? hold + 8000 : undefined;
    },
    get missed() {
      return hold ? policy.missed : undefined;
    },
    silent: recordCut,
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
    const features = hello?.features;
    // A greeting without the list is an older server's: settled, and not asked again.
    if (typeof hello === "object" && hello !== null && !Array.isArray(hello) && features === undefined) {
      supported = false;
      return false;
    }
    // A malformed greeting is a transient failure: leave support unknown, not settled.
    if (typeof features !== "object" || features === null || Array.isArray(features)) return false;
    const syncWait = (features as { syncWait?: unknown }).syncWait;
    if (syncWait !== undefined && typeof syncWait !== "boolean") return false;
    supported = syncWait === true;
    return supported;
  };
  return () => (supported === false ? null : changeWait(send, supported ? undefined : check, native));
}
