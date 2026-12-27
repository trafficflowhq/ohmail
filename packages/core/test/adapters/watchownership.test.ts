import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { FolderWatch } from "../../src/adapters/imap-notify.js";

const { instances, gates } = vi.hoisted(() => ({
  instances: [] as Array<{
    emit(event: string): void;
    untaggedHandlers: Record<string, ((untagged: { attributes?: unknown }) => void) | null>;
  }>,
  gates: [] as Array<{ reject(err: unknown): void; promise: Promise<{ next(): void }> }>,
}));

vi.mock("imapflow", async () => {
  const { EventEmitter } = await import("node:events");
  class ImapFlow extends EventEmitter {
    capabilities = new Set(["NOTIFY", "CONDSTORE"]);
    untaggedHandlers: Record<string, ((untagged: { attributes?: unknown }) => void) | null> = {};
    private readonly index: number;
    constructor() {
      super();
      this.index = instances.length;
      instances.push(this);
    }
    async connect() {}
    async noop() {}
    async logout() {}
    write() {} close() {}
    exec(): Promise<{ next(): void }> {
      const gate = gates[this.index];
      return gate ? gate.promise : Promise.resolve({ next() {} });
    }
  }
  return { ImapFlow };
});

vi.mock("../../src/adapters/imap.js", () => ({
  decodeMailboxName: (name: string) => name, sessionUsesUtf8Names: () => true,
  resolveImapAuth: async () => ({}), imapFlowOptions: () => ({}),
}));

function hold(): { reject(err: unknown): void; promise: Promise<{ next(): void }> } {
  let reject!: (err: unknown) => void;
  const promise = new Promise<{ next(): void }>((_resolve, rej) => { reject = rej; });
  return { reject, promise };
}

describe("a stale NO answer arrives after the watch already reconnected", () => {
  let onChange: ReturnType<typeof vi.fn>;
  let onEvent: ReturnType<typeof vi.fn>;
  let watch: FolderWatch;

  beforeEach(() => {
    vi.useFakeTimers();
    onChange = vi.fn();
    onEvent = vi.fn();
    instances.length = 0;
    gates.length = 0;
    gates.push(hold());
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

  it("still asks for a visit after the second connection is up", async () => {
    watch.start();
    await vi.advanceTimersByTimeAsync(0);
    instances[0]!.emit("close");
    await vi.advanceTimersByTimeAsync(40);
    expect(instances).toHaveLength(2);
    gates[0]!.reject({ responseStatus: "NO" });
    await vi.advanceTimersByTimeAsync(0);
    instances[1]!.untaggedHandlers.STATUS?.({
      attributes: [{ value: "Work" }, [{ value: "MESSAGES" }, { value: "2" }]],
    });
    await vi.advanceTimersByTimeAsync(5);
    expect(onChange).toHaveBeenCalledTimes(1);
    expect(onEvent).not.toHaveBeenCalledWith("refused");
  });

  it("still stops for good when the current connection is refused", async () => {
    watch.start();
    await vi.advanceTimersByTimeAsync(0);
    gates[0]!.reject({ responseStatus: "NO" });
    await vi.advanceTimersByTimeAsync(100);
    const refusals = onEvent.mock.calls.filter(([name]: [string]) => name === "refused");
    expect(refusals).toHaveLength(1);
    expect(instances).toHaveLength(1);
  });
});