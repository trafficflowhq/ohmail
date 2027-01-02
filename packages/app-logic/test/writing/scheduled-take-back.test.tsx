/** @vitest-environment jsdom */
import { MutationRejectedError, type OhmailEngine } from "@ohmail/client-engine";
import type { ComposeAttachment, EngineDraft, EngineMutation } from "@ohmail/wire";
import { act, cleanup, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useScheduledTakeBack } from "../../src/writing/scheduled-take-back.js";

/**
 * A SCHEDULED LETTER TAKEN BACK: its files are had before its appointment is taken off, it is either still going out
 * or a draft and the person is told which, and one left unsent afterwards is said once to be waiting for them.
 */
const LETTER = {
  id: "later",
  mailboxId: "mb",
  subject: "Studio visit",
  body: "See you there",
  to: [],
  cc: [],
  bcc: [],
  status: "scheduled",
  sendAt: new Date(Date.now() + 6 * 3_600_000).toISOString(),
  sendFiles: 1,
} as unknown as EngineDraft;
const PLAN: ComposeAttachment = {
  filename: "plan.pdf",
  contentType: "application/pdf",
  contentBase64: "cGxhbg==",
};

function stand(
  over: { files?: () => Promise<ComposeAttachment[]>; cancel?: string; blocked?: boolean } = {},
) {
  const steps: string[] = [];
  const opened: EngineDraft[] = [];
  const said: { line: string; press?: () => void }[] = [];
  const held = new Map<string, ComposeAttachment[]>();
  let row: EngineDraft = LETTER;
  const replace = (draft: EngineDraft) => {
    row = draft;
  };
  let landed: ((r: { status: string }) => void) | undefined;
  const engine = {
    read: () => ({ get: () => row }),
    fetchScheduledFiles: async () => {
      steps.push("files");
      return (over.files ?? (async () => [PLAN]))();
    },
    updateRecoveredDraftFiles: async (_: string, files: ComposeAttachment[]) => {
      steps.push(files.length ? "kept" : "dropped");
    },
    mutate: async (m: EngineMutation, o?: { onSettled?: (r: { status: string }) => void }) => {
      steps.push(m.kind);
      const status = over.cancel ?? "confirmed";
      if (status === "confirmed") row = { ...LETTER, status: "draft", sendAt: null };
      if (status === "queued") landed = o?.onSettled;
      else o?.onSettled?.({ status });
      return { status };
    },
  } as unknown as OhmailEngine;
  const hook = renderHook(
    ({ editing }: { editing: string | null }) =>
      useScheduledTakeBack({
        engine,
        scope: "acc",
        editing,
        detaching: () => false,
        blocked: () => over.blocked === true,
        t: ((key: string) => key) as never,
        toast: ((line: string, o?: { onAction?: () => void }) => {
          said.push({ line, press: o?.onAction });
        }) as never,
        holdFiles: (id, files) => {
          if (files) held.set(id, files);
          else held.delete(id);
        },
        open: (d) => opened.push(d),
      }),
    { initialProps: { editing: null as string | null } },
  );
  const settle = () =>
    act(async () => {
      for (let i = 0; i < 5; i += 1) await Promise.resolve();
    });
  const land = async () => {
    row = { ...LETTER, status: "draft", sendAt: null };
    landed!({ status: "confirmed" });
    await settle();
  };
  return {
    hook,
    steps,
    opened,
    said,
    held,
    settle,
    land,
    replace,
    lines: () => said.map(({ line }) => line),
  };
}

beforeEach(() => localStorage.clear());
afterEach(cleanup);

describe("a scheduled letter taken back", () => {
  it("has its files in hand before the appointment goes, offers its time again and says once that it waits", async () => {
    const at = stand();
    at.hook.result.current.editScheduled(LETTER);
    await at.settle();
    expect(at.steps).toEqual(["files", "kept", "draft_schedule_cancel"]);
    expect(at.held.get(LETTER.id)).toEqual([PLAN]);
    expect(at.opened).toMatchObject([{ id: LETTER.id, status: "draft", sendAt: null }]);

    at.hook.rerender({ editing: LETTER.id });
    expect(at.hook.result.current.plannedBefore()).toBe(LETTER.sendAt);
    at.hook.rerender({ editing: null });
    at.hook.rerender({ editing: LETTER.id });
    at.hook.rerender({ editing: null });
    expect(at.lines()).toEqual(["drafts.scheduledTakenBack", "drafts.scheduledNowDraft"]);

    // Scheduled again and taken back again: said again.
    at.hook.result.current.editScheduled(LETTER);
    await at.settle();
    at.hook.rerender({ editing: LETTER.id });
    at.hook.rerender({ editing: null });
    expect(at.lines().slice(2)).toEqual(["drafts.scheduledTakenBack", "drafts.scheduledNowDraft"]);
  });

  it.each([
    ["come back", async (): Promise<ComposeAttachment[]> => [PLAN]],
    [
      "do not come back",
      async (): Promise<ComposeAttachment[]> => {
        throw new MutationRejectedError("no longer scheduled", { code: "conflict" });
      },
    ],
  ])("cancels at once while its files are on their way, and says it when they %s", async (how, files) => {
    let go = (): void => undefined;
    const at = stand({
      files: () =>
        new Promise<void>((resolve) => {
          go = resolve;
        }).then(files),
    });
    at.hook.result.current.cancelSchedule(LETTER.id);
    await at.settle();
    expect(at.steps).toEqual(["files", "draft_schedule_cancel"]);
    expect(at.lines()).toEqual(["drafts.scheduleCancelled"]);

    go();
    await at.settle();
    expect(at.held.has(LETTER.id)).toBe(how === "come back");
    expect(at.lines().slice(1)).toEqual(
      how === "come back" ? [] : ["drafts.scheduleCancelled drafts.filesNotKeptNote"],
    );
  });

  it("lets Cancel send overtake an Edit that waits for the files, and opens nothing", async () => {
    const at = stand({ files: () => new Promise(() => undefined) });
    at.hook.result.current.editScheduled(LETTER);
    await at.settle();
    expect(at.steps).toEqual(["files"]);
    at.hook.result.current.cancelSchedule(LETTER.id);
    await at.settle();
    expect(at.steps).toEqual(["files", "draft_schedule_cancel"]);
    expect(at.lines()).toEqual(["drafts.scheduleCancelled"]);
    expect(at.opened).toEqual([]);

    // Scheduled again while those files are still on their way: the press counts again.
    at.hook.result.current.cancelSchedule(LETTER.id);
    await at.settle();
    expect(at.steps.filter((step) => step === "draft_schedule_cancel")).toHaveLength(2);
  });

  it("does not take back a replacement that arrived while Edit fetched files", async () => {
    const first = { ...LETTER, scheduleRevision: "first" };
    const at = stand();
    at.replace(first);
    at.hook.result.current.editScheduled(first);
    at.replace({ ...first, scheduleRevision: "second" });
    await at.settle();
    expect(at.steps).toEqual(["files"]);
    expect(at.opened).toEqual([]);
  });

  it("takes the appointment off first when Edit is pressed in the last minute", async () => {
    const at = stand({ files: () => new Promise(() => undefined) });
    at.hook.result.current.editScheduled({
      ...LETTER,
      sendAt: new Date(Date.now() + 5_000).toISOString(),
    });
    await at.settle();
    expect(at.steps).toEqual(["files", "draft_schedule_cancel"]);
  });

  it("says that a letter is a draft now when a cancel that waited for a connection lands", async () => {
    const at = stand({ cancel: "queued" });
    const opening = vi.fn();
    at.hook.result.current.editScheduled(LETTER, opening);
    await at.settle();
    await at.land();
    expect(at.lines()).toEqual(["drafts.scheduleCancelQueued", "drafts.scheduledNowDraft"]);
    expect(at.opened).toEqual([]);
    expect(opening).not.toHaveBeenCalled();
  });

  it("asks while the letter still goes out when its files cannot be had, and takes it back only on that press", async () => {
    const at = stand({
      files: async () => {
        throw new MutationRejectedError("no network", { code: "network", retryable: true });
      },
    });
    at.hook.result.current.editScheduled(LETTER);
    await at.settle();
    expect(at.steps).toEqual(["files"]);
    expect(at.lines()).toEqual(["drafts.scheduledFilesUnread"]);
    expect(at.opened).toEqual([]);

    at.said[0]!.press!();
    await at.settle();
    expect(at.steps).toEqual(["files", "draft_schedule_cancel"]);
    expect(at.opened).toHaveLength(1);
  });

  it.each([
    ["rolled_back", "drafts.scheduleCancelTooLate"],
    ["queued", "drafts.scheduleCancelQueued"],
  ])("opens nothing over a letter that still goes out (%s), and says so", async (cancel, line) => {
    const at = stand({ cancel });
    at.hook.result.current.editScheduled(LETTER);
    await at.settle();
    expect(at.opened).toEqual([]);
    expect(at.lines()).toEqual([line]);
    expect(at.held.has(LETTER.id), "files are kept only for a cancel that may still land").toBe(
      cancel === "queued",
    );
  });

  it("cancels nothing when another reply stands in the way of the edit", async () => {
    const at = stand({ blocked: true });
    act(() => at.hook.result.current.editScheduled(LETTER));
    await at.settle();
    expect(at.steps).toEqual([]);
    expect(at.opened).toEqual([]);
    expect(at.lines()).toEqual(["drafts.heldReopenBlocked"]);
  });
});
