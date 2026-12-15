/** @vitest-environment jsdom */
/**
 * WHICH MAILBOX A ROW CAME IN THROUGH is said only where the person asked for it, and then in one short word per
 * mailbox, made the same way for every mailbox.
 */
import { cleanup, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { mailboxChips, mailboxLabelResolver } from "@ohmail/app-logic/reader";
import { readMailboxChip, writeMailboxChip } from "../../src/ohbox/mailbox-chip.js";
import { at, msg, ohbox } from "./ohbox-world.js";
import { wideWindow } from "./setup.js";

/** A provider anyone can register at, where the domain names nobody. */
const SHARED = "gmail.com";
const MAILBOXES = [
  { id: "mb-king", address: "hello@kingnature.example", displayName: null },
  { id: "mb-sich", address: "post@sichersatt.example", displayName: null },
  { id: "mb-eagle", address: "me@eagleventurefund.example", displayName: null },
  { id: "mb-free", address: `createstudio@${SHARED}`, displayName: null },
];

const chipOf = (subject: string): string | null =>
  screen.getByRole("button", { name: new RegExp(subject) }).parentElement!.querySelector(".oh-row-mailbox")
    ?.textContent ?? null;

const letter = (id: string, mailboxId: string, threadId?: string) => ({
  ...msg({ id, threadId, from: "Ida Vogt", subject: threadId ?? id, date: at(10) }),
  mailboxId,
});

beforeEach(() => {
  wideWindow();
  localStorage.clear();
});
afterEach(cleanup);

describe("the short word of a mailbox", () => {
  it("is the domain's name without its top-level part, cut to four letters", () => {
    const of = mailboxLabelResolver(MAILBOXES);
    expect(["mb-king", "mb-sich", "mb-eagle"].map((id) => of(id, "chip"))).toEqual([
      "king…",
      "sich…",
      "eagl…",
    ]);
  });

  it("is the local part's first letters on a provider anyone can register at", () => {
    expect(mailboxLabelResolver(MAILBOXES)("mb-free", "chip")).toBe("crea…");
  });

  it("stands whole where an ellipsis would save nothing, and drops a registry part before the country", () => {
    const chips = mailboxChips(["a@acme.example", "b@north.example", "c@mail.kiln.co.uk"]);
    expect([...chips.values()]).toEqual(["acme", "north", "kiln"]);
  });

  it("keeps enough letters to tell two mailboxes apart", () => {
    const chips = mailboxChips(["a@kingnature.example", "b@kingfisher.example", "c@king.example"]);
    expect([...chips.values()]).toEqual(["kingn…", "kingf…", "king"]);
  });

  it("tells two mailboxes of one domain apart by their local parts", () => {
    const chips = mailboxChips(["invoices@kiln.example", "orders@kiln.example", "x@other.example"]);
    expect([...chips.values()]).toEqual(["invo…", "orde…", "other"]);
  });

  it("gives every mailbox its own word", () => {
    const all = [
      "me@kiln.example",
      "me@kiln.test",
      "you@kiln.example",
      `kiln@${SHARED}`,
      `kilnpost@${SHARED}`,
      "a@kilnpost.example",
    ];
    expect(new Set(mailboxChips(all).values()).size).toBe(all.length);
  });

  it("is silent on an account with one mailbox", () => {
    expect(mailboxLabelResolver(MAILBOXES.slice(0, 1))("mb-king", "chip")).toBeNull();
  });
});

describe("the mailbox on a list row", () => {
  const rows = {
    newForYou: [
      letter("One", "mb-king"),
      letter("two-a", "mb-sich", "Two"),
      letter("two-b", "mb-eagle", "Two"),
      letter("three-a", "mb-king", "Three"),
      letter("three-b", "mb-sich", "Three"),
      letter("three-c", "mb-eagle", "Three"),
    ],
  };

  it("is not shown until the person switches it on", () => {
    expect(readMailboxChip("a")).toBe(false);
    ohbox(rows, { mailboxes: MAILBOXES });
    expect(chipOf("One")).toBeNull();
    expect(chipOf("Two")).toBeNull();
  });

  it("is one short word when switched on", () => {
    writeMailboxChip("a", true);
    ohbox(rows, { mailboxes: MAILBOXES });
    expect(chipOf("One")).toBe("king…");
  });

  it("names two mailboxes by their short words, and more by a count after the first two", () => {
    writeMailboxChip("a", true);
    ohbox(rows, { mailboxes: MAILBOXES });
    expect(chipOf("Two")).toMatch(/^(sich… eagl…|eagl… sich…)$/);
    expect(chipOf("Three")).toMatch(/^\S+… \S+… \+1$/);
  });

  it("is one account's choice, not another's", () => {
    writeMailboxChip("b", true);
    expect(readMailboxChip("a")).toBe(false);
    ohbox(rows, { mailboxes: MAILBOXES });
    expect(chipOf("One")).toBeNull();
  });

  it("can be switched off again", () => {
    writeMailboxChip("a", true);
    writeMailboxChip("a", false);
    ohbox(rows, { mailboxes: MAILBOXES });
    expect(chipOf("One")).toBeNull();
  });
});
