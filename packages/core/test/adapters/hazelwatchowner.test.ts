import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { FolderWatch } from "../../src/adapters/imap-notify.js";

const { instances } = vi.hoisted(() => ({
  instances: [] as Array<{
    emit(event: string): void;
    untaggedHandlers: Record<string, ((untagged: { attributes?: unknown }) => void) | null>;
  }>,
}));

vi.mock("imapflow", async () => {
  const { EventEmitter } = await import("node:events");
  class ImapFlow extends EventEmitter {
    capabilities = new Set(["NOTIFY", "CONDSTORE"]);
    untaggedHandlers: Record<string, ((untagged: { attributes?: unknown }) => void) | null> = {};
    constructor() {
      super();
      instances.push(this);
    }
    async connect() {}
    async noop() {}
    async logout() {}
    write() {} close() {}
    async exec(): Promise<{ next(): void }> {
      return { next() {} };
    }
  }
  return { ImapFlow };
});

vi.mock("../../src/adapters/imap.js", () => ({
  decodeMailboxName: (name: string) => name, sessionUsesUtf8Names: () => true,
  resolveImapAuth: async () => ({}), imapFlowOptions: () => ({}),
}));

describe("a late count from the connection the watch replaced", () => {
  let onChange: ReturnType<typeof vi.fn>;
  let onEvent: ReturnType<typeof vi.fn>;
  let watch: FolderWatch;

  beforeEach(() => {
    vi.useFakeTimers();
    onChange = vi.fn();
    onEvent = vi.fn();
    instances.length = 0;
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

  it("spends no visit on the stale count and one on the count from the live connection", async () => {
    watch.start();
    await vi.advanceTimersByTimeAsync(0);
    instances[0]!.emit("close");
    await vi.advanceTimersByTimeAsync(40);
    expect(instances).toHaveLength(2);
    instances[1]!.untaggedHandlers.STATUS?.({
      attributes: [{ value: "Work" }, [{ value: "MESSAGES" }, { value: "1" }]],
    });
    await vi.advanceTimersByTimeAsync(5);
    expect(onChange).toHaveBeenCalledTimes(1);
    onChange.mockClear();
    onEvent.mockClear();
    // The closed connection's handler still fires late; its count must change nothing.
    instances[0]!.untaggedHandlers.STATUS?.({
      attributes: [{ value: "Work" }, [{ value: "MESSAGES" }, { value: "2" }]],
    });
    await vi.advanceTimersByTimeAsync(5);
    expect(onChange).not.toHaveBeenCalled();
    expect(onEvent).not.toHaveBeenCalledWith("notice");
    const staleEvents = [...onEvent.mock.calls];
    const staleVisits = onChange.mock.calls.length;
    onChange.mockClear();
    onEvent.mockClear();
    instances[1]!.untaggedHandlers.STATUS?.({
      attributes: [{ value: "Work" }, [{ value: "MESSAGES" }, { value: "2" }]],
    });
    await vi.advanceTimersByTimeAsync(5);
    expect(staleEvents).toEqual([]);
    expect(staleVisits).toBe(0);
    expect(onEvent).toHaveBeenCalledWith("change");
    expect(onChange).toHaveBeenCalledTimes(1);
  });
});