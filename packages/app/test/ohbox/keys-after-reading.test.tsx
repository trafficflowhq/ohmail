/** @vitest-environment jsdom */
/**
 * AFTER READING, THE KEYS STAY ON THE LETTER JUST READ: a letter's verb pressed while the list holds no cursor places
 * the cursor on the row that has the keyboard, else the letter last read or selected in this list while it still
 * stands in it, else the first row. The first press still files nothing and the second press acts on the placed row.
 * On the first row the sentence stays as it is; on another row it is the new word `cursor.placedHere`. Over the
 * Ohbox's own seat, the real registrations, reader and frame, on the fake host that hands the mail ground — the same
 * door as seat.test.tsx.
 */
import type { EngineMessage } from "@ohmail/wire";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { UNDO_MS } from "@ohmail/app-logic/press/undo-window";
import { Frame } from "../../src/frame/Frame.js";
import { NONE } from "../../src/host/index.js";
import { MailGround, mailPlaces, mailReader } from "../../src/mail/index.js";
import { TextProvider, type Messages } from "../../src/text/index.js";
import frameEn from "../../messages/frame.en.json" with { type: "json" };
import readerEn from "../../messages/reader.en.json" with { type: "json" };
import tagsEn from "../../messages/tags.en.json" with { type: "json" };
import { bodyDouble, fakeMail, letter, WORDS } from "../reader/support/mail.js";
import { fakeHost } from "../support/fake-host.js";
import { fakeAddress, fakeWindow } from "../support/fake-window.js";

/** The letters' sender, admitted by a rule: the partition presents a decided sender's mail in the Ohbox. */
const ADMITTED = {
  "rule:r1": {
    id: "r1",
    kind: "sender",
    match: "ben@kiln.example",
    destination: "INBOX",
    priority: 0,
    provenance: "manual",
    enabled: true,
    stats: { hits: 0, lastHitAt: null, demotions: 0 },
    createdAt: "2026-01-01T00:00:00.000Z",
    updatedAt: "2026-01-01T00:00:00.000Z",
  },
};
/** The host's reader over the ground, made once as a host makes it: its doors are the ground's. */
const READER = mailReader({ body: bodyDouble().body, look: NONE });
const MESSAGES = { ...WORDS.en, ...tagsEn, cursor: frameEn.cursor } as Messages;
/** A letter's day in November 2026, at nine in the morning by the world's clock. */
const at = (day: number, over: Partial<EngineMessage> = {}): Partial<EngineMessage> => {
  const instant = new Date(Date.UTC(2026, 10, day, 9)).toISOString();
  return { date: instant, arrivedAt: instant, ...over };
};
/** Three letters of one admitted sender, newest first as the list draws them: c, b, a. */
const THREE = [
  letter("a", at(10, { subject: "Kiln schedule" })),
  letter("b", at(11, { subject: "Glaze order" })),
  letter("c", at(12, { subject: "Studio keys" })),
];

function seat(
  o: {
    letters?: readonly EngineMessage[];
    room?: "desktop" | "phone";
    first?: string;
    engine?: Record<string, unknown>;
  } = {},
) {
  const mail = fakeMail(o.letters ?? THREE, [], {}, ADMITTED);
  if (o.engine !== undefined) Object.assign(mail.engine, o.engine);
  const address = fakeAddress(o.first ?? "#/ohbox");
  const { host } = fakeHost({
    engine: mail.engine,
    service: "self",
    scope: "acct-1",
    places: mailPlaces(),
    above: MailGround,
    reader: READER,
    window: fakeWindow(o.room ?? "desktop"),
    address,
  });
  render(
    <TextProvider locale="en" messages={MESSAGES} timeZone="Europe/Zurich">
      <Frame host={host} />
    </TextProvider>,
  );
  return { mail, address };
}
const rows = (): HTMLElement[] =>
  screen
    .getAllByRole("button")
    .filter((button) => button.matches(".oh-row-open"))
    .map((button) => button.parentElement!);
const press = (key: string, more: KeyboardEventInit = {}): void => {
  fireEvent.keyDown(document.activeElement ?? document.body, { key, ...more });
};
const escape = (): void => {
  press("Escape");
};

beforeEach(() => {
  localStorage.clear();
  Element.prototype.animate ??= () => ({ cancel() {}, finished: Promise.resolve() }) as unknown as Animation;
  Element.prototype.scrollIntoView ??= () => undefined;
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

/** What the seam sent, by kind and letter, in order. */
const sent = (mail: ReturnType<typeof seat>["mail"]): string[] =>
  mail.mutations.map((m) => {
    const r = m as {
      kind: string;
      messageId?: string;
      messageIds?: string[];
      state?: string;
      folder?: string;
      unread?: boolean;
    };
    const ids = r.messageId ?? r.messageIds?.join(",") ?? "";
    const how = r.state ?? r.folder ?? (r.unread === undefined ? "" : r.unread ? "unread" : "read");
    return [r.kind, ids, how].filter(Boolean).join(" ");
  });
/** What was filed out of the list: only the triage marks, never the reading they leave behind. */
const filed = (mail: ReturnType<typeof seat>["mail"]): string[] =>
  sent(mail).filter((line) => line.startsWith("triage_set"));
const cursorRow = (): string | null => rows().find((r) => r.hasAttribute("data-open"))?.dataset.id ?? null;
/** The sentence the frame's one report slot says now. */
const said = (): string => screen.getByRole("status").querySelector("span")?.textContent ?? "";
/** Today's sentence for a first row, and the new one for another row, each with the pressed key's label. */
const firstRowSentence = (label: string): string => frameEn.cursor.placed.replace("{label}", label);
const otherRowSentence = (label: string): string => frameEn.cursor.placedHere.replace("{label}", label);

/** Reads the second letter of a list with the keyboard and closes it: down twice, Enter, then Escape. */
function readSecond(
  o: {
    room?: "desktop" | "phone";
    letters?: readonly EngineMessage[];
    first?: string;
    engine?: Record<string, unknown>;
  } = {},
): ReturnType<typeof seat> {
  const seatOf = seat(o);
  press("j");
  press("j");
  press("Enter");
  escape();
  escape();
  return seatOf;
}

describe("a verb's first press after reading places the cursor on the letter read", () => {
  it("two columns: down to the second letter, Enter, Escape, and m places the cursor on the second letter with the new sentence", () => {
    const { mail, address } = readSecond("desktop");
    expect(address.read(), "the letter closed").toBe("#/ohbox");
    press("m");
    expect(cursorRow(), "the cursor went to a letter other than the one just read").toBe("b");
    expect(said(), "the sentence is the one for a row that is not the first").toBe(
      otherRowSentence(readerEn.reader.key.move),
    );
    expect(filed(mail), "the first press filed something").toEqual([]);
    /* The second press asks about the second letter: Move's question stands over the letter beside the list. */
    press("m");
    expect(screen.queryByRole("menu"), "the second press asked nothing").not.toBeNull();
    expect(filed(mail), "asking is not filing").toEqual([]);
  });

  it("one column (phone): the same steps with e", () => {
    const { mail, address } = readSecond("phone");
    expect(address.read(), "the letter closed").toBe("#/ohbox");
    press("e");
    expect(cursorRow(), "the cursor went to a letter other than the one just read").toBe("b");
    expect(said(), "the sentence is the one for a row that is not the first").toBe(
      otherRowSentence(readerEn.reader.key.park),
    );
    expect(filed(mail), "the first press filed something").toEqual([]);
    press("e");
    expect(filed(mail)).toEqual(["triage_set b set_aside"]);
  });

  it("an untouched list places on the first row and says today's sentence", () => {
    const { mail } = seat();
    press("e");
    expect(cursorRow()).toBe("c");
    expect(said()).toBe(firstRowSentence(readerEn.reader.key.park));
    expect(filed(mail), "the first press filed something").toEqual([]);
    press("e");
    expect(filed(mail)).toEqual(["triage_set c set_aside"]);
  });

  it("the letter read was filed meanwhile: the first row takes the cursor and today's sentence", async () => {
    /* The move's Undo toast stands in the one report slot and the placement sentence waits behind it (the slot's
       own rule), so the window ends by clock, as seat.test does for its Undo cases. Two letters only, so nothing
       else stands to be chosen after the read one is filed. */
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
    const step = () => act(async () => void vi.advanceTimersByTime(0));
    seat({ letters: [THREE[2]!, THREE[1]!] });
    await step();
    press("j");
    press("j");
    press("Enter");
    await step();
    escape();
    await step();
    escape();
    await step();
    press("e");
    await step();
    press("m");
    await step();
    fireEvent.click(screen.getByRole("menuitem", { name: "News" }));
    await step();
    expect(
      rows().map((r) => r.dataset.id),
      "the read letter is still in the list",
    ).not.toContain("b");
    /* The keyboard leaves the rows and Escape leaves the cursor the move's landing stood. */
    act(() => {
      if (document.activeElement instanceof HTMLElement) document.activeElement.blur();
    });
    escape();
    await step();
    escape();
    await step();
    press("e");
    await step();
    expect(cursorRow(), "the filed letter is not chosen; the first row is").toBe("c");
    await act(async () => void vi.advanceTimersByTime(UNDO_MS + 2000));
    expect(said(), "the sentence is the one for the first row").toBe(
      firstRowSentence(readerEn.reader.key.park),
    );
  });

  it("another list (History) with the same steps places on the letter read", async () => {
    const { mail } = seat({ first: "#/history", engine: { storePagesAvailable: () => false } });
    /* History opens its first letter on arrival: the step below counts on that open having landed, so wait for it —
       without it the step enters at the top and lands on the first letter instead of the second. */
    await vi.waitFor(() =>
      expect(
        rows().some((row) => row.hasAttribute("data-open")),
        "the arrival has not opened the first letter",
      ).toBe(true),
    );
    /* The arrival opened the first letter, so one step reaches the second. */
    press("j");
    press("Enter");
    escape();
    escape();
    press("e");
    expect(cursorRow(), "the cursor went to a letter other than the one just read").toBe("b");
    expect(said(), "the sentence is the one for a row that is not the first").toBe(
      otherRowSentence(readerEn.reader.key.park),
    );
    expect(filed(mail), "the first press filed something").toEqual([]);
    press("e");
    expect(filed(mail)).toEqual(["triage_set b set_aside"]);
  });
});
