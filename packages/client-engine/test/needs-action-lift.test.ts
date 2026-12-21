import type { EngineMessage } from "@ohmail/wire";
import { describe, expect, it } from "vitest";
import {
  actionIds, actionOriginOf, actionView, isInAction, isLifted, ohboxView, placeViewOf, readsPartition, receiptsByDay,
  screenerSegments, withSettledLifts, type EntityReader,
} from "@ohmail/client-engine";

/**
 * ACTION ON THIS DEVICE (Needs action in code). A letter the check lifted stands in the place Action and
 * nowhere else: News, Receipts and Screened out leave it out, and so does the Ohbox. New and Earlier follow
 * the letter's own read flag; Park, Later and Resurface hold it out as the Ohbox does. A press here (Not
 * action, Move to its own place, Off) settles it at once, before the server's record follows, and Undo puts it
 * back; a letter moved away reads without its lift.
 */

const AT = new Date(Date.UTC(2026, 8, 11, 8)).toISOString();

function letter(p: Partial<EngineMessage> & { id: string }): EngineMessage {
  return {
    accountId: "a", mailboxId: "mb", threadId: null, messageIdHeader: null,
    subject: `s-${p.id}`, from: { name: "N", address: `${p.id}@example.invalid` },
    to: [], cc: [], date: AT, arrivedAt: AT,
    folder: "INBOX", snippet: "", unread: true, hasAttachments: false, attachmentCount: 0,
    sensitivity: { sensitive: false, category: null, no_ai: false, no_forward: false, no_kb: false, priority: false },
    triage: null, labels: [], remoteContent: "none", updatedAt: AT,
    ...p,
  } as EngineMessage;
}

function readerOf(messages: EngineMessage[], version: () => number = () => 1, extra: Record<string, unknown[]> = {}): EntityReader {
  const byType: Record<string, unknown[]> = { message: messages, ...extra };
  return {
    list: <T,>(type: string) => (byType[type] ?? []) as T[],
    get: <T,>(type: string, id: string) =>
      (byType[type] ?? []).find((e) => (e as { id?: string }).id === id) as T | undefined,
    entries: <T,>(type: string) =>
      (byType[type] ?? []).map((entity, i) => ({ id: (entity as { id: string }).id, entity: entity as T, seq: i })),
    version,
    stampOf: () => version(),
    stampExcept: () => version(),
  } as unknown as EntityReader;
}

const LIFT = { reason: "Payment for your workspace failed", deadline: null };
const inNews = (id: string, p: Partial<EngineMessage> = {}) =>
  letter({ id, folder: "ohmail/News", needsAction: { ...LIFT, place: "ohmail/News" }, ...p });

const ohboxIds = (view: ReturnType<typeof ohboxView>): string[] =>
  [...view.resurfaced, ...view.newForYou, ...view.previouslySeen].map((m) => m.id).sort();
const actionOf = (reader: EntityReader, o?: Parameters<typeof actionView>[1]) => {
  const v = actionView(reader, o);
  return { fresh: v.fresh.map((m) => m.id), earlier: v.earlier.map((m) => m.id), unread: v.unread };
};
const newsIds = (reader: EntityReader, keepOpen?: string | null) => {
  const p = readsPartition(reader, keepOpen);
  return [...p.fresh, ...p.seen].map((m) => m.id).sort();
};

describe("one letter, one place", () => {
  const lifted = inNews("lifted");
  const quiet = letter({ id: "quiet", folder: "ohmail/News" });
  const receipt = letter({
    id: "receipt", folder: "ohmail/Receipts", needsAction: { ...LIFT, place: "ohmail/Receipts" },
  });
  const own = letter({ id: "inbox", folder: "INBOX" });

  it("a lifted letter stands in Action, and not in the Ohbox, News or Receipts", () => {
    const reader = readerOf([lifted, quiet, receipt, own]);
    expect(actionOf(reader)).toEqual({ fresh: ["receipt", "lifted"], earlier: [], unread: 2 });
    expect(ohboxIds(ohboxView(reader))).toEqual(["inbox"]);
    expect(newsIds(reader)).toEqual(["quiet"]);
    expect(readsPartition(reader).newCount).toBe(1);
    expect(receiptsByDay(reader, new Date(AT)).flatMap((g) => g.items.map((m) => m.id))).toEqual([]);
    expect([...actionIds(reader)].sort()).toEqual(["lifted", "receipt"]);
    expect(isInAction(reader, "lifted")).toBe(true);
    expect(isInAction(reader, "quiet")).toBe(false);
  });

  it("Screened out leaves it out too", () => {
    const screened = letter({
      id: "screened", folder: "ohmail/Screened", from: { name: "S", address: "billing@paperbird.example" },
      needsAction: { ...LIFT, place: "ohmail/Screened" },
    });
    const other = letter({ id: "other", folder: "ohmail/Screened", from: { name: "O", address: "news@other.example" } });
    const reader = readerOf([screened, other]);
    expect(screenerSegments(reader, new Date(AT), "en", "UTC", []).screenedOut.map((s) => s.id)).toEqual(["other"]);
    expect(actionOf(reader).fresh).toEqual(["screened"]);
  });

  it("names its origin and, for a search row, the place Action while it is lifted", () => {
    const reader = readerOf([lifted, quiet, receipt]);
    expect(actionOriginOf(lifted)).toBe("reads");
    expect(actionOriginOf(receipt)).toBe("receipts");
    expect(placeViewOf(reader, lifted)).toBe("action");
    expect(placeViewOf(reader, quiet)).toBe("reads");
    // A row the mirror does not hold (a History or Search page past the window) is in its origin.
    expect(placeViewOf(reader, inNews("older"))).toBe("reads");
  });

  it("scopes to one mailbox", () => {
    const elsewhere = inNews("elsewhere", { mailboxId: "mb2" });
    const reader = readerOf([lifted, elsewhere]);
    expect(actionOf(reader, { mailboxId: "mb2" }).fresh).toEqual(["elsewhere"]);
    expect(actionOf(reader).fresh.sort()).toEqual(["elsewhere", "lifted"]);
  });
});

describe("New and Earlier, per letter", () => {
  it("unread stands under New and counts; read stands under Earlier and does not", () => {
    const reader = readerOf([inNews("unread"), inNews("read", { unread: false })]);
    expect(actionOf(reader)).toEqual({ fresh: ["unread"], earlier: ["read"], unread: 1 });
  });

  it("a later letter of the same conversation stays in its place unless lifted itself", () => {
    const first = inNews("first", { threadId: "t" });
    const later = letter({ id: "later", folder: "ohmail/News", threadId: "t" });
    const reader = readerOf([first, later]);
    expect(actionOf(reader).fresh).toEqual(["first"]);
    expect(newsIds(reader)).toEqual(["later"]);
  });

  it("the letter being read stays under New until it is left", () => {
    const read = inNews("open", { unread: false });
    expect(actionOf(readerOf([read]), { openHeld: "open" })).toEqual({ fresh: ["open"], earlier: [], unread: 0 });
    expect(actionOf(readerOf([read]))).toEqual({ fresh: [], earlier: ["open"], unread: 0 });
  });

  it("a letter open in News when it is lifted stays listed there until it is left", () => {
    const reader = readerOf([inNews("open"), letter({ id: "quiet", folder: "ohmail/News" })]);
    expect(newsIds(reader, "open")).toEqual(["open", "quiet"]);
    expect(newsIds(reader)).toEqual(["quiet"]);
  });
});

describe("away is away", () => {
  const triage = (state: string) => ({ state, setAt: AT, updatedAt: AT }) as unknown as EngineMessage["triage"];

  it("parked, Later and waiting-to-resurface letters are not in Action and not counted", () => {
    const parked = inNews("parked", { triage: triage("set_aside") });
    const later = inNews("later", { triage: triage("reply_later") });
    const due = inNews("due", { triage: triage("bubbled_up") });
    const reader = readerOf([parked, later, due, inNews("here")]);
    expect(actionOf(reader)).toEqual({ fresh: ["here"], earlier: [], unread: 1 });
  });

  it("a letter come back from Resurface stands under New in Action, not in the Ohbox's Resurfaced", () => {
    const back = inNews("back", { unread: false, triage: triage("resurfaced") });
    const reader = readerOf([back, letter({ id: "inbox" })]);
    expect(actionOf(reader).fresh).toEqual(["back"]);
    expect(ohboxIds(ohboxView(reader))).toEqual(["inbox"]);
  });
});

describe("settled here, moved away", () => {
  const own = letter({ id: "inbox", folder: "INBOX" });

  it("leaves Action for its place when this device settles it, and comes back on Undo", () => {
    let version = 1;
    const settled = new Map<string, string>();
    const reader = withSettledLifts(readerOf([inNews("lifted"), own], () => version), settled);
    expect(actionOf(reader).fresh).toEqual(["lifted"]);
    settled.set("lifted", "");
    version++;
    expect(actionOf(reader).fresh).toEqual([]);
    expect(newsIds(reader)).toEqual(["lifted"]);
    const stripped = reader.get<EngineMessage>("message", "lifted");
    expect(stripped && isLifted(stripped)).toBe(false);
    settled.delete("lifted");
    version++;
    expect(actionOf(reader).fresh).toEqual(["lifted"]);
  });

  it("shows a lift reopened on another device again, though this device settled it before", () => {
    const opened = new Date(Date.UTC(2026, 8, 11, 9)).toISOString();
    const reopened = new Date(Date.UTC(2026, 8, 11, 10)).toISOString();
    const first = inNews("lifted", { needsAction: { ...LIFT, place: "ohmail/News", openedAt: opened } });
    const settled = new Map([["lifted", opened]]);
    expect(actionOf(withSettledLifts(readerOf([first, own], () => 1), settled)).fresh).toEqual([]);
    const again = { ...first, needsAction: { ...LIFT, place: "ohmail/News", openedAt: reopened } };
    expect(actionOf(withSettledLifts(readerOf([again, own], () => 2), settled)).fresh).toEqual(["lifted"]);
  });

  it("leaves Action when it is moved anywhere else: To Ohbox, deleted, Spam, archived, filed", () => {
    for (const folder of ["INBOX", "Trash", "Junk", "Archive", "ohmail/Quarantine", "Projects/Paperbird"]) {
      const moved = inNews("moved", { folder });
      expect(actionOf(readerOf([moved, own])).fresh, folder).toEqual([]);
      expect(isLifted(moved), folder).toBe(false);
    }
  });

  it("a copy that never knew its place stands only in News, Receipts or Screened out, never in Spam", () => {
    expect(isLifted(letter({ id: "x", folder: "ohmail/Quarantine", needsAction: LIFT }))).toBe(false);
    expect(isLifted(letter({ id: "y", folder: "ohmail/Receipts", needsAction: LIFT }))).toBe(true);
  });

  it("hands back unlifted letters and lists with nothing to take off by identity", () => {
    const reader = withSettledLifts(readerOf([inNews("lifted"), own]), new Map([["lifted", ""]]));
    expect(reader.get("message", "inbox")).toBe(own);
    const inner = readerOf([own, inNews("lifted")]);
    const rows = inner.list<EngineMessage>("message");
    expect(withSettledLifts({ ...inner, list: <T,>() => rows as unknown as T[] }, new Map()).list("message")).toBe(rows);
  });
});

it("putting a flagged letter away keeps it out of the News count and list", () => {
  const away = inNews("action-away", {
    triage: { messageId: "action-away", state: "set_aside", setAt: AT, updatedAt: AT, bubbleUpAt: null },
  });
  const reader = readerOf([away, inNews("standing"), letter({ id: "origin-control", folder: "ohmail/News" })]);
  expect(actionOf(reader)).toEqual({ fresh: ["standing"], earlier: [], unread: 1 });
  expect(newsIds(reader)).toEqual(["origin-control"]);
  expect(readsPartition(reader).newCount).toBe(1);
});

it("keeps a bounded number of Action lists as different letters are held open", () => {
  const letters = Array.from({ length: 200 }, (_, i) => inNews(String(i), { unread: false }));
  const reader = readerOf(letters);
  const held = (openHeld: string) => actionView(reader, { openHeld });
  const first = held("0");
  for (const letter of letters) held(letter.id);
  const latest = held("199");
  expect(held("0")).not.toBe(first);
  expect(held("199")).toBe(latest);
  expect(held("0").fresh.map((m) => m.id)).toEqual(["0"]);
});
