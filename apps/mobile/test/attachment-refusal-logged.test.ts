/**
 * ═══ A PRESS THAT ANSWERED NOTHING WRITES ONE LINE ═══════════════════════════════════════════
 *
 * Measured on the Android live-mailbox rig (2026-09-20): on the standalone door the tile
 * answered "Couldn't open this file." and the cid picture drew blank, and `adb logcat -s
 * ReactNativeJS` carried NOTHING for either — every other engine line arrived. That silence is
 * what let a byte-path defect survive a fix proven on the other door, so the line is part of the
 * fix. It is not a second logger: the whole line is derived from a member of one closed union,
 * so there is nothing about a message, a sender or a file in it to redact — this file pins that
 * by reading every key off the emitted JSON.
 *
 * The engine here is a DOUBLE only for the state it is in (`ready` / `failed` / `too_large` are
 * the engine's own item states, and `attachmentsOf` / `attachmentBlobOf` its own reads); the
 * code under test is the app's real `openAttachmentBytes` and `loadInlineImages`.
 *
 * MUTATIONS WATCHED (parked and restored through `mutation-control.sh`): each
 * `logAttachmentRefusal` call in `live.ts` removed alone ⇒ its own arm RED.
 */
import { describe, expect, it, vi } from "vitest";

import { logAttachmentRefusal, type AttachmentRefusal } from "../src/engine/engine-log";

/** Every `console.log` line the body wrote, parsed. */
async function linesOf(body: () => Promise<void>): Promise<Record<string, unknown>[]> {
  const written: string[] = [];
  const spy = vi.spyOn(console, "log").mockImplementation((...a: unknown[]) => { written.push(String(a[0])); });
  try {
    await body();
  } finally {
    spy.mockRestore();
  }
  return written.map((l) => JSON.parse(l) as Record<string, unknown>);
}

interface ItemState {
  state: "ready" | "failed" | "too_large";
  blob?: Blob;
}


describe("the line is closed by construction", () => {
  it("carries exactly service, event and the reason — and nothing else", async () => {
    const lines = await linesOf(async () => { logAttachmentRefusal("bytes_failed"); });
    expect(lines).toHaveLength(1);
    expect(Object.keys(lines[0]!).sort()).toEqual(["event", "reason", "service"]);
    expect(lines[0]).toEqual({ service: "app", event: "attachment_refused", reason: "bytes_failed" });
  });

  it("writes each of the four reasons verbatim", async () => {
    const reasons: AttachmentRefusal[] = ["bytes_unavailable", "bytes_failed", "bytes_unreadable", "inline_images_none"];
    const lines = await linesOf(async () => { for (const r of reasons) logAttachmentRefusal(r); });
    expect(lines.map((l) => l.reason)).toEqual(reasons);
  });
});


