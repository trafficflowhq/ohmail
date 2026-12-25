/** @vitest-environment jsdom */
/**
 * UNDO AFTER OTHER ACTIONS, OFFLINE WORK AND A RELOAD. Two devices on one account over the real
 * API: fourteen operations in a changing order, z pressed at three moments, one held delete taken
 * back inside its window and one left to stand, a disconnect with queued work, a restart that finds
 * the queue, and a second device's changes an Undo on the first must not touch. The account's model
 * is kept beside the run; every press is checked against the production deadline and the press's
 * own result, and at the end both mirrors and the database are compared against the model, letter
 * by letter, including the fields no operation touched.
 */
import type { EngineMessage, EngineMutation } from "@ohmail/wire";
import type { ToastOptions } from "@ohmail/ui";
import { IDBFactory } from "fake-indexeddb";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import * as React from "react";
import { act } from "react";
import { render } from "@testing-library/react";
import { HttpAdapter, IndexedDbMirrorStore, OhmailEngine, type FetchLike } from "@ohmail/client-engine";
import { placeLabel } from "@ohmail/app-logic/text/format";
import { useShellDispatch, type ShellDispatch } from "@ohmail/app-logic/press/shell-dispatch";
import { deleteIntentsKey } from "@ohmail/app-logic/press/delete-intents";
import { accountSettings, flagState, folderState, mailboxes, messageStates, messages as messageRows } from "@trafficflow/db";
import { apiRoutes, createApp, type ApiDeps } from "@trafficflow/api";
import { FIXED_NOW, makeDeps, seedMailbox, seedMessage, seedSession } from "../packages/api/test/helpers.js";
import messages from "../apps/webapp/messages/en.json";
import { settleFirstPaint } from "../apps/webapp/test/_first-paint.js";

const app = createApp(apiRoutes);
const h = React.createElement;
/** One account, one journal: both devices mount the spine under this scope. */
const SCOPE = "acct-undo-devices";

/* A real macrotask turn whatever the file does to the clock, read when this module loads. */
const realSetTimeout = globalThis.setTimeout.bind(globalThis);

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

type Field = "folder" | "unread" | "pile" | "delete";
type Letter = { subject: string; folder: string; unread: boolean; pile: string };
/** One operation and the one field of one letter its own Undo puts back. */
type Op = { name: string; device: string; letter: string; field: Field; prior: unknown; undone: boolean };
/** One recorded offer toast, with the door's own deadline and the fade rule that reads it. */
type Offer = { op: Op; device: string; at: number; until: number; fades: boolean; taken: boolean; gone: boolean };
type Recorded = { message: string; opts: ToastOptions | undefined; at: number };
type Device = {
  name: string; owner: string; factory: IDBFactory;
  store: IndexedDbMirrorStore | null; engine: OhmailEngine | null;
  dispatch: { current: ShellDispatch | null }; toasts: Recorded[]; stop: (() => void) | null;
};

/* The production English words, read from the same catalog the shell mounts: the spine asks for
   a key and its values, so the run speaks them without the provider around it. */
const catalog = messages as Record<string, unknown>;
const translate = (key: string, values?: Record<string, string | number | boolean | Date | null | undefined>): string => {
  const hit = key.split(".").reduce<unknown>((node, part) =>
    typeof node === "object" && node !== null ? (node as Record<string, unknown>)[part] : undefined, catalog);
  if (typeof hit !== "string") return key;
  return values === undefined ? hit : hit.replace(/\{(\w+)\}/g, (whole, name) => String(values[name] ?? whole));
};

const rowsOf = (scope: string): string[] => {
  const raw = window.localStorage.getItem(deleteIntentsKey(scope));
  return raw === null ? [] : (JSON.parse(raw) as Array<{ id: string }>).map((row) => row.id);
};

let teardowns: Array<() => Promise<void>> = [];
beforeEach(() => { teardowns = []; });
afterEach(async () => {
  for (const stop of [...teardowns].reverse()) {
    try { await stop(); } catch { /* cleanup must not mask the run's own answer */ }
  }
  teardowns = [];
  vi.useRealTimers();
  window.localStorage.clear();
});

describe("undo between devices", () => {
  it.each([17, 18])("the newest available Undo changes only its own action, seed %i", async (seed) => {
    await round(seed);
  }, 90_000);
});

async function round(seed: number): Promise<void> {
  const fold = seed === 17 ? "ohmail/News" : "ohmail/Receipts";
  const other = seed === 17 ? "ohmail/Receipts" : "ohmail/News";
  /* The shared template tarball goes through Blob and Response, which jsdom replaces with
     objects that have no arrayBuffer; this file asks for the migration replay itself instead.
     Scoped to this run and restored, so no other file inherits it. */
  const templateFlag = process.env.OHMAIL_PGLITE_TEMPLATE;
  process.env.OHMAIL_PGLITE_TEMPLATE = "0";
  let made: Awaited<ReturnType<typeof makeDeps>>;
  try {
    made = await makeDeps(FIXED_NOW, {});
  } finally {
    if (templateFlag === undefined) delete process.env.OHMAIL_PGLITE_TEMPLATE;
    else process.env.OHMAIL_PGLITE_TEMPLATE = templateFlag;
  }
  const { db, deps, clock } = made;
  const session = await seedSession(db, { now: FIXED_NOW });
  /* "Use folders" on: /sync then lists the mailbox's own folders, and a move into Archive
     needs one the mirror holds. Off, the engine refuses that move before any wire. */
  await db.insert(accountSettings).values({ accountId: session.accountId, foldersEnabledAt: FIXED_NOW });
  const mailboxId = await seedMailbox(db, {
    accountId: session.accountId,
    folders: ["INBOX", "Archive", "Trash", "ohmail/News", "ohmail/Receipts"].map((folder) => ({ folder })),
  });
  await db.update(mailboxes).set({ trashFolder: "Trash" });
  const seeds: Array<[string, boolean]> = [["one", false], ["two", false], ["three", true]];
  const ids: Record<string, string> = {};
  const model = new Map<string, Letter>();
  for (const [i, [subject, unread]] of seeds.entries()) {
    const m = await seedMessage(db, {
      accountId: session.accountId, mailboxId, subject, fromAddress: `sender-${i}@people.example`,
      folder: "INBOX", date: FIXED_NOW, arrivedAt: FIXED_NOW, unread,
      nativeLocator: { folder: "INBOX", ref: `1:${i + 1}` },
    });
    ids[subject] = m.id;
    model.set(subject, { subject, folder: "INBOX", unread, pile: "none" });
  }

  /* The wall clock is faked from here on: the offers' deadlines are production ones over
     Date.now, so crossing one is a deliberate turn of the clock, never a wait. The engine and the
     server keep the harness's own advanceable clock, as every-act-once does. */
  vi.useFakeTimers();

  const offline = { value: false };
  const requests: Array<{ method: string; path: string }> = [];
  const fetchImpl: FetchLike = async (url, init) => {
    if (offline.value) throw new TypeError("fetch failed");
    requests.push({ method: init?.method ?? "GET", path: new URL(url).pathname });
    const headers = new Headers(init?.headers as HeadersInit | undefined);
    headers.set("authorization", `Bearer ${session.token}`);
    return app.handle(new Request(url, { ...init, headers }), { ...(deps as ApiDeps), session: null, idempotency: null });
  };

  const makeDevice = (name: string, owner: string): Device => ({
    name, owner, factory: new IDBFactory(), store: null, engine: null,
    dispatch: { current: null }, toasts: [], stop: null,
  });
  const a = makeDevice("a", "dev-a");
  const b = makeDevice("b", "dev-b");
  teardowns.push(async () => {
    for (const device of [a, b]) {
      if (device.stop !== null) await act(async () => { device.stop!(); });
      device.engine?.dispose();
      device.store?.close();
    }
  });

  const startEngine = async (device: Device, sync: boolean): Promise<void> => {
    device.store = new IndexedDbMirrorStore({ owner: device.owner, factory: device.factory });
    device.engine = new OhmailEngine({
      adapter: new HttpAdapter({ baseUrl: "http://localhost", fetch: fetchImpl }),
      store: device.store, now: () => clock.now(), outboxAutoReplay: false,
    });
    try {
      await advanceWhile(device.engine.start());
    } catch (err) {
      /* A restart on a dead line: the mirror hydrates from the store, the sync answer fails and
         the queue stands for the reconnect. A restart on a live line must not swallow anything. */
      if (!offline.value) throw err;
    }
    if (sync && !offline.value) await advanceWhile(device.engine.syncOnce());
  };

  const drain = async (ms: number): Promise<void> => {
    await act(async () => {
      await vi.advanceTimersByTimeAsync(ms);
      await new Promise((resolve) => { realSetTimeout(resolve, 0); });
    });
  };

  /** Advances the clock while a promise is pending: IndexedDB events are timers under the faked
      clock, and nothing else would fire them. Callers that touch React wrap this in an act. */
  const advanceWhile = async <T,>(work: Promise<T>): Promise<T> => {
    let done = false;
    void work.then(() => { done = true; }, () => { done = true; });
    for (let i = 0; i < 10_000 && !done; i++) await vi.advanceTimersByTimeAsync(5);
    if (!done) throw new Error("the work never settled under the clock");
    return await work;
  };

  /** The room's seam: the dispatch spine over the engine and the mirror, its toasts recorded. */
  const mount = async (device: Device): Promise<void> => {
    const engine = device.engine!;
    function Probe(): null {
      const [, setV] = React.useState(0);
      React.useEffect(() => engine.subscribe(() => setV((x) => x + 1)), []);
      const reader = engine.read();
      device.dispatch.current = useShellDispatch({
        engine, reader, t: translate, placeLabel, demo: false, refreshFacts: () => {}, scope: SCOPE,
        toast: (message: string, opts?: ToastOptions) => { device.toasts.push({ message, opts, at: Date.now() }); },
      });
      return null;
    }
    const view = render(h(Probe));
    device.stop = () => view.unmount();
    /* The boot replay awaits the mirror itself; the same pump lets it settle. */
    await act(async () => { await advanceWhile(engine.hydrate()); });
    await drain(50);
    await settleFirstPaint();
    await drain(50);
    /* No probe on this shell: the delete asks nothing of a roster that never answers. */
    device.dispatch.current!.rosterRef.current = { kind: "absent" };
  };

  const settle = async (device: Device): Promise<void> => {
    const engine = device.engine!;
    for (let i = 0; i < 14 && engine.pendingMutations().length > 0; i++) {
      clock.advance(20_000);
      await drain(50);
      await act(async () => { await advanceWhile(engine.flushPending()); });
    }
    await drain(0);
    await act(async () => { await advanceWhile(engine.syncOnce()); });
  };

  const journalCleared = async (device: Device, what: string): Promise<void> => {
    for (let i = 0; i < 80; i++) {
      if (rowsOf(SCOPE).length === 0) return;
      await drain(25);
      await act(async () => { await advanceWhile(device.engine!.flushPending()); });
    }
    throw new Error(`the journal never cleared: ${what}`);
  };

  const mirrorLines = (device: Device): string[] =>
    device.engine!.read().entries<EngineMessage>("message").map(({ entity: m }) =>
      `${m.subject}: ${m.folder}, ${m.unread ? "unread" : "read"}, ${m.triage?.state ?? "none"}`).sort();
  const expectedLines = (gone: string[] = []): string[] =>
    [...model.values()].filter((l) => !gone.includes(l.subject))
      .map((l) => `${l.subject}: ${l.folder}, ${l.unread ? "unread" : "read"}, ${l.pile}`).sort();

  const folderOf = async (subject: string): Promise<string | undefined> =>
    (await db.select().from(folderState)).find((r) => r.messageId === ids[subject])?.desiredFolder;
  const seenOf = async (subject: string): Promise<boolean | undefined> =>
    (await db.select().from(flagState)).find((r) => r.messageId === ids[subject])?.desiredSeen;

  const offers: Offer[] = [];
  const plan = (device: Device, letter: string, field: Field, prior: unknown): Op => ({
    name: `${letter} ${field}`, device: device.name, letter, field, prior, undone: false,
  });
  /** Every offer toast an operation raised joins that operation, never another's. The door strips
      `undo` off its options and signs the offer with its key; the deadline rules are the door's. */
  const scan = (device: Device, from: number, op: Op): void => {
    for (const rec of device.toasts.slice(from)) {
      const o = rec.opts;
      if (o?.actionKey === "z" && o.onAction !== undefined) {
        const until = o.actionDeadline ?? rec.at + (o.duration ?? 2600);
        offers.push({
          op, device: device.name, at: rec.at, until,
          fades: o.undoDuringFade === true || o.actionDeadline === undefined,
          taken: false, gone: false,
        });
      }
    }
  };

  const performOp = async (
    device: Device, op: Op, mutation: EngineMutation, sentence: string, quiet = false,
  ): Promise<void> => {
    const from = device.toasts.length;
    let stood = false;
    await act(async () => {
      stood = await advanceWhile(device.dispatch.current!.mutateAndReport(mutation, sentence));
    });
    expect(stood, `the press "${op.name}" did not stand`).toBe(true);
    /* Quiet is the offline press: flushing into a dead line would spend the queue, not settle it. */
    if (quiet) await drain(0);
    else await settle(device);
    scan(device, from, op);
  };

  /** The real z entry. Its own result, against the newest offer, decides what was taken back. */
  const pressZ = async (device: Device, label: string): Promise<boolean> => {
    const before = requests.length;
    const now = Date.now();
    /* The door takes the newest act only: a dead one ends the walk and an older offer is never reached. */
    const last = offers.filter((e) => e.device === device.name && !e.taken && !e.gone && !e.op.undone).at(-1);
    const open = last !== undefined && (last.fades ? now <= last.until : now < last.until);
    let took = false;
    await act(async () => { took = device.dispatch.current!.runArmedUndo(); });
    expect(took, `${label}: the press result against the newest offer`).toBe(open);
    if (!took) {
      expect(requests.length, `${label}: a press that took nothing changed the line`).toBe(before);
      return false;
    }
    const op = last!.op;
    expect(op.undone, `${label}: the taken offer belonged to an operation already undone`).toBe(false);
    op.undone = true;
    for (const e of offers) if (e.op === op) e.taken = true;
    /* The operation restores its own prior fields, never a whole older message. */
    if (op.field !== "delete") {
      const letter = model.get(op.letter)!;
      if (op.field === "folder") letter.folder = op.prior as string;
      else if (op.field === "unread") letter.unread = op.prior as boolean;
      else letter.pile = op.prior as string;
    }
    return true;
  };

  const holdDelete = async (device: Device, letter: string, label: string): Promise<Op> => {
    const op = plan(device, letter, "delete", null);
    const from = device.toasts.length;
    let armed = false;
    await act(async () => { armed = device.dispatch.current!.deleting.remove([{ id: ids[letter]!, mailboxId }]); });
    expect(armed, `${label}: the held delete did not arm`).toBe(true);
    await drain(0);
    expect(rowsOf(SCOPE), `${label}: the press was not written to the journal`).toHaveLength(1);
    scan(device, from, op);
    return op;
  };

  /** The restart: hook and engine are recreated; the journal and the device store are kept. */
  const reload = async (device: Device): Promise<void> => {
    expect(rowsOf(SCOPE), `${device.name} restarted with a window still open`).toEqual([]);
    const hook = device.dispatch.current;
    if (device.stop !== null) await act(async () => { device.stop!(); });
    device.stop = null;
    device.engine!.dispose();
    device.store!.close();
    await startEngine(device, true);
    /* No toast carries across a reload: the recorder starts empty and the old offers are gone. */
    device.toasts = [];
    for (const e of offers) if (e.device === device.name) e.gone = true;
    await mount(device);
    expect(device.dispatch.current, "the restart did not recreate the dispatch hook").not.toBe(hook);
  };

  await startEngine(a, true);
  await startEngine(b, true);
  await mount(a);
  await mount(b);
  expect(mirrorLines(a), "the letters did not reach the first device").toHaveLength(3);

  /* op1 — move one to this seed's folder. Its Undo names the folder and nothing else. */
  const op1 = plan(a, "one", "folder", "INBOX");
  await performOp(a, op1, { kind: "move", messageId: ids.one!, folder: fold }, "Moved 1");
  model.get("one")!.folder = fold;

  /* op2 — toggle the same letter's read flag: a second offer on another field of it. */
  const twoUnread = !model.get("one")!.unread;
  const op2 = plan(a, "one", "unread", model.get("one")!.unread);
  await performOp(a, op2, { kind: "mark_seen", messageIds: [ids.one!], unread: twoUnread }, "Marked 1");
  model.get("one")!.unread = twoUnread;
  expect(await folderOf("one"), "marking changed a folder").toBe(fold);

  /* op3 — move two to its existing Archive folder. */
  const op3 = plan(a, "two", "folder", "INBOX");
  await performOp(a, op3, { kind: "move", messageId: ids.two!, folder: "Archive" }, "Moved 1");
  model.get("two")!.folder = "Archive";

  /* The first z: the newest offer takes it, and only its own action goes back. */
  expect(await pressZ(a, "the first z"), "the newest offer did not take the press").toBe(true);
  expect(model.get("two")!.folder, "the taken-back move did not restore its folder").toBe("INBOX");
  expect(model.get("one")!.folder, "an older offer's letter changed with the newer one").toBe(fold);
  expect(model.get("one")!.unread, "an older offer's flag changed with the newer one").toBe(true);
  await settle(a);
  expect(await folderOf("two"), "the undone move still stands on the server").toBe("INBOX");
  expect(await folderOf("one"), "the undone move touched an older press").toBe(fold);
  expect(await seenOf("one"), "the older mark was taken with the newer offer").toBe(false);

  /* op4 — park two. Its offer is the one whose deadline this run crosses on purpose. */
  const op4 = plan(a, "two", "pile", "none");
  await performOp(a, op4, { kind: "triage_set", messageId: ids.two!, state: "set_aside" }, "Parked 1");
  model.get("two")!.pile = "set_aside";

  const firstDeadline = Math.max(
    ...offers.filter((e) => e.device === "a" && !e.gone).map((e) => e.until),
  );
  await drain(Math.max(0, firstDeadline + 1 - Date.now()));
  const modelBefore = JSON.stringify([...model]);
  expect(await pressZ(a, "z after the window closed"), "the closed window took the press").toBe(false);
  expect(JSON.stringify([...model]), "a press that took nothing changed the model").toBe(modelBefore);
  expect(a.toasts.at(-1)!.message, "the refused press did not say so").not.toMatch(/^Undone/);

  /* op5 — a held delete, taken back at once: it never reaches the server. */
  await holdDelete(a, "three", "op5");
  expect(await pressZ(a, "z at once after the delete"), "the delete offer did not take the press").toBe(true);
  expect(rowsOf(SCOPE), "the undone delete left a row in the journal").toEqual([]);
  expect(model.get("three")!.folder, "the taken-back delete moved the letter").toBe("INBOX");
  await settle(a);
  expect(requests.filter((r) => r.method === "DELETE"), "an undone held delete reached the server").toEqual([]);
  expect(a.toasts.some((t) => t.message.startsWith("Undone")), "the undone delete said nothing").toBe(true);

  /* ops 6-8 — the second device marks, moves and parks on the same letters. */
  const sixUnread = !model.get("three")!.unread;
  const op6 = plan(b, "three", "unread", model.get("three")!.unread);
  await performOp(b, op6, { kind: "mark_seen", messageIds: [ids.three!], unread: sixUnread }, "Marked 1");
  model.get("three")!.unread = sixUnread;

  const op7 = plan(b, "one", "folder", model.get("one")!.folder);
  await performOp(b, op7, { kind: "move", messageId: ids.one!, folder: other }, "Moved 1");
  model.get("one")!.folder = other;

  const op8 = plan(b, "three", "pile", model.get("three")!.pile);
  await performOp(b, op8, { kind: "triage_set", messageId: ids.three!, state: "set_aside" }, "Parked 1");
  model.get("three")!.pile = "set_aside";

  await act(async () => { await advanceWhile(a.engine!.syncOnce()); });
  expect(mirrorLines(a), "the sync did not bring the second device's work").toEqual(expectedLines());

  /* op9 — the first device toggles a flag on the letter the second device moved. */
  const nineUnread = !model.get("one")!.unread;
  const op9 = plan(a, "one", "unread", model.get("one")!.unread);
  await performOp(a, op9, { kind: "mark_seen", messageIds: [ids.one!], unread: nineUnread }, "Marked 1");
  model.get("one")!.unread = nineUnread;
  expect(await pressZ(a, "z after the second device worked"), "the offer did not take the press").toBe(true);
  expect(model.get("one")!.folder, "the Undo of a flag touched the folder the other device moved").toBe(other);
  await settle(a);
  expect(await folderOf("one"), "the second device's move did not survive the Undo").toBe(other);
  /* The undo restored the flag to unread, so the row says unread again. */
  expect(await seenOf("one"), "the Undo did not take its own flag back").toBe(false);

  /* op10 moves two, op11 toggles its flag — then the press, after another operation: only the
     toggle's own field goes back, the move stands and its offer stays for later. */
  const op10 = plan(a, "two", "folder", model.get("two")!.folder);
  await performOp(a, op10, { kind: "move", messageId: ids.two!, folder: fold }, "Moved 1");
  model.get("two")!.folder = fold;

  const elevenUnread = !model.get("two")!.unread;
  const op11 = plan(a, "two", "unread", model.get("two")!.unread);
  await performOp(a, op11, { kind: "mark_seen", messageIds: [ids.two!], unread: elevenUnread }, "Marked 1");
  model.get("two")!.unread = elevenUnread;
  expect(await pressZ(a, "z after another operation"), "the newer offer did not take the press").toBe(true);
  expect(model.get("two")!.unread, "the toggle did not go back").toBe(!elevenUnread);
  expect(model.get("two")!.folder, "the toggle's Undo touched the move beside it").toBe(fold);
  await settle(a);
  expect(await folderOf("two"), "the move beside the toggle did not survive").toBe(fold);

  /* op12 — the delete that stands: its window closes on its own and the letter goes to Trash. */
  const op12 = await holdDelete(a, "one", "op12");
  const lastWindow = Math.max(...offers.filter((e) => e.op === op12).map((e) => e.until));
  await drain(Math.max(0, lastWindow + 1 - Date.now()));
  await journalCleared(a, "op12");
  await settle(a);
  model.get("one")!.folder = "Trash";
  const deletes = requests.filter((r) => r.method === "DELETE");
  expect(deletes.length, "the completed delete did not ask for the Trash once").toBe(1);
  expect(deletes[0]!.path.endsWith(`/messages/${ids.one}`), "the delete asked for another letter").toBe(true);
  expect(requests.filter((r) => /expunge|purge/i.test(r.path)), "a delete asked for more than the Trash").toEqual([]);
  expect(mirrorLines(a), "the deleted letter still stands in the mirror").toEqual(expectedLines(["one"]));

  /* op13 — a move on a dead line: it queues on this device instead of landing. */
  offline.value = true;
  const op13 = plan(a, "three", "folder", model.get("three")!.folder);
  await performOp(a, op13, { kind: "move", messageId: ids.three!, folder: "Archive" }, "Moved 1", true);
  model.get("three")!.folder = "Archive";
  expect(a.engine!.pendingMutations().length, "the offline move was not queued").toBeGreaterThan(0);

  if (seed === 17) {
    /* Reconnect and flush first: this restart finds nothing pending. */
    offline.value = false;
    await settle(a);
    expect(a.engine!.pendingMutations().length, "the queued move did not land after reconnecting").toBe(0);
    await reload(a);
    expect(a.engine!.pendingMutations().length, "the restart found work it should not have").toBe(0);
  } else {
    /* Restart with the work still pending: the queue rides the store across the reload. */
    await reload(a);
    expect(a.engine!.pendingMutations().length, "the queued move did not survive the restart").toBeGreaterThan(0);
    offline.value = false;
    await settle(a);
    expect(a.engine!.pendingMutations().length, "the restarted queue did not land").toBe(0);
  }

  /* op14 — on the recreated hook: a toggle and its Undo, through the door that came back with it. */
  const fourteenUnread = !model.get("three")!.unread;
  const op14 = plan(a, "three", "unread", model.get("three")!.unread);
  await performOp(a, op14, { kind: "mark_seen", messageIds: [ids.three!], unread: fourteenUnread }, "Marked 1");
  model.get("three")!.unread = fourteenUnread;
  expect(await pressZ(a, "z after the restart"), "the restarted hook's offer did not take").toBe(true);
  expect(model.get("three")!.unread, "the restarted toggle did not go back").toBe(!fourteenUnread);

  /* End: both engines flushed, every deadline passed, the account read as every-act-once reads it. */
  await settle(a);
  await settle(b);
  const finalDeadline = Math.max(...offers.map((e) => e.until));
  await drain(Math.max(0, finalDeadline + 1 - Date.now()));
  expect(rowsOf(SCOPE), "the delete journal still holds a press after every deadline").toEqual([]);
  expect(
    a.engine!.pendingMutations().concat(b.engine!.pendingMutations()), "work still waits on a device",
  ).toEqual([]);
  expect(
    a.engine!.abandoned().concat(b.engine!.abandoned()), "a write was given up",
  ).toEqual([]);

  const [held, folders, flags, states] = await Promise.all([
    db.select().from(messageRows), db.select().from(folderState), db.select().from(flagState),
    db.select().from(messageStates),
  ]);
  const account = held.map((m) => {
    const seen = flags.find((f) => f.messageId === m.id)?.desiredSeen ?? !m.unread;
    return `${m.subject}: ${folders.find((f) => f.messageId === m.id)?.desiredFolder}, `
      + `${seen ? "read" : "unread"}, ${states.find((x) => x.messageId === m.id)?.state ?? "none"}`;
  }).sort();
  expect(held.length, "a message vanished or was duplicated").toBe(3);
  expect(account, "the account does not hold what the model says").toEqual(
    [...model.values()].map((l) => `${l.subject}: ${l.folder}, ${l.unread ? "unread" : "read"}, ${l.pile}`).sort(),
  );
  /* The deleted letter left the mirrors with its tombstone; the account still holds it, in Trash. */
  expect(mirrorLines(a), "the first mirror disagrees with the model").toEqual(expectedLines(["one"]));
  expect(mirrorLines(b), "the second mirror disagrees with the model").toEqual(expectedLines(["one"]));
  expect(
    offers.filter((e) => e.device === "b").every((e) => !e.op.undone),
    "the first device's presses took the second device's offers",
  ).toBe(true);
  expect(b.toasts.every((t) => !t.message.startsWith("Undone")), "an Undo landed on the second device").toBe(true);
}