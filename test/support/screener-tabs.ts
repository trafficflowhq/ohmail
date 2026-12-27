import type { PressLocks } from "../../packages/app-logic/src/screener/press-owner.js";
import { pressesOf } from "../../packages/app-logic/src/screener/screener-presses.js";
import type { StorageScope } from "@ohmail/app-logic/storage/scope";

/** Every decision that stands on disk for an account, as the text of one list; null where none does. */
export function journalled(scope: StorageScope): string | null {
  const rows = pressesOf(scope).flatMap((p) => p.rows.map((r) => r.intent));
  return rows.length === 0 ? null : JSON.stringify(rows);
}

/**
 * SEVERAL TABS IN ONE PAGE, as far as the Screener can tell them apart: each has locks of its own over one table, hears
 * the others' storage, and can be killed. A killed tab runs nothing more: its timers are gone, its locks are free, and
 * no code of its own has run to say so. A frozen one keeps its locks and runs nothing until it is thawed.
 */

interface Wait { tab: TabWorld; name: string; grant: () => void }

export interface TabWorld {
  readonly label: string;
  readonly locks: PressLocks;
}

export function tabWorlds() {
  const holders = new Map<string, { tab: TabWorld; free: () => void }>();
  let queue: Wait[] = [];
  const timers = new Map<TabWorld, Set<ReturnType<typeof setTimeout>>>();
  let running: TabWorld | null = null;
  const dead = new Set<TabWorld>();
  const frozen = new Map<TabWorld, Array<() => void>>();

  const next = (name: string): void => {
    if (holders.has(name)) return;
    const at = queue.findIndex((w) => w.name === name);
    if (at < 0) return;
    const [w] = queue.splice(at, 1);
    w!.grant();
  };

  const locksOf = (tab: () => TabWorld): PressLocks => {
    const request = (name: string, a: LockOptions | LockGrantedCallback<unknown>, b?: LockGrantedCallback<unknown>): Promise<unknown> => {
      const run = typeof a === "function" ? a : b!;
      const signal = typeof a === "function" ? undefined : a.signal;
      const mine = tab();
      return new Promise((done, fail) => {
        const wait: Wait = {
          tab: mine, name,
          grant: () => {
            const free = (): void => { if (holders.get(name)?.free === free) { holders.delete(name); queueMicrotask(() => next(name)); } };
            holders.set(name, { tab: mine, free });
            queueMicrotask(() => {
              if (dead.has(mine)) return;
              as(mine, () => {
                Promise.resolve(run({ name, mode: "exclusive" })).then((v) => { free(); done(v); }, (e: unknown) => { free(); fail(e); });
              });
            });
          },
        };
        signal?.addEventListener("abort", () => {
          if (!queue.includes(wait)) return;
          queue = queue.filter((w) => w !== wait);
          fail(new DOMException("aborted", "AbortError"));
        });
        queue.push(wait);
        queueMicrotask(() => next(name));
      });
    };
    return { request: request as LockManager["request"] };
  };

  function as<T>(tab: TabWorld | null, fn: () => T): T {
    const was = running;
    running = tab;
    try { return fn(); } finally { running = was; }
  }

  /** Who listens to the page: a killed tab hears nothing. */
  const ears = new Map<TabWorld, EventListener[]>();
  const undo: Array<() => void> = [];
  return {
    /** Every timer from now on belongs to the tab that set it, and every write to the storage is told to the page. */
    install(): void {
      const set = globalThis.setTimeout;
      const own = ((fn: (...x: unknown[]) => void, ms?: number, ...rest: unknown[]) => {
        const tab = running;
        const id = set(() => {
          if (tab !== null && dead.has(tab)) return;
          const kept = tab === null ? undefined : frozen.get(tab);
          if (kept) return void kept.push(() => as(tab, () => fn(...rest)));
          as(tab, () => fn(...rest));
        }, ms);
        if (tab !== null) timers.set(tab, (timers.get(tab) ?? new Set()).add(id));
        return id;
      }) as unknown as typeof setTimeout;
      globalThis.setTimeout = own;
      window.setTimeout = own as typeof window.setTimeout;
      const listen = window.addEventListener;
      window.addEventListener = ((type: string, fn: EventListener, opts?: AddEventListenerOptions) => {
        // A tab hears the others' storage and never its own: told below, one by one.
        if (type !== "storage" || running === null) listen.call(window, type, fn, opts);
        else
          ears.set(running, [...(ears.get(running) ?? []), fn]);
      }) as typeof window.addEventListener;
      const { setItem, removeItem } = Storage.prototype;
      const tell = (key: string): void => {
        const writer = running;
        set(() => {
          for (const [tab, all] of ears) {
            if (tab === writer || dead.has(tab)) continue;
            const say = (): void => as(tab, () => { for (const fn of all) fn(new StorageEvent("storage", { key })); });
            const kept = frozen.get(tab);
            if (kept) kept.push(say);
            else say();
          }
        }, 0);
      };
      Storage.prototype.setItem = function (key: string, value: string) { setItem.call(this, key, value); tell(key); };
      Storage.prototype.removeItem = function (key: string) { removeItem.call(this, key); tell(key); };
      undo.push(() => {
        window.addEventListener = listen;
        globalThis.setTimeout = set;
        window.setTimeout = set as typeof window.setTimeout;
        Storage.prototype.setItem = setItem;
        Storage.prototype.removeItem = removeItem;
        Reflect.deleteProperty(navigator, "locks");
      });
    },
    uninstall(): void { for (const u of undo.splice(0)) u(); },
    tab(label: string): TabWorld {
      const world: TabWorld = { label, locks: locksOf(() => world) };
      return world;
    },
    /** Run as this tab: what mounts now asks for its locks, what is timed now is its timer. */
    as: <T,>(tab: TabWorld, fn: () => T): T => {
      Object.defineProperty(navigator, "locks", { configurable: true, value: tab.locks });
      return as(tab, fn);
    },
    kill(tab: TabWorld): void {
      dead.add(tab);
      ears.delete(tab);
      for (const id of timers.get(tab) ?? []) clearTimeout(id);
      queue = queue.filter((w) => w.tab !== tab);
      for (const [name, h] of [...holders]) if (h.tab === tab) { holders.delete(name); queueMicrotask(() => next(name)); }
    },
    freeze(tab: TabWorld): void { frozen.set(tab, []); },
    thaw(tab: TabWorld): void {
      const kept = frozen.get(tab) ?? [];
      frozen.delete(tab);
      for (const run of kept) run();
    },
  };
}
