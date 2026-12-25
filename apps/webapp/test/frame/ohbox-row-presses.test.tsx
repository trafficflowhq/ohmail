/** @vitest-environment jsdom */
import { within } from "@testing-library/react";
import type { EngineMessage } from "@ohmail/wire";
import { describe, expect, it, vi } from "vitest";
import messages from "../../messages/en.json";
import { openRow } from "../ohbox/_finders.js";
import {
  ACCOUNT, ISO, act, installScreeningWeb, mountScreeningWeb, syncScreeningWeb, teardownScreeningWeb, tick,
} from "../fixtures/screening-web.js";

const ada = ["ada", "sender.example"].join("@");
const bea = ["bea", "sender.example"].join("@");
const mailbox = "mb_1";
const letter = {
  accountId: ACCOUNT, mailboxId: mailbox, folder: "INBOX", threadId: null,
  to: [], cc: [], snippet: "", unread: true, placeDecided: true, updatedAt: ISO,
} satisfies Partial<EngineMessage>;
const letters: (Partial<EngineMessage> & { id: string })[] = [
  { ...letter, id: "recent", from: { name: "Ada", address: ada }, subject: "A note from Ada", date: ISO },
  { ...letter, id: "earlier", from: { name: "Bea", address: bea }, subject: "An earlier note", date: "2026-09-03T12:40:00.000Z" },
  { ...letter, id: "oldest", from: { name: "Ada", address: ada }, subject: "The oldest note", date: "2026-09-02T12:40:00.000Z" },
];

async function mount(
  width: number,
  check: (shell: HTMLElement, sheetName: string) => Promise<void>,
  { messagesInBox = letters, hash = "#/ohbox" } = {},
) {
  installScreeningWeb(hash, (path, query) => {
    if (path === "/api/mailboxes") {
      return Response.json({ items: [{
        id: mailbox, address: ["reader", "mailbox.example"].join("@"),
        status: "connected", organizerRole: "organizer", organizerChecked: true,
        createdAt: ISO, lastSyncAt: ISO, organizeConsentedAt: ISO,
      }] });
    }
    if (path === "/api/sync") {
      if (query.get("types") === "rule") return syncScreeningWeb([], 1);
      return syncScreeningWeb(messagesInBox.map((message, index) => ({
        type: "message", op: "create", id: message.id, seq: index + 2, updatedAt: ISO, entity: message,
      })), messagesInBox.length + 1);
    }
    return undefined;
  });
  window.sessionStorage.clear();
  vi.stubGlobal("innerWidth", width);
  try {
    const shell = await mountScreeningWeb();
    await tick(4000);
    await check(shell, messages.screening.aria.replace("{sender}", ada));
  } finally {
    await teardownScreeningWeb();
  }
}

async function dispatch(target: EventTarget, event: Event) {
  const before = window.location.hash;
  await act(async () => { target.dispatchEvent(event); });
  if (window.location.hash !== before) {
    await act(async () => { window.dispatchEvent(new HashChangeEvent("hashchange")); });
  }
}

const click = (target: HTMLElement, modifiers: MouseEventInit = {}) =>
  dispatch(target, new MouseEvent("click", { bubbles: true, cancelable: true, ...modifiers }));
const key = (key: string, modifiers: KeyboardEventInit = {}) =>
  dispatch(document, new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true, ...modifiers }));

describe.each([1440, 390])("Ohbox row controls at %i pixels wide", (width) => {
  const noCard = () => expect(within(document.body).queryByRole("dialog", { name: /^Screening for / })).toBeNull();

  it("picks from the circles, extends across intervening rows, and toggles a picked row", async () => {
    await mount(width, async (shell) => {
      const [first, middle, last] = within(shell).getAllByRole("button").filter((button) => button.matches(".oh-row-open")).map((button) => button.parentElement!);
      const circle = (row: HTMLElement) => within(row.closest<HTMLElement>(".oh-row-slot")!).getByRole("button", {
        name: new RegExp(`^${messages.ohbox.keyPick}`),
      });
      const count = (size: number) => within(shell).getByRole("button", { name: new RegExp(`^${size} selected`) });
      const selected = () => within(shell).getAllByRole("button", { pressed: true }).filter((button) => button.matches(".oh-row-open")).map((button) => button.parentElement!);

      await click(circle(first!));
      noCard();
      expect(count(1)).toBeTruthy();
      expect(selected()).toEqual([first]);
      expect(openRow(shell)).toBeNull();

      await click(circle(last!), { shiftKey: true });
      expect(count(3)).toBeTruthy();
      expect(selected()).toEqual([first, middle, last]);

      await click(circle(middle!));
      expect(count(2)).toBeTruthy();
      expect(selected()).toEqual([first, last]);
      noCard();
      expect(openRow(shell)).toBeNull();
    });
  }, 30_000);

  it("still lets the keyboard pick the cursor row and extend its range", async () => {
    await mount(width, async (shell) => {
      await key("j");
      await key("x");
      expect(within(shell).getByRole("button", { name: /^1 selected/ })).toBeTruthy();
      await key("J", { shiftKey: true });
      expect(within(shell).getByRole("button", { name: /^2 selected/ })).toBeTruthy();
    });
  }, 30_000);

  it.each(["name", "address"] as const)("opens the letter from its %s and the sender sheet from the reader", async (by) => {
    await mount(width, async (shell, sheetName) => {
      const row = within(shell).getByRole("button", { name: /Ada: A note from Ada/ }).parentElement!;
      const address = ada;
      await click(within(row).getByText(by === "name" ? "Ada" : address, { exact: true }));
      noCard();
      expect(openRow(shell)).toBe(row);
      const sender = shell.querySelector<HTMLElement>(`.oh-messagehead-sender .oh-messagehead-${by}`)!;
      await click(sender);
      expect(within(document.body).getByRole("dialog", { name: sheetName })).toBeTruthy();
      expect(within(shell).queryByRole("button", { name: /^1 selected/ })).toBeNull();
    });
  }, 30_000);

  it("opens the letter from the subject", async () => {
    await mount(width, async (shell) => {
      const row = within(shell).getByRole("button", { name: /Bea: An earlier note/ }).parentElement!;
      await click(within(row).getByText("An earlier note", { exact: true }));
      expect(openRow(shell)).toBe(row);
      noCard();
      expect(within(shell).queryByRole("button", { name: /^1 selected/ })).toBeNull();
    });
  }, 30_000);
});

describe("the senders printed on a grouped Ohbox row", () => {
  const dialog = (address: string) => messages.screening.aria.replace("{sender}", address);
  const grouped = (earlierUnread: boolean) => [
    { ...letters[0]!, threadId: "conversation", from: { name: "Ada Vale", address: ada }, subject: "Project notes" },
    { ...letters[1]!, threadId: "conversation", from: { name: "Bea Moss", address: bea }, subject: "Project notes", unread: earlierUnread },
  ];

  it.each(["Ada", "Bea"])(
    "opens the conversation from the name %s",
    async (printed) => {
      await mount(1440, async (shell) => {
        const row = within(shell).getByRole("button", { name: /Ada Vale.*Bea Moss|Bea Moss.*Ada Vale/ }).parentElement!;
        const names = row.querySelector<HTMLElement>(".oh-row-who")!;
        expect(names.textContent).toContain(printed);
        expect(names.querySelector("button, a")).toBeNull();
        await click(names);
        expect(within(document.body).queryByRole("dialog", { name: /^Screening for / })).toBeNull();
        expect(openRow(shell)).toBe(row);
      }, { messagesInBox: grouped(true) });
    },
    30_000,
  );

  it("opens a read conversation from 'Me → name' and the address", async () => {
    const reader = ["reader", "mailbox.example"].join("@");
    const answered = [
      { ...letters[1]!, threadId: "answered", from: { name: "Bea Moss", address: bea }, subject: "Lunch", unread: false },
      {
        ...letters[0]!, threadId: "answered", folder: "Sent" as EngineMessage["folder"], unread: false, subject: "Re: Lunch",
        from: { name: null, address: reader }, to: [{ name: "Bea Moss", address: bea }],
      },
    ];
    for (const control of ["Me → Bea Moss", bea]) {
      await mount(1440, async (shell) => {
        const row = within(shell).getByRole("button", { name: /^Me → Bea Moss: / }).parentElement!;
        await click(within(row).getByText(control));
        expect(within(document.body).queryByRole("dialog", { name: dialog(bea) })).toBeNull();
        expect(openRow(shell)).toBe(row);
      }, { messagesInBox: answered });
    }
  }, 60_000);

  it("keeps a name press in the conversation while another sender’s letter is open", async () => {
    await mount(1440, async (shell) => {
      const row = within(shell).getByRole("button", { name: /^Ada Vale: Project notes/ }).parentElement!;
      expect(window.location.hash).toBe("#/ohbox/m/earlier");
      expect(openRow(shell)).toBe(row);
      await click(within(row).getByText("Ada Vale", { exact: true }));
      expect(within(document.body).queryByRole("dialog", { name: dialog(ada) })).toBeNull();
      expect(within(document.body).queryByRole("dialog", { name: dialog(bea) })).toBeNull();
      expect(window.location.hash).toBe("#/ohbox/t/recent");
    }, { messagesInBox: grouped(false), hash: "#/ohbox/m/earlier" });
  }, 30_000);
});

describe("the buttons of an Ohbox row", () => {
  const reader = ["reader", "mailbox.example"].join("@");
  const from = (name: string, address: string) => ({ name, address });
  const mine = {
    ...letter, folder: "Sent" as EngineMessage["folder"], unread: false, from: { name: null, address: reader },
    to: [from("Bea Moss", bea)],
  };
  const day = (n: number) => new Date(Date.UTC(2026, 8, n, 12, 40)).toISOString();

  it("stand on every row that holds a received letter, read or new, answered or not", async () => {
    await mount(1440, async (shell) => {
      const slotOf = (words: string) =>
        [...shell.querySelectorAll<HTMLElement>(".oh-row-slot")].find((slot) =>
          slot.querySelector(".oh-row-open")!.getAttribute("aria-label")!.includes(words))!;
      const turnOf = (words: string) => slotOf(words).querySelector<HTMLElement>(".oh-row-verb[data-turn]");
      for (const [words, turn] of [
        ["A new one", messages.ohbox.actionDone],
        ["A read one", messages.ohbox.actionMarkUnread],
        ["A read talk", messages.ohbox.actionMarkUnread],
        ["An answered talk", messages.ohbox.actionMarkUnread],
      ] as const) {
        expect(slotOf(words).querySelectorAll("[data-place-verb]"), words).toHaveLength(3);
        expect(turnOf(words)?.getAttribute("aria-label"), words).toBe(turn);
      }
      await click(turnOf("An answered talk")!);
      await tick(500);
      expect(turnOf("An answered talk")?.getAttribute("aria-label")).toBe(messages.ohbox.actionDone);
    }, { messagesInBox: [
      { ...letter, id: "new", from: from("Ada Vale", ada), subject: "A new one", date: day(9) },
      { ...letter, id: "read", unread: false, from: from("Ada Vale", ada), subject: "A read one", date: day(8) },
      { ...letter, id: "talk-a", unread: false, threadId: "talk", from: from("Ada Vale", ada), subject: "A read talk", date: day(6) },
      { ...letter, id: "talk-b", unread: false, threadId: "talk", from: from("Bea Moss", bea), subject: "A read talk", date: day(7) },
      { ...letter, id: "asked", unread: false, threadId: "answered", from: from("Bea Moss", bea), subject: "An answered talk", date: day(4) },
      { ...mine, id: "answer", threadId: "answered", subject: "Re: An answered talk", date: day(5) },
    ] });
  }, 30_000);
});
