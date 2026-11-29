import { describe, expect, it, vi } from "vitest";
import { MemoryMirrorStore } from "@ohmail/client-engine";
import * as lifecycle from "../src/calendar/live-port";
import { mailWidgetRecord } from "../src/calendar/mail-widget-projection";
import type { EngineMessage } from "../src/state/surface";

const id = "p0000001";
const record = { unread: 1, waiting: 0, later: 0, rows: [{ at: 123, squares: "u", id: "letter-1" }], answers: [] };
const native = () => ({ setLive: vi.fn(async () => true), forget: vi.fn(async () => true), keepMail: vi.fn(async () => true) });

it("keeps a code letter's shortcut without exporting any of its display text", async () => {
  const store = new MemoryMirrorStore();
  await store.load();
  const date = "2026-11-28T09:00:00Z";
  const code = "269417";
  const messages = [
    { id: "code", subject: `Sign in with ${code}`, snippet: `Enter ${code} to continue`, category: "otp" as const },
    { id: "letter", subject: "A letter", snippet: "A body line that the design does not show", category: null },
  ];
  await store.applyChanges(messages.map(({ category, ...message }, i) => ({
    type: "message", op: "create", id: message.id, seq: i + 1, updatedAt: date,
    entity: {
      ...message, accountId: "acct", mailboxId: "mb", threadId: message.id, messageIdHeader: null,
      date, folder: "INBOX", placeDecided: true, unread: true, from: { name: "Studio", address: `member-${i}@example.test` },
      to: [], cc: [], labels: [], triage: null, updatedAt: date,
      hasAttachments: false, attachmentCount: 0, remoteContent: "none",
      sensitivity: { category, sensitive: category !== null, no_ai: false, no_forward: false, no_kb: false, priority: false },
    } as EngineMessage,
  })));
  const projected = mailWidgetRecord(store, true);
  expect(projected.rows.find(({ id }) => id === "code")).toMatchObject({ squares: "u" });
  expect(projected.rows.find(({ id }) => id === "code")).not.toHaveProperty("details");
  expect(projected.rows.find(({ id }) => id === "letter")?.details).toEqual({ sender: "Studio", subject: "A letter" });
  expect(JSON.stringify(projected)).not.toContain(code);
  expect(JSON.stringify(projected)).not.toContain("A body line");
});

describe("mail widget snapshot admission", () => {
  it("writes only the bounded projection of the verified pairing", async () => {
    const device = native();
    const admission = new lifecycle.CalendarAdmission();
    await admission.open(device, id);
    expect(await admission.keepMail(device, id, record)).toBe(true);
    expect(await admission.keepMail(device, "p0000002", record)).toBe(false);
    expect(await admission.keepMail(device, id, { ...record, subject: "Private" })).toBe(false);
    expect(device.keepMail.mock.calls).toEqual([[id, JSON.stringify(record)]]);
  });

  it("clears at lock and refuses a publication after sign-out", async () => {
    const device = native();
    const admission = new lifecycle.CalendarAdmission();
    await admission.open(device, id);
    const lock = admission.setAccessLocked(device, true);
    expect(await admission.keepMail(device, id, record)).toBe(false);
    await lock;
    expect(device.keepMail).not.toHaveBeenCalled();
    expect(device.setLive).toHaveBeenLastCalledWith(null);
    await admission.setAccessLocked(device, false);
    await admission.open(device, id);
    expect(await admission.keepMail(device, id, record)).toBe(true);
    await admission.revoke(device, id);
    expect(device.forget).toHaveBeenCalledWith(id);
    expect(await admission.keepMail(device, id, record)).toBe(false);
  });
});
