/** @vitest-environment jsdom */
/**
 * EVERY LIST TAKES THE KEYBOARD ONCE: with no letter open one row has the Tab stop, also where a list stands in two
 * groups, and a row whose letter has no subject is named by its sender alone.
 */
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, expect, it } from "vitest";
import type { TrashRowWire } from "@ohmail/client-engine";
import type { EngineMessage } from "@ohmail/wire";
import { Frame } from "../../src/frame/Frame.js";
import { TextProvider } from "../../src/text/index.js";
import { letter } from "../reader/support/mail.js";
import { FOLDERS_ON, LIST_WORDS, listFrame } from "./list-seat.js";

const ALL_WORDS = Object.assign(
  {},
  LIST_WORDS,
  ...Object.values(
    import.meta.glob<Record<string, unknown>>("../../messages/*.en.json", { eager: true, import: "default" }),
  ),
) as typeof LIST_WORDS;

const dateAt = (day: number) => new Date(Date.UTC(2026, 10, day, 9)).toISOString();
const at = (id: string, day: number, over: Partial<EngineMessage> = {}): EngineMessage =>
  letter(id, {
    from: { name: `Bo ${id}`, address: `${id}@shop.example` },
    subject: "",
    date: dateAt(day),
    arrivedAt: dateAt(day),
    ...over,
  });
const later = (id: string, day: number) =>
  at(id, day, {
    triage: {
      messageId: id,
      state: "reply_later",
      bubbleUpAt: null,
      setAt: dateAt(day),
      updatedAt: dateAt(day),
    },
  } as Partial<EngineMessage>);
const asked = (id: string, day: number, unread: boolean) =>
  at(id, day, {
    unread,
    folder: "ohmail/Receipts" as EngineMessage["folder"],
    needsAction: { reason: "Answer it", deadline: null },
  } as unknown as Partial<EngineMessage>);

const LETTERS = [
  later("l1", 12),
  later("l2", 13),
  at("t1", 16, { labels: ["tg"] }),
  at("t2", 17, { labels: ["tg", "th"] }),
  at("t3", 15, { labels: ["th"] }),
  at("f1", 18, { folder: "Projects" as EngineMessage["folder"] }),
  at("f2", 19, { folder: "Projects" as EngineMessage["folder"] }),
  at("n1", 20, { folder: "ohmail/Reads" as EngineMessage["folder"] }),
  at("n2", 21, { folder: "ohmail/Reads" as EngineMessage["folder"] }),
  asked("a1", 22, true),
  asked("a2", 23, false),
];
const MORE = {
  "tag:tg": { id: "tg", accountId: "acct-1", name: "Exhibition", hue: "moss", createdAt: "2026-01-01" },
  "tag:th": { id: "th", accountId: "acct-1", name: "Travel", hue: "moss", createdAt: "2026-01-02" },
  "folder:pr": { id: "pr", name: "Projects", mailboxId: "mb-1", mailbox: "mb-1" },
};
const deleted = (id: string, day: number) =>
  ({ ...at(id, day), trashedAt: dateAt(day), restoreTo: "INBOX" }) as unknown as TrashRowWire;

beforeEach(() => {
  localStorage.clear();
  Element.prototype.animate ??= () => ({ cancel() {}, finished: Promise.resolve() }) as unknown as Animation;
  Element.prototype.scrollIntoView ??= () => undefined;
  Element.prototype.scrollTo ??= () => undefined;
});
afterEach(cleanup);

it.each([
  ["Later", "#/later", /^Bo l1/],
  ["a tag", "#/tag/tg", "Bo t1"],
  ["every tag", "#/tag", "Bo t3"],
  ["every tag, with a letter of two tags open", "#/tag/m/t2", "Bo t3"],
  ["a folder", "#/folder/pr", "Bo f1"],
  ["News", "#/reads", "Bo n1"],
  ["Action", "#/action", "Bo a1"],
  ["Trash", "#/trash", "Bo d1"],
  ["History", "#/history", "Bo t1"],
] as const)(
  "%s: one row takes Tab, and a letter without a subject is named by its sender",
  async (_, first, name) => {
    const { host } = listFrame({
      letters: LETTERS,
      more: MORE,
      first,
      consent: FOLDERS_ON,
      engine: () => ({
        trashAvailable: () => true,
        listTrash: async () => ({
          state: "ready" as const,
          items: [deleted("d1", 14), deleted("d2", 15)],
          nextCursor: null,
        }),
      }),
    });
    const { container } = render(
      <TextProvider locale="en" messages={ALL_WORDS} timeZone="Europe/Zurich">
        <Frame host={host} />
      </TextProvider>,
    );
    await screen.findByRole("button", { name });
    await waitFor(() => {
      const rows = [...container.querySelectorAll<HTMLElement>(".oh-row-open")];
      expect(rows.length).toBeGreaterThan(1);
      expect(rows.filter((row) => row.tabIndex === 0)).toHaveLength(1);
    });
  },
);
