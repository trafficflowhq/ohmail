/** @vitest-environment jsdom */
/**
 * ON THE PHONE EVERY LIST IS HEADED ALIKE: the round ohmail / ohcal switch leads the list's name inside its head, as
 * the Ohbox, News and Receipts have it, whichever list stands, whether it is a tab of the dock or reached by More.
 */
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, expect, it } from "vitest";
import type { EngineMessage } from "@ohmail/wire";
import { calendar } from "../../src/calendar/entry.js";
import { Frame } from "../../src/frame/Frame.js";
import { TextProvider } from "../../src/text/index.js";
import { letter } from "../reader/support/mail.js";
import { FOLDERS_ON, LIST_WORDS, listFrame } from "./list-seat.js";

/* Every English catalogue, so each list's head says its own name. */
const ALL_WORDS = Object.assign(
  {},
  LIST_WORDS,
  ...Object.values(
    import.meta.glob<Record<string, unknown>>("../../messages/*.en.json", { eager: true, import: "default" }),
  ),
) as typeof LIST_WORDS;
const LETTERS: EngineMessage[] = [
  letter("a", { subject: "Kiln schedule", folder: "INBOX" }),
  letter("b", { subject: "Glaze order", folder: "Projects" as EngineMessage["folder"] }),
];
const MORE = {
  "tag:t1": { id: "t1", name: "Exhibition", hue: "blue", createdAt: "x", updatedAt: "x" },
  "folder:f1": { id: "f1", name: "Projects", mailboxId: "mb-1", mailbox: "mb-1" },
};

beforeEach(() => {
  localStorage.clear();
  Element.prototype.animate ??= () => ({ cancel() {}, finished: Promise.resolve() }) as unknown as Animation;
  Element.prototype.scrollIntoView ??= () => undefined;
});
afterEach(() => cleanup());

for (const [place, first, name] of [
  ["the Ohbox", "#/ohbox", "Ohbox"],
  ["Action", "#/action", "Action"],
  ["Drafts", "#/drafts", "Drafts"],
  ["Tags", "#/tag", "Tags"],
  ["a tag", "#/tag/t1", "Exhibition"],
  ["Trash", "#/trash", "Trash"],
  ["a folder", "#/folder/f1", "Projects"],
  ["the Screener", "#/screener", "Screener"],
  ["Search", "#/search", "Search"],
] as const)
  it(`${place}: the round switch leads the list's name inside its head`, async () => {
    const { host } = listFrame({
      letters: LETTERS,
      more: MORE,
      first,
      room: "phone",
      consent: FOLDERS_ON,
      engine: () => ({
        listTrash: async () => ({ state: "ready", items: [], nextCursor: null }),
        serverSearchAvailable: () => false,
        warmSearchIndex: () => undefined,
      }),
    });
    render(
      <TextProvider locale="en" messages={ALL_WORDS} timeZone="Europe/Zurich">
        <Frame
          host={{
            ...host,
            capabilities: { ...host.capabilities, products: "both" },
            features: { ...host.features, calendar },
          }}
        />
      </TextProvider>,
    );
    /* The list it names stands (a folder once the account's answer says it uses folders). */
    const title = await screen.findByRole("heading", { level: 1, name });
    const head = title.closest(".oh-listhead");
    expect(head, "a list head stands").toBeTruthy();
    const lead = head!.querySelector(".oh-switcher-round");
    expect(lead, "the round switch stands in the head").not.toBeNull();
    expect(lead!.compareDocumentPosition(title) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });
