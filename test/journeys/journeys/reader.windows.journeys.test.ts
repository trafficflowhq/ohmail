import { expect } from "vitest";
import { journey, journeysOf, personWith, WEB, type Guard } from "../bench/web.js";
import { say } from "../vocabulary/catalogue.js";
import { PEOPLE, type ConversationSpec } from "../vocabulary/world.js";

const letter = { from: PEOPLE.ben, subject: "The workshop plans", pile: "ohbox", unread: false } as const;
const actions = ["park", "file", "trash", "mark unread and read"] as const;

export const GUARDS: Guard[] = actions.map((action) => ({
  title: `A reader can ${action} from the main window or its own window`,
  rows: [], surfaces: WEB, needs: [],
}));
const trashUndo: Guard = { title: "Opening another letter keeps Trash undo available", rows: [], surfaces: WEB, needs: [] };
const nativeMenu: Guard = { title: "The reader preserves the system menu on links, pictures, selected text and fields", rows: [], surfaces: WEB, needs: [] };
GUARDS.push(trashUndo, nativeMenu);

const shortcutRows: [string, string, Partial<ConversationSpec>][] = [
  ["Search", "#/search", { from: PEOPLE.giulia }],
  ["Ohbox", "#/ohbox", {}],
  ["News", "#/reads", { pile: "reads" }],
  ["Receipts", "#/receipts", { pile: "receipts" }],
  ["Answer later", "#/triage", { triage: "reply_later" }],
  ["Parked", "#/triage/aside", { triage: "set_aside" }],
  ["Resurface", "#/triage/resurface", { triage: "bubbled_up" }],
  ["History", "#/history", { ageDays: 90 }],
  ["Tag", "#/tag/", { tag: "Workshop" }],
  ["Folder", "#/folder/", { folder: "Workshop projects" }],
  ["Address", `#/address/${encodeURIComponent(PEOPLE.ben.address)}`, {}],
  ["Trash", "#/trash", { deleted: true }],
  ["Screener", "#/screener", { pile: "screener", from: PEOPLE.skylark }],
  ["Screened out", "#/screener/screened", { pile: "screener", folder: "ohmail/Screened" }],
  ["Spam", "#/screener/spam", { pile: "screener", folder: "ohmail/Quarantine" }],
  ["Failed sender checks", "#/screener", { pile: "screener", authVerdict: "fail" }],
  ["Thread", "#/ohbox/t/", { letters: 2 }],
];
const rowGuards: Guard[] = shortcutRows.map(([name]) => ({
  title: `The window shortcut opens the focused letter in ${name}`, rows: [], surfaces: WEB, needs: [],
}));
GUARDS.push(...rowGuards);

journeysOf("reader", () => {
  actions.forEach((action, index) => journey(GUARDS[index]!, async (bench) => {
    for (const detached of [false, true]) {
      const { person, named, account } = await personWith(bench, letter);
      if (action === "trash") {
        await account?.planter.plant({ conversations: [{ ...letter, from: PEOPLE.giulia, subject: "An older plan", deleted: true }] });
      }
      await person.arrive("ohbox");
      const observer = detached ? person : await person.tab();
      if (!detached) await observer.arrive("ohbox");
      await observer.see("conversation", { named });
      const reader = detached ? await person.openWindow("doublePress", "conversation", { named }) : person;
      if (!detached) await reader.act("press", "conversation", { named });
      await reader.see("reader-subject", { named: letter.subject }, 6_000);
      const heardAt = bench.heard.length;
      switch (action) {
        case "park":
          if (await reader.offered("reader-later-group")) {
            await reader.act("press", "reader-later-group");
            await reader.act("press", "park-item");
          } else {
            await reader.act("press", "park");
          }
          break;
        case "file":
          if (await reader.offered("reader-move")) await reader.act("press", "reader-move");
          else {
            await reader.act("press", "more");
            await reader.act("press", "move-letter");
          }
          await reader.act("press", "move-receipts");
          break;
        case "trash":
          await reader.act("press", "more");
          await reader.act("press", "delete-letter");
          if (await reader.offered("trash-question")) await reader.act("press", "confirm-trash");
          await reader.see("undo");
          await observer.see("conversation", { named });
          expect(bench.heard.slice(heardAt).some(({ method, pattern }) =>
            method === "DELETE" && pattern === "/messages/:id")).toBe(false);
          await reader.until(async () => bench.heard.slice(heardAt).some(({ method, pattern, status }) =>
            method === "DELETE" && pattern === "/messages/:id" && status >= 200 && status < 300),
          "the mailbox to accept the move after Undo expires", 12_000);
          break;
        case "mark unread and read":
          await reader.act("press", "mark-unread");
          break;
      }
      if (action === "mark unread and read") {
        const unread = say("message.rowUnread", {}, observer.lang);
        await observer.until(async () => (await observer.spoken("conversation", { named })).description.includes(unread),
          "the other window to show the letter as unread", 5_000);
        if (await reader.offered("mark-read")) await reader.act("press", "mark-read");
        else {
          await reader.act("press", "more");
          await reader.act("press", "mark-read-item");
        }
        await observer.until(async () => !(await observer.spoken("conversation", { named })).description.includes(unread),
          "the other window to show the letter as read", 5_000);
      } else {
        await observer.gone("conversation", { named }, 5_000);
        if (action === "park") {
          await observer.act("press", "rail-set-aside");
          await observer.see("conversation", { named });
        } else if (action === "file") {
          await observer.arrive("receipts");
          await observer.see("conversation", { named });
        } else {
          await observer.arrive("trash");
          await observer.see("trash-letter", { named });
          const trashed = await observer.openWindowByShortcut("trash-letter", { named });
          await trashed.see("reader-subject", { named: letter.subject });
          await trashed.closeTab();
        }
      }
      await reader.closeTab();
    }
  }));

  journey(trashUndo, async (bench) => {
    for (const opening of ["plain click", "new window", "new window from a detached reader"] as const) {
      const account = await bench.account();
      const other = { from: PEOPLE.giulia, subject: "The next workshop", pile: "ohbox", unread: false } as const;
      await account.planter.plant({ conversations: [
        { ...letter, from: PEOPLE.skylark, subject: "A previous workshop", deleted: true }, letter, other,
      ] });
      const person = await bench.person({ account });
      const named = `${letter.from.name}: ${letter.subject}`;
      await person.arrive("ohbox");
      const reader = opening === "new window from a detached reader"
        ? await person.openWindow("doublePress", "conversation", { named }) : person;
      if (reader === person) await reader.act("press", "conversation", { named });
      await reader.see("reader-subject", { named: letter.subject });
      const heardAt = bench.heard.length;
      await reader.act("press", "more");
      await reader.act("press", "delete-letter");
      if (await reader.offered("trash-question")) await reader.act("press", "confirm-trash");
      const pressed = Date.now();
      await reader.see("undo");

      const otherRow = { named: `${other.from.name}: ${other.subject}` };
      const next = opening === "plain click" ? person : await person.openWindow("doublePress", "conversation", otherRow);
      if (next === person) await person.act("press", "conversation", otherRow);
      await next.see("reader-subject", { named: other.subject });
      const remaining = pressed + 6_200 - Date.now();
      if (remaining > 0) await new Promise<void>((resolve) => { setTimeout(resolve, remaining); });
      expect(bench.heard.slice(heardAt).filter(({ method, pattern }) =>
        method === "DELETE" && pattern === "/messages/:id"), opening).toEqual([]);
      await reader.act("press", "undo");
      await person.see("conversation", { named });
      if (next !== person) await next.closeTab();
      if (reader !== person) await reader.closeTab();
      await person.closeTab();
    }
  });

  journey(nativeMenu, async (bench) => {
    const subject = "The workshop map";
    const link = "Workshop notes";
    const picture = "A map of the workshop";
    const raster = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAABgAAAAYCAIAAABvFaqvAAAAIklEQVR4nGO0qI9koAZgooopowaNGjRq0KhBowaNGkQRAADuwAFAupXgYAAAAABJRU5ErkJggg==";
    const { person, named } = await personWith(bench, {
      ...letter, subject, text: "Bring the map and read the workshop notes.",
      html: `<p><a href="https://workshop.example/notes"><strong>${link}</strong></a></p><p><img alt="${picture}" src="${raster}" width="120" height="80"></p>`,
    });
    await person.arrive("ohbox");
    await person.act("press", "conversation", { named });
    const detached = await person.openWindow("doublePress", "conversation", { named });
    for (const reader of [person, detached]) {
      const where = reader === person ? "main" : "detached";
      for (const [control, name] of [["letter-link", link], ["letter-picture", picture]] as const) {
        const native = await reader.usesNativeMenu(control, { named: name });
        const windowCommand = await reader.offered("open-window");
        expect.soft({ native, windowCommand }, `${where} ${control}`).toEqual({ native: true, windowCommand: false });
        if (windowCommand) await reader.act("keyIn", "open-window", { value: "Escape" });
      }
      expect.soft(await reader.usesNativeMenu("reader-subject", { named: subject }, true), `${where} selection`).toBe(true);
      expect(await reader.offered("open-window")).toBe(false);
      await reader.act("press", "reply");
      await reader.act("press", "reply-people");
      expect.soft(await reader.usesNativeMenu("reply-to"), `${where} input`).toBe(true);
      expect(await reader.offered("open-window")).toBe(false);
    }
    expect(await person.usesNativeMenu("reader-subject", { named: subject })).toBe(false);
    await person.see("open-window");
    await detached.closeTab();
    await person.closeTab();
  });

  shortcutRows.forEach(([name, path, spec], index) => journey(rowGuards[index]!, async (bench) => {
    const account = await bench.account();
    const [planted] = await account.planter.plant({
      conversations: [{ ...letter, subject: `Workshop note for ${name}`, ...spec }],
      searchDocuments: name === "Search",
      ...(spec.authVerdict === "fail" ? { mailbox: { address: letter.from.address } } : {}),
    });
    const row = planted!;
    const person = await bench.person({ account });
    await person.arrive("ohbox");
    const tail = row.tagId ?? row.folderId ?? (name === "Thread" ? row.messageIds.at(-1) : undefined) ?? "";
    await person.follow(bench.origin + path + tail);
    let reader;
    if (name === "Search") {
      await person.act("type", "search-box", { value: row.subject });
      reader = await person.openWindowByShortcut("search-hit", { sender: row.from, named: row.subject });
    } else if (name === "Thread") {
      reader = await person.openWindowByShortcut("thread-message", { args: { position: 1, count: 2, sender: row.from } });
    } else {
      reader = await person.openWindowByShortcut("conversation", { named: `${row.from}: ${row.subject}` });
    }
    await reader.see("reader-subject", { named: row.subject });
    expect(await reader.offered("rail")).toBe(false);
    await reader.closeTab();
    await person.closeTab();
  }));
});
