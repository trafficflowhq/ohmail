/** @vitest-environment jsdom */
/** A retry during download-all must save the failed file, not preview it, while the next downloads. */
import { afterEach, describe, expect, it, vi } from "vitest";
import { act, renderHook } from "@testing-library/react";
import type { EngineAdapter, OhmailEngine } from "@ohmail/client-engine";
import { OhmailEngine } from "@ohmail/client-engine";
import { useMessageAttachments } from "../../src/reader/attachments.js";

type Item = Extract<ReturnType<OhmailEngine["attachmentsOf"]>, { state: "ready" }>["items"][number];
type DeliverOpts = { after?: Promise<unknown> };
const pdf = {
  mimeType: "application/pdf",
  sizeBytes: 5,
  state: "idle" as const,
  inline: false,
  contentId: null,
};
function adapter(): EngineAdapter {
  return {
    sync: async () => ({ changes: [], cursor: "1", hasMore: false }) as never,
    mutate: async () => ({ changes: [], seq: null }),
    fetchBody: async () => null,
    listAttachments: async () => [],
    fetchAttachment: async (id: string) => new Blob([id], { type: "application/pdf" }),
  } as unknown as EngineAdapter;
}
let saves: string[];
let mounted: { unmount: () => void } | null = null;

function mount() {
  saves = [];
  const engine = new OhmailEngine({ adapter: adapter() });
  const first = { id: "att-a", filename: "a.pdf", ...pdf };
  const second = { id: "att-b", filename: "b.pdf", ...pdf };
  vi.spyOn(engine, "attachmentsOf").mockReturnValue({ state: "ready", items: [first, second] });
  const open = vi.spyOn(engine, "openAttachment").mockResolvedValue(undefined);
  let started!: () => void;
  let release!: () => void;
  const began = new Promise<void>((r) => (started = r));
  const gate = new Promise<void>((r) => (release = r));
  vi.spyOn(engine, "deliverAttachment").mockImplementation(
    async <T,>(_id: string, att: string, give: (part: Item) => T | Promise<T>, o: DeliverOpts = {}) => {
      await o.after?.catch(() => {});
      if (att === "att-b") {
        started();
        await gate;
        Object.assign(second, { state: "ready" });
        return give(second);
      }
      if (first.state === "idle") {
        Object.assign(first, { state: "failed", code: "network", retryable: true });
        return undefined;
      }
      Object.assign(first, { state: "ready" });
      return give(first);
    },
  );
  const shell = {
    save: async (attachmentId: string) => (saves.push(attachmentId), true as const),
    stage: vi.fn(),
  };
  const hook = renderHook(() =>
    useMessageAttachments(engine, null, { shell, conversationOf: () => [], onDownloadAllFailed: vi.fn() }),
  );
  mounted = hook;
  return { chrome: hook.result.current!, open, began, release };
}

afterEach(() => {
  if (mounted) act(() => mounted!.unmount());
  mounted = null;
  vi.restoreAllMocks();
});

describe("try again during a download-all", () => {
  it("saves the failed file when try again is pressed while the next still downloads", async () => {
    const { chrome, open, began, release } = mount();
    act(() => chrome.downloadAll("cedar"));
    await act(async () => began);
    await act(async () => Promise.resolve());
    act(() => chrome.ensure("cedar", "att-a", { retry: true }));
    await act(async () => Promise.resolve());
    expect(saves).toEqual(["att-a"]);
    expect(open).not.toHaveBeenCalled();
    await act(async () => release());
    expect(saves).toEqual(["att-a", "att-b"]);
  });
  it("still previews when the press also shows the look", async () => {
    const { chrome, open, began, release } = mount();
    act(() => chrome.downloadAll("cedar"));
    await act(async () => began);
    await act(async () => Promise.resolve());
    act(() => chrome.ensure("cedar", "att-a", { retry: true, view: true }));
    await act(async () => release());
    expect(open).toHaveBeenCalledTimes(1);
    expect(open).toHaveBeenCalledWith("cedar", "att-a", { retry: true, view: true });
    expect(saves).toEqual(["att-b"]);
  });
});
