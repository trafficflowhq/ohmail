/**
 * WHETHER ACTION IS ON, as this device last heard it, per account. The sidebar entry, the dock's slot and the Ohbox's
 * circle stand only while it is on, also at zero letters. Read from the screening wire once a ground stands and after
 * each of the person's own presses on the switch; until an answer is in, a letter standing in Action says it is on.
 */
import { useEffect, useSyncExternalStore } from "react";
import { isActionSettings, type ActionSettings } from "./wire.js";

interface Heard {
  readonly on: boolean;
  /** How many senders are excluded, as last heard; null before Settings has read them. */
  readonly excluded: number | null;
}

const known = new Map<string, Heard>();
const told = new Set<() => void>();

function subscribe(tell: () => void): () => void {
  told.add(tell);
  return () => told.delete(tell);
}

/** The switch as it now stands for the account (after a read, or a press that answered), with its excluded count. */
export function setActionSwitch(scope: string, on: boolean, excluded?: number): void {
  const was = known.get(scope);
  const next: Heard = { on, excluded: excluded ?? was?.excluded ?? null };
  if (was?.on === next.on && was.excluded === next.excluded) return;
  known.set(scope, next);
  for (const tell of [...told]) tell();
}

/** How many senders are excluded for the account, as last heard; null before. Read off memory alone. */
export function useActionExcluded(scope: string | null): number | null {
  return useSyncExternalStore(
    subscribe,
    () => (scope === null ? null : (known.get(scope)?.excluded ?? null)),
    () => null,
  );
}

/** Forget every account's switch: for a test, or a sign-out. */
export function forgetActionSwitches(): void {
  known.clear();
  for (const tell of [...told]) tell();
}

/**
 * The switch for the account: true or false once heard, null before. `read` asks the server once per mount where the
 * host carries the wire; none carries it in the demo, where Action is never on.
 */
export function useActionSwitch(
  scope: string | null,
  read: (() => Promise<ActionSettings>) | null,
): boolean | null {
  const on = useSyncExternalStore(
    subscribe,
    () => (scope === null ? null : (known.get(scope)?.on ?? null)),
    () => null,
  );
  useEffect(() => {
    if (scope === null || read === null) return;
    let live = true;
    void Promise.resolve()
      .then(read)
      .then((view) => {
        if (live && isActionSettings(view)) setActionSwitch(scope, view.on, view.excluded.length);
      })
      .catch(() => {
        /* the mirror can still supply the setting */
      });
    return () => {
      live = false;
    };
  }, [scope, read]);
  return on;
}
