import { describe, expect, it, vi } from "vitest";
import { addressBook, type MirrorStore, type SyncChange } from "@ohmail/client-engine";
import { suggestRecipients } from "@ohmail/app-logic/writing/recipient-lines";
import { writeBesideOf } from "@ohmail/app-logic/writing/writing-of";
import { engineOver, message, storeWith } from "./_draft-shell.js";

/**
 * HOW OFTEN THE ADDRESS BOOK IS BUILT WHILE A NAME IS TYPED INTO A LINE.
 *
 * Every key on the To, Cc or Bcc line asks the port for people, and the port used to derive the whole book from the
 * mirror each time — one letter, one draft and one clock reading per key. The book now stands until the mirror moves
 * (a letter arrives, a draft is saved) or the minute turns (the ranking reads the clock), and the same book answers
 * every key of that spell.
 *
 * The count is a pass-through over the real derivation: nothing is replaced, only watched.
 */
const builds = vi.hoisted(() => ({ count: 0 }));

vi.mock("@ohmail/client-engine", async (importOriginal) => {
  const real = await importOriginal<typeof import("@ohmail/client-engine")>();
  return {
    ...real,
    addressBook: (...args: Parameters<typeof real.addressBook>) => {
      builds.count += 1;
      return real.addressBook(...args);
    },
  };
});

const AT = "2026-09-27T08:29:00.000Z";
const LATER = "2026-09-27T09:14:00.000Z";

const CEDAR = { address: "cedar@works.example", name: "Cedar Works" };
const HARBOUR = { address: "harbour@desk.example", name: "Harbour Desk" };

/** A letter from `who`, as the mirror holds it. */
const letter = (id: string, who: { address: string; name: string }, at = AT) =>
  message(id, { from: who, date: at, updatedAt: at });

const TWO_LETTERS = [letter("known-one", CEDAR), letter("known-two", HARBOUR)];

/** That many further letters, each from its own sender, so the book is as large as asked. */
const bulkLetters = (many: number) =>
  Array.from({ length: many }, (_, at) =>
    letter(`bulk-${at}`, { address: `sender-${at}@bulk.example`, name: "" }),
  );

/** A draft saved while the field stands open, naming somebody the letters do not know. */
const SAVED_DRAFT = {
  id: "saved-one", mailboxId: "mb1", threadId: "t-known-one", inReplyToMessageId: null,
  subject: "A question", body: "A few words", to: [{ name: "", address: "yard@sale.example" }],
  cc: [], bcc: [], rationale: null, status: "draft", createdAt: LATER, updatedAt: LATER,
};

/** One account over this mirror: the engine, the port the lines ask, and the offers a book built now would give. */
function world(store: MirrorStore, scope: string) {
  const engine = engineOver(store, [], { on: false }, { wait: null });
  return {
    store,
    port: writeBesideOf(engine, scope, "strict", false, String, () => true),
    /** A derivation of its own — it counts, so it is read where the count is not what is being measured. */
    fresh: (typed: string, taken: readonly string[] = []) =>
      suggestRecipients(addressBook(engine.read()), typed, taken),
  };
}

describe("the book behind the recipient lines", () => {
  it("is built once for seven keys, however many letters the mirror holds", async () => {
    const keys = ["c", "ce", "ced", "ceda", "cedar", "cedar@", "cedar@w"];
    for (const many of [50, 500]) {
      builds.count = 0;
      const w = world(await storeWith([...TWO_LETTERS, ...bulkLetters(many)], []), "one account");
      /* Nothing is derived before a key: opening the editor asks for nobody. */
      expect(builds.count, "the port builds no book before the first key").toBe(0);
      const wanted = keys.map((typed) => w.fresh(typed));
      builds.count = 0;
      const offered = keys.map((typed) => w.port.suggest(typed, []));
      expect(builds.count, "seven keys into one line").toBe(1);
      expect(offered).toEqual(wanted);
    }
  });

  it("is built again when a correspondent’s letter arrives or is removed while the field is open", async () => {
    builds.count = 0;
    const w = world(await storeWith([letter("known-one", CEDAR)], []), "one account");
    for (const typed of ["c", "ce", "ced"]) w.port.suggest(typed, []);
    expect(builds.count, "three keys over an unchanged mirror").toBe(1);
    await w.store.applyChanges([
      {
        type: "message", op: "create", id: "arrived", seq: 9000, updatedAt: LATER,
        entity: letter("arrived", HARBOUR, LATER),
      } as SyncChange,
    ]);
    const offers = w.port.suggest("har", []);
    expect(builds.count, "the letter that arrived moves the mirror").toBe(2);
    expect(offers.map((person) => person.address)).toContain(HARBOUR.address);
    expect(offers).toEqual(w.fresh("har"));

    await w.store.applyChanges([
      { type: "message", op: "delete", id: "arrived", seq: 9001, updatedAt: LATER },
    ]);
    expect(w.port.suggest("harb", [])).toEqual([]);
  });

  it("is built again when a draft is saved while the field is open", async () => {
    builds.count = 0;
    const w = world(await storeWith(TWO_LETTERS, []), "one account");
    for (const typed of ["c", "ce", "ced"]) w.port.suggest(typed, []);
    expect(builds.count, "three keys over an unchanged mirror").toBe(1);
    await w.store.applyChanges([
      { type: "draft", op: "create", id: SAVED_DRAFT.id, seq: 9001, updatedAt: LATER, entity: SAVED_DRAFT } as SyncChange,
    ]);
    const offers = w.port.suggest("ced", []);
    /* The draft still being written names no correspondent (only a sent one does), so what the book says is
       unchanged — but the mirror moved, and the next key must not answer from the book kept before it. */
    expect(builds.count, "the saved draft moves the mirror").toBe(2);
    expect(offers).toEqual(w.fresh("ced"));
  });

  it("keeps each engine's people to itself", async () => {
    builds.count = 0;
    const first = world(await storeWith([letter("one", CEDAR)], []), "first account");
    const second = world(await storeWith([letter("two", HARBOUR)], []), "second account");
    expect(first.port.suggest("c", []).map((person) => person.address)).toEqual([CEDAR.address]);
    expect(second.port.suggest("c", [])).toEqual([]);
    expect(second.port.suggest("h", []).map((person) => person.address)).toEqual([HARBOUR.address]);
    expect(first.port.suggest("ce", []).map((person) => person.address)).toEqual([CEDAR.address]);
    expect(builds.count, "each account derives its own book once").toBe(2);
  });

  it("is not built twice for the second line while nothing changed", async () => {
    builds.count = 0;
    const w = world(await storeWith(TWO_LETTERS, []), "one account");
    const to = w.port.suggest("cedar", []);
    /* The Cc line asks with the person the To line already holds left out. */
    const cc = w.port.suggest("har", [CEDAR.address]);
    expect(builds.count, "two lines over an unchanged mirror").toBe(1);
    expect(to).toEqual(w.fresh("cedar"));
    expect(cc).toEqual(w.fresh("har", [CEDAR.address]));
    expect(cc.map((person) => person.address)).toContain(HARBOUR.address);
    expect(cc.map((person) => person.address)).not.toContain(CEDAR.address);
  });
});
