import { afterEach, beforeEach, expect, it, vi, type MockInstance } from "vitest";
import { createPressOwner, pressLocks, type PressLocks } from "../../src/screener/press-owner.js";

/** One ask in the made-up browser's lock manager: a tab waiting for a named lock. */
interface Waiter {
  readonly tab: string;
  readonly name: string;
  readonly callback: (lock: Lock) => unknown;
  resolve(value: unknown): void;
  reject(reason: unknown): void;
  state: "waiting" | "held";
}

/**
 * A made-up lock manager for one browser: exclusive locks, first come first served per name, grants on
 * a microtask, `signal` honoured while an ask waits. `kill(tab)` drops everything one tab holds or
 * waits for without running any of its code — the way a closed tab leaves the real manager.
 */
class World {
  private readonly holders = new Map<string, Waiter>();
  private readonly queues = new Map<string, Waiter[]>();
  readonly asks: { tab: string; name: string }[] = [];

  forTab(tab: string): PressLocks {
    return new FakeLocks(this, tab);
  }

  /** How many asks for `name` are still waiting. */
  queued(name: string): number {
    return (this.queues.get(name) ?? []).length;
  }

  /** Which tab holds the lock named `name`, if any. */
  heldBy(name: string): string | undefined {
    return this.holders.get(name)?.tab;
  }

  kill(tab: string): void {
    for (const [name, waiter] of [...this.holders]) {
      if (waiter.tab !== tab) continue;
      this.holders.delete(name);
      this.pump(name);
    }
    for (const [name, queue] of [...this.queues]) {
      const kept = queue.filter((other) => other.tab !== tab);
      // The dropped asks never settle and never run: the tab they belong to is gone.
      if (kept.length !== queue.length) this.queues.set(name, kept);
    }
  }

  private ask(
    tab: string,
    name: string,
    options: LockOptions | LockGrantedCallback<unknown>,
    callback: LockGrantedCallback<unknown> | undefined,
  ): Promise<unknown> {
    this.asks.push({ tab, name });
    const opts: LockOptions = typeof options === "function" ? {} : options;
    const granted = typeof options === "function" ? options : callback;
    if (granted === undefined) return Promise.reject(new TypeError("an ask came without a callback"));
    return new Promise<unknown>((resolve, reject) => {
      if (opts.signal?.aborted === true) {
        reject(new Error("the ask was aborted"));
        return;
      }
      const waiter: Waiter = {
        tab,
        name,
        callback: (lock) => granted(lock),
        resolve,
        reject,
        state: "waiting",
      };
      opts.signal?.addEventListener(
        "abort",
        () => {
          // Only an ask still waiting can be aborted away; a held lock runs its course.
          if (waiter.state !== "waiting") return;
          const queue = this.queues.get(name);
          const at = queue?.indexOf(waiter) ?? -1;
          if (queue !== undefined && at >= 0) queue.splice(at, 1);
          reject(new Error("the ask was aborted"));
        },
        { once: true },
      );
      const queue = this.queues.get(name) ?? [];
      this.queues.set(name, queue);
      queue.push(waiter);
      this.pump(name);
    });
  }

  private pump(name: string): void {
    queueMicrotask(() => {
      if (this.holders.has(name)) return;
      const waiter = this.queues.get(name)?.shift();
      if (waiter === undefined) return;
      this.holders.set(name, waiter);
      waiter.state = "held";
      let outcome: Promise<unknown>;
      try {
        outcome = Promise.resolve(waiter.callback({ name, mode: "exclusive" }));
      } catch (error) {
        outcome = Promise.reject(error);
      }
      outcome.then(
        (value) => {
          this.settle(name, waiter);
          waiter.resolve(value);
        },
        (error) => {
          this.settle(name, waiter);
          waiter.reject(error);
        },
      );
    });
  }

  private settle(name: string, waiter: Waiter): void {
    // A kill already took this hold away; releasing twice would free a lock the next holder took.
    if (this.holders.get(name) !== waiter) return;
    this.holders.delete(name);
    this.pump(name);
  }
}

/** One tab's view of the manager: what the source file is handed as its `PressLocks`. */
class FakeLocks {
  constructor(
    private readonly world: World,
    private readonly tab: string,
  ) {}

  request<T>(name: string, callback: LockGrantedCallback<T>): Promise<T>;
  request<T>(name: string, options: LockOptions, callback: LockGrantedCallback<T>): Promise<T>;
  request<T>(
    name: string,
    optionsOrCallback: LockOptions | LockGrantedCallback<T>,
    callback?: LockGrantedCallback<T>,
  ): Promise<T> {
    // The world answers in `unknown`; the ask's type is its own callback's return, which flows through.
    return this.world.ask(this.tab, name, optionsOrCallback, callback).then((value) => value as T);
  }
}

/** Let every queued microtask run: grants land on microtasks and chains settle on more. */
async function flush(): Promise<void> {
  for (let step = 0; step < 40; step++) await Promise.resolve();
}

/** A promise the test settles or fails by hand, so a hold can be kept open on purpose. */
function deferred(): {
  promise: Promise<void>;
  settle: () => void;
  fail: (reason: Error) => void;
} {
  let settle!: () => void;
  let fail!: (reason: Error) => void;
  const promise = new Promise<void>((resolve, reject) => {
    settle = resolve;
    fail = reject;
  });
  return { promise, settle, fail };
}

const SCOPE = "acct-one";

function ownerIn(world: World, tab: string, id: string, takeOver: (owner: string) => Promise<void>) {
  return createPressOwner({ locks: world.forTab(tab), scope: SCOPE, id, takeOver });
}

let logged: MockInstance<typeof console.error>;

beforeEach(() => {
  logged = vi.spyOn(console, "error").mockImplementation(() => undefined);
});

afterEach(() => {
  vi.restoreAllMocks();
});

it("a watcher is not called while the holder lives and is called once when the holder is killed", async () => {
  const world = new World();
  const owner = ownerIn(world, "owner-tab", "pressing", async () => undefined);
  expect(await owner.held).toBe(true);
  const taken: string[] = [];
  const watcher = ownerIn(world, "watcher-tab", "waiting", async (who) => {
    taken.push(who);
  });
  watcher.watch(owner.name);
  await flush();
  expect(world.queued(owner.name)).toBe(1);
  expect(taken).toEqual([]);
  world.kill("owner-tab");
  await flush();
  expect(taken).toEqual([owner.name]);
  expect(logged).not.toHaveBeenCalled();
  watcher.dispose();
  owner.dispose();
});

it("two watchers of one owner take over in order, the second only after the first settles", async () => {
  const world = new World();
  const owner = ownerIn(world, "owner-tab", "pressing", async () => undefined);
  expect(await owner.held).toBe(true);
  const order: string[] = [];
  const first = deferred();
  const watcherOne = ownerIn(world, "watcher-one", "waiting-one", async (who) => {
    order.push("first:" + who);
    await first.promise;
  });
  const watcherTwo = ownerIn(world, "watcher-two", "waiting-two", async (who) => {
    order.push("second:" + who);
  });
  watcherOne.watch(owner.name);
  watcherTwo.watch(owner.name);
  await flush();
  expect(order).toEqual([]);
  world.kill("owner-tab");
  await flush();
  expect(order).toEqual(["first:" + owner.name]);
  first.settle();
  await flush();
  expect(order).toEqual(["first:" + owner.name, "second:" + owner.name]);
  watcherOne.dispose();
  watcherTwo.dispose();
  owner.dispose();
});

it("a taker killed in the middle of its take-over lets the next waiter through", async () => {
  const world = new World();
  const owner = ownerIn(world, "owner-tab", "pressing", async () => undefined);
  expect(await owner.held).toBe(true);
  const taken: string[] = [];
  const first = deferred();
  const watcherOne = ownerIn(world, "watcher-one", "waiting-one", async (who) => {
    taken.push(who);
    await first.promise;
  });
  const watcherTwo = ownerIn(world, "watcher-two", "waiting-two", async (who) => {
    taken.push(who);
  });
  watcherOne.watch(owner.name);
  watcherTwo.watch(owner.name);
  world.kill("owner-tab");
  await flush();
  expect(taken).toEqual([owner.name]);
  world.kill("watcher-one");
  await flush();
  expect(taken).toEqual([owner.name, owner.name]);
  first.settle();
  await flush();
  expect(taken).toEqual([owner.name, owner.name]);
  watcherTwo.dispose();
  owner.dispose();
});

it("dispose releases the holder for its watcher, and a disposed watcher is never called", async () => {
  const world = new World();
  const taken: string[] = [];
  const owner = ownerIn(world, "owner-tab", "pressing", async () => undefined);
  const watcher = ownerIn(world, "watcher-tab", "waiting", async (who) => {
    taken.push(who);
  });
  expect(await owner.held).toBe(true);
  watcher.watch(owner.name);
  owner.dispose();
  await flush();
  expect(taken).toEqual([owner.name]);

  const ownerTwo = ownerIn(world, "owner-two", "pressing-two", async () => undefined);
  expect(await ownerTwo.held).toBe(true);
  const watcherTwo = ownerIn(world, "watcher-two", "waiting-two", async (who) => {
    taken.push("late:" + who);
  });
  watcherTwo.watch(ownerTwo.name);
  watcherTwo.dispose();
  await flush();
  expect(world.queued(ownerTwo.name)).toBe(0);
  ownerTwo.dispose();
  await flush();
  expect(taken).toEqual([owner.name]);
  expect(logged).not.toHaveBeenCalled();
});

it("watching twice asks once, the own name asks nothing, and a finished take-over can be watched again", async () => {
  const world = new World();
  const owner = ownerIn(world, "owner-tab", "pressing", async () => undefined);
  expect(await owner.held).toBe(true);
  const taken: string[] = [];
  const watcher = ownerIn(world, "watcher-tab", "waiting", async (who) => {
    taken.push(who);
  });
  watcher.watch(owner.name);
  watcher.watch(owner.name);
  watcher.watch(watcher.name);
  await flush();
  const asked = (name: string, tab: string): number =>
    world.asks.filter((ask) => ask.name === name && ask.tab === tab).length;
  expect(asked(owner.name, "watcher-tab")).toBe(1);
  expect(asked(watcher.name, "watcher-tab")).toBe(1);
  world.kill("owner-tab");
  await flush();
  expect(taken).toEqual([owner.name]);
  watcher.watch(owner.name);
  await flush();
  expect(asked(owner.name, "watcher-tab")).toBe(2);
  expect(taken).toEqual([owner.name, owner.name]);
  expect(logged).not.toHaveBeenCalled();
  watcher.dispose();
  owner.dispose();
});

it("a take-over that rejects releases the lock for the next and is logged once", async () => {
  const world = new World();
  const owner = ownerIn(world, "owner-tab", "pressing", async () => undefined);
  expect(await owner.held).toBe(true);
  const taken: string[] = [];
  const road = deferred();
  const watcherOne = ownerIn(world, "watcher-one", "waiting-one", async (who) => {
    taken.push(who);
    await road.promise;
  });
  const watcherTwo = ownerIn(world, "watcher-two", "waiting-two", async (who) => {
    taken.push(who);
  });
  watcherOne.watch(owner.name);
  watcherTwo.watch(owner.name);
  world.kill("owner-tab");
  await flush();
  expect(taken).toEqual([owner.name]);
  expect(logged).not.toHaveBeenCalled();
  road.fail(new Error("the take-over road is broken"));
  await flush();
  const said = JSON.stringify(logged.mock.calls);
  expect(said).toContain("screener.press.takeover");
  expect(said).not.toContain(owner.name);
  expect(logged).toHaveBeenCalledTimes(1);
  expect(taken).toEqual([owner.name, owner.name]);
  watcherOne.dispose();
  watcherTwo.dispose();
  owner.dispose();
});

it("dispose while the own lock still waits answers false and keeps no lock", async () => {
  const world = new World();
  const blocker = ownerIn(world, "blocker-tab", "pressing", async () => undefined);
  expect(await blocker.held).toBe(true);
  const late = ownerIn(world, "late-tab", "pressing", async () => undefined);
  await flush();
  expect(world.queued(late.name)).toBe(1);
  late.dispose();
  expect(await late.held).toBe(false);
  blocker.dispose();
  await flush();
  expect(world.queued(late.name)).toBe(0);
  expect(world.heldBy(late.name)).toBeUndefined();
  expect(logged).not.toHaveBeenCalled();
});

it("locks whose request throws answer false for held and never throw from watch", async () => {
  const broken: PressLocks = {
    request(): never {
      throw new Error("this runtime has no locks to give");
    },
  };
  const owner = createPressOwner({
    locks: broken,
    scope: SCOPE,
    id: "pressing",
    takeOver: async () => undefined,
  });
  expect(await owner.held).toBe(false);
  expect(() => owner.watch("someone-else")).not.toThrow();
  await flush();
  expect(logged).not.toHaveBeenCalled();
  owner.dispose();
  expect(logged).not.toHaveBeenCalled();
});

it("pressLocks answers null without navigator.locks and does not throw when reading it throws", () => {
  const had = Object.getOwnPropertyDescriptor(globalThis, "navigator");
  try {
    vi.stubGlobal("navigator", undefined);
    expect(pressLocks()).toBeNull();
    vi.stubGlobal("navigator", { locks: { request: "not a function" } });
    expect(pressLocks()).toBeNull();
    Object.defineProperty(globalThis, "navigator", {
      configurable: true,
      get(): unknown {
        throw new Error("reading the navigator is refused");
      },
    });
    expect(pressLocks()).toBeNull();
    const locks = {
      request(): undefined {
        return undefined;
      },
    };
    vi.stubGlobal("navigator", { locks });
    expect(pressLocks()).toBe(locks);
  } finally {
    vi.unstubAllGlobals();
    if (had !== undefined) Object.defineProperty(globalThis, "navigator", had);
  }
});
