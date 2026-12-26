/** @vitest-environment jsdom */
/**
 * A person who puts the save picker away is not told the mailbox failed. Every listed part
 * cancelled: nothing to say. A shell refusal of the save itself: the press still says it.
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import { act, renderHook } from "@testing-library/react";
import type { EngineAdapter, OhmailEngine } from "@ohmail/client-engine";
import { OhmailEngine } from "@ohmail/client-engine";
import { useMessageAttachments } from "../../src/reader/attachments.js";

type SaveAnswer = true | false | "not-saved" | "no-downloads-folder";
type Chrome = NonNullable<ReturnType<typeof useMessageAttachments>>;

function adapter(): EngineAdapter {
  return {
    sync: async () => ({ changes: [], cursor: "1", hasMore: false }) as never,
    mutate: async () => ({ changes: [], seq: null }),
    fetchBody: async () => null,
    listAttachments: async () => [
      { id: "att-a", filename: "a.txt", contentType: "text/plain", sizeBytes: 5, inline: false },
      { id: "att-b", filename: "b.txt", contentType: "text/plain", sizeBytes: 5, inline: false },
    ],
    fetchAttachment: async (id: string) => new Blob([id], { type: "text/plain" }),
    fetchAllAttachments: async () => new Blob(["PK"], { type: "application/zip" }),
  } as unknown as EngineAdapter;
}

let engine: OhmailEngine;
let saves: string[];
const failedSpy = vi.fn(),
  refusedSpy = vi.fn(),
  savedSpy = vi.fn();
let mounted: { unmount: () => void } | null = null;

async function mount(answer: () => Promise<SaveAnswer>) {
  saves = [];
  engine = new OhmailEngine({ adapter: adapter() });
  await engine.loadAttachments("cedar");
  const shell = {
    save: async (attachmentId: string, _filename: string) => {
      saves.push(attachmentId);
      return answer();
    },
  };
  const hook = renderHook(() =>
    useMessageAttachments(engine, null, {
      shell,
      conversationOf: () => [],
      onDownloadAllFailed: failedSpy,
      onSavedToDownloads: savedSpy,
      onSaveRefused: refusedSpy,
    }),
  );
  mounted = hook;
  return hook;
}

afterEach(() => {
  if (mounted) act(() => mounted!.unmount());
  mounted = null;
  failedSpy.mockClear();
  refusedSpy.mockClear();
  savedSpy.mockClear();
  vi.restoreAllMocks();
});

async function pressAll(hook: { result: { current: Chrome | undefined } }) {
  await act(async () => {
    hook.result.current!.downloadAll("cedar");
  });
  await vi.waitFor(async () => {
    await act(async () => {
      await Promise.resolve();
    });
    expect(saves.length).toBe(2);
    expect(hook.result.current!.downloadingAll("cedar")).toBe(false);
  });
}

describe("a download-all where every save picker is put away", () => {
  it("says nothing when the person cancelled every save", async () => {
    const hook = await mount(async () => false);
    await pressAll(hook);
    expect(saves).toEqual(["att-a", "att-b"]);
    expect(failedSpy).not.toHaveBeenCalled();
    expect(refusedSpy).not.toHaveBeenCalled();
    expect(savedSpy).not.toHaveBeenCalled();
  });

  it("still tells when the shell itself refused the save, twice", async () => {
    const hook = await mount(async () => "not-saved");
    await pressAll(hook);
    expect(refusedSpy).toHaveBeenCalledTimes(1);
    expect(refusedSpy).toHaveBeenCalledWith("not-saved", 2);
    expect(failedSpy).not.toHaveBeenCalled();
    expect(savedSpy).not.toHaveBeenCalled();
  });
});
