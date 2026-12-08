/**
 * WHERE THIS PHONE LAST FOUND EACH PAIRED ACCOUNT — `open` or `closed`, written on every fresh
 * access answer and every wall the sink raises. The shell checks it before mounting the WebView:
 * a recorded refusal stays up until the service answers with a fresh open verdict.
 *
 * Keyed by the pairing's opaque id. Removing a profile removes its verdict. Only open verdicts
 * are evicted while their pairings remain.
 */
import type { SecureKV } from "./servers";

export const ACCESS_VERDICT_KEY = "ohmail.access";

export type StoredVerdict = "open" | "closed";

const OPEN_VERDICTS_KEPT = 16;

let held = new Map<string, StoredVerdict>();
let kv: SecureKV | null = null;
let loading: Promise<void> | null = null;
let ready = false;
let writes: Promise<void> = Promise.resolve();

function decode(raw: string | null): [string, StoredVerdict][] {
  if (raw === null) return [];
  try {
    const parsed = JSON.parse(raw) as unknown;
    if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) return [];
    return Object.entries(parsed as Record<string, unknown>)
      .filter((e): e is [string, StoredVerdict] => e[1] === "open" || e[1] === "closed");
  } catch {
    return [];
  }
}

/**
 * Read the row once and persist every later change through `store`. A refused or locked keystore
 * reads as no verdicts at all, so every first paint asks — the answer that costs a wait, never mail.
 */
export function bindAccessVerdicts(store: SecureKV): Promise<void> {
  if (loading !== null) return loading;
  kv = store;
  loading = (async () => {
    try {
      // A verdict recorded while the row was being read is newer than the row.
      for (const [pairing, v] of decode(await store.get(ACCESS_VERDICT_KEY))) {
        if (!held.has(pairing)) held.set(pairing, v);
      }
    } catch { /* no verdicts: the first paint asks */ }
    ready = true;
  })();
  return loading;
}

/** Has the row been read — or is there no row to read? `false` only while the read is in flight. */
export function verdictsReady(): boolean {
  return loading === null || ready;
}

/** Resolves once {@link verdictsReady} holds. Never rejects. */
export function verdictsSettled(): Promise<void> {
  return loading ?? Promise.resolve();
}

export function storedVerdict(pairing: string): StoredVerdict | null {
  return held.get(pairing) ?? null;
}

export function recordVerdict(pairing: string, verdict: StoredVerdict): void {
  if (held.get(pairing) === verdict) return;
  held.delete(pairing);
  held.set(pairing, verdict);
  if (verdict === "open" && held.size > OPEN_VERDICTS_KEPT) {
    const open = Array.from(held).filter(([, v]) => v === "open");
    for (const [id] of open.slice(0, Math.max(0, open.length - OPEN_VERDICTS_KEPT))) held.delete(id);
  }
  const store = kv;
  if (store === null) return;
  void writeVerdicts(() => store.set(ACCESS_VERDICT_KEY, JSON.stringify(Object.fromEntries(held))));
}

/** The row is written whole, so every edit waits for the preceding one. */
function writeVerdicts<T>(write: () => Promise<T>): Promise<T> {
  const pending = writes.then(verdictsSettled).then(write);
  writes = pending.then(() => undefined, () => undefined);
  return pending;
}

/** Remove just this pairing's verdict, including when the cache has yet to load. */
export function forgetStoredVerdict(pairing: string, store: SecureKV): Promise<boolean> {
  return writeVerdicts(async () => {
    const remaining = new Map(decode(await store.get(ACCESS_VERDICT_KEY)));
    if (remaining.delete(pairing)) {
      await store.set(ACCESS_VERDICT_KEY, JSON.stringify(Object.fromEntries(remaining)));
      if (decode(await store.get(ACCESS_VERDICT_KEY)).some(([id]) => id === pairing)) return false;
    }
    await verdictsSettled();
    held.delete(pairing);
    return true;
  });
}

/** Tests only: forget every verdict and the binding. */
export function resetAccessVerdictsForTests(): void {
  held = new Map();
  kv = null;
  loading = null;
  ready = false;
  writes = Promise.resolve();
}
