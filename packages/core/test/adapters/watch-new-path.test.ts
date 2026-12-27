import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { FolderWatch } from "../../src/adapters/imap-notify.js";

const { instances, state } = vi.hoisted(() => ({
  instances: [] as Array<{ emit(event: string): void }>,
  state: { paths: ["Work"] },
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
    write() {}
    close() {}
    async exec() {
      for (const path of state.paths) {
        this.untaggedHandlers.STATUS?.({
          attributes: [{ value: path }, [{ value: "MESSAGES" }, { value: "2" }]],
        });
      }
      return { next() {} };
    }
  }
  return { ImapFlow };
});

vi.mock("../../src/adapters/imap.js", () => ({
  decodeMailboxName: (name: string) => name,
  sessionUsesUtf8Names: () => true,
  resolveImapAuth: async () => ({}),
  imapFlowOptions: () => ({}),
}));

describe("mail filed into a folder first seen on a later connection", () => {
  let onChange: ReturnType<typeof vi.fn>;
  let watch: FolderWatch;

  beforeEach(() => {
    vi.useFakeTimers();
    onChange = vi.fn();
    instances.length = 0;
    state.paths = ["Work"];
    watch = new FolderWatch({
      config: {} as never,
      ignore: () => false,
      ownWrite: () => false,
      onChange,
      retryMs: 40,
      random: () => 0.5,
    });
  });

  afterEach(async () => {
    await watch.close();
    vi.useRealTimers();
  });

  it("asks for one visit when a folder is first seen after a reconnect", async () => {
    watch.start();
    await vi.advanceTimersByTimeAsync(200);
    expect(instances).toHaveLength(1);
    expect(onChange).toHaveBeenCalledTimes(0);
    instances[0]!.emit("close");
    state.paths = ["Work", "Travel"];
    await vi.advanceTimersByTimeAsync(189);
    expect(instances).toHaveLength(2);
    expect(onChange).toHaveBeenCalledTimes(0);
    await vi.advanceTimersByTimeAsync(1);
    expect(onChange).toHaveBeenCalledTimes(1);
  });

  it("routes every later STATUS through the one gate that owns the baseline", async () => {
    watch.start();
    await vi.advanceTimersByTimeAsync(200);
    instances[0]!.emit("close");
    state.paths = ["Work", "Travel"];
    await vi.advanceTimersByTimeAsync(190);
    expect(onChange).toHaveBeenCalledTimes(1);
    instances[1]!.emit("close");
    await vi.advanceTimersByTimeAsync(300);
    expect(instances).toHaveLength(3);
    expect(onChange).toHaveBeenCalledTimes(1);
  });
});