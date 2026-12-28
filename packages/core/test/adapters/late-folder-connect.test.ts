import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { FolderWatch } from "../../src/adapters/imap-notify.js";

const { instances, connectHold } = vi.hoisted(() => ({
  instances: [] as Array<{
    emit(event: string): void;
    capabilities: Set<string>;
    untaggedHandlers: Record<string, ((untagged: { attributes?: unknown }) => void) | null>;
  }>,
  connectHold: { current: null as null | { resolve(): void; reject(err: unknown): void } },
}));

vi.mock("imapflow", async () => {
  const { EventEmitter } = await import("node:events");
  class ImapFlow extends EventEmitter {
    capabilities: Set<string> = new Set(["NOTIFY", "CONDSTORE"]);
    untaggedHandlers: Record<string, ((untagged: { attributes?: unknown }) => void) | null> = {};
    constructor() {
      super();
      instances.push(this);
    }
    async connect() {
      // Only the first connection hangs, until the test settles it by hand.
      if (instances.length !== 1 || connectHold.current) return;
      await new Promise<void>((resolve, reject) => {
        connectHold.current = { resolve, reject };
      });
    }
    async noop() {}
    async logout() {}
    write() {}
    close() {}
    async exec() {
      return { next() {} };
    }
  }
  return { ImapFlow };
});

vi.mock("../../src/adapters/imap.js", () => ({
  decodeMailboxName: (name: string) => name, sessionUsesUtf8Names: () => true,
  resolveImapAuth: async () => ({}), imapFlowOptions: () => ({}),
}));

describe("a late finish from a replaced watch connection", () => {
  let onChange: ReturnType<typeof vi.fn>;
  let onEvent: ReturnType<typeof vi.fn>;
  let watch: FolderWatch;

  beforeEach(() => {
    vi.useFakeTimers();
    onChange = vi.fn();
    onEvent = vi.fn();
    instances.length = 0;
    connectHold.current = null;
    watch = new FolderWatch({
      config: {} as never,
      ignore: () => false,
      ownWrite: () => false,
      onChange,
      onEvent,
      retryMs: 40,
      random: () => 0.5,
      debounceMs: 5,
    });
  });

  afterEach(async () => {
    await watch.close();
    vi.useRealTimers();
  });

  const eventCount = (name: string) =>
    onEvent.mock.calls.filter(([event]: [string]) => event === name).length;

  it("ignores a late success from the connection already replaced", async () => {
    watch.start();
    await vi.advanceTimersByTimeAsync(0);
    instances[0]!.emit("close");
    await vi.advanceTimersByTimeAsync(40);
    expect(instances).toHaveLength(2);
    instances[0]!.capabilities.clear();
    connectHold.current!.resolve();
    await vi.advanceTimersByTimeAsync(0);
    instances[1]!.untaggedHandlers.STATUS?.({
      attributes: [{ value: "Work" }, [{ value: "MESSAGES" }, { value: "2" }]],
    });
    await vi.advanceTimersByTimeAsync(5);
    expect(onChange).toHaveBeenCalledTimes(1);
    expect(onEvent).not.toHaveBeenCalledWith("unsupported");
  });

  it("does not retry a late dial failure from the connection already replaced", async () => {
    watch.start();
    await vi.advanceTimersByTimeAsync(0);
    instances[0]!.emit("close");
    await vi.advanceTimersByTimeAsync(40);
    connectHold.current!.reject(new Error("late dial"));
    await vi.advanceTimersByTimeAsync(100);
    expect(instances).toHaveLength(2);
    expect(eventCount("opened")).toBe(1);
  });

  it("counts a dial that fails after its own close, and retries it once", async () => {
    watch.start();
    await vi.advanceTimersByTimeAsync(0);
    instances[0]!.emit("close");
    connectHold.current!.reject(new Error("refused"));
    await vi.advanceTimersByTimeAsync(0);
    expect(eventCount("failed")).toBe(1);
    await vi.advanceTimersByTimeAsync(100);
    expect(instances).toHaveLength(2);
  });

  it("still retries when the connection that is current fails to dial", async () => {
    watch.start();
    await vi.advanceTimersByTimeAsync(0);
    connectHold.current!.reject(new Error("late dial"));
    await vi.advanceTimersByTimeAsync(0);
    await vi.advanceTimersByTimeAsync(40);
    expect(instances).toHaveLength(2);
    expect(eventCount("opened")).toBe(1);
  });
});
