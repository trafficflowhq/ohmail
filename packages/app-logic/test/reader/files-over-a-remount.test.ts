/** @vitest-environment jsdom */
/**
 * A RELOAD OPENS THE LETTER AT ONCE and mounts the frame again, over the same engine, as the rest of the app
 * arrives. The pane of the second mount joins the ask for the letter's files that is on its way, so the end
 * of that ask belongs to it too, not only to the mount that made it and is gone.
 */
import { act, renderHook } from "@testing-library/react";
import { useEffect } from "react";
import { expect, it, vi } from "vitest";
import {
  MemoryMirrorStore,
  MutationRejectedError,
  OhmailEngine,
  type EngineAdapter,
} from "@ohmail/client-engine";
import { useMessageAttachments } from "@ohmail/app-logic/reader/attachments";

const LETTER = "excursion";

function usePane(engine: OhmailEngine, onUnshown?: (id: string) => void) {
  const files = useMessageAttachments(engine, null, {
    shell: "none",
    conversationOf: () => [],
    onDownloadAllFailed: () => undefined,
    onUnshown,
  });
  const hold = files?.hold;
  useEffect(() => hold?.(LETTER), [hold]);
  return files!;
}

it("keeps a letter's files when the ask of an earlier mount is answered", async () => {
  let asks = 0;
  let answer!: () => void;
  const answered = new Promise<void>((resolve) => (answer = resolve));
  const adapter = {
    listAttachments: async () => {
      asks += 1;
      await answered;
      return [
        {
          id: "list",
          filename: "Excursion list.pdf",
          contentType: "application/pdf",
          sizeBytes: 7,
          inline: false,
        },
      ];
    },
    fetchAttachment: async () => new Blob(),
  } as unknown as EngineAdapter;
  const engine = new OhmailEngine({ adapter, store: new MemoryMirrorStore() });

  const first = renderHook(() => usePane(engine));
  first.unmount();
  const second = renderHook(() => usePane(engine));
  await act(async () => answer());

  expect(second.result.current.itemsOf(LETTER)).toMatchObject({
    state: "ready",
    items: [{ filename: "Excursion list.pdf" }],
  });
  expect(asks).toBe(1);

  second.unmount();
  expect(engine.attachmentsOf(LETTER).state, "the last pane lets the list go").toBe("loading");
});

it("tells that a letter is no longer shown when its last pane goes, and not before", () => {
  const adapter = {
    listAttachments: async () => [],
    fetchAttachment: async () => new Blob(),
  } as unknown as EngineAdapter;
  const engine = new OhmailEngine({ adapter, store: new MemoryMirrorStore() });
  const unshown = vi.fn();
  const list = renderHook(() => usePane(engine, unshown));
  const reader = renderHook(() => usePane(engine, unshown));
  list.unmount();
  expect(unshown).not.toHaveBeenCalled();
  reader.unmount();
  expect(unshown.mock.calls).toEqual([[LETTER]]);
});

it("brings an invitation's details back with its files when a person tries again", async () => {
  let refused = true;
  const read: string[] = [];
  const adapter = {
    listAttachments: async () => {
      if (refused) throw new MutationRejectedError("busy", { status: 503, code: "server", retryable: true });
      return [
        { id: "ics", filename: "invite.ics", contentType: "text/calendar", sizeBytes: 9, inline: false },
      ];
    },
    fetchAttachment: async (id: string) => {
      read.push(id);
      return new Blob(["BEGIN:VCALENDAR"], { type: "text/calendar" });
    },
  } as unknown as EngineAdapter;
  const engine = new OhmailEngine({ adapter, store: new MemoryMirrorStore() });
  const pane = renderHook(() => usePane(engine));
  await act(async () => undefined);
  const failed = pane.result.current.itemsOf(LETTER);
  if (failed.state !== "failed") throw new Error(failed.state);
  refused = false;
  await act(async () => failed.onRetry());
  expect(pane.result.current.itemsOf(LETTER).state).toBe("ready");
  await vi.waitFor(() => expect(read, "the event was not read").toEqual(["ics"]));
});
