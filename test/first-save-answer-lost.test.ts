import { randomUUID } from "node:crypto";
import type { EngineMutation } from "@ohmail/wire";
import { IDBFactory } from "fake-indexeddb";
import { describe, expect, it } from "vitest";
import { drafts, idempotencyKeys } from "@trafficflow/db";
import { apiRoutes, createApp, SCHEDULED_SEND_CRON_PATH, type ApiDeps } from "@trafficflow/api";
import type { OpenSendAdapter, OutboundMessage } from "@trafficflow/core/mail";
import { HttpAdapter, IndexedDbMirrorStore, OhmailEngine, type FetchLike } from "@ohmail/client-engine";
import { FIXED_NOW, makeDeps, req, seedMessage, seedSession } from "../packages/api/test/helpers.js";

/**
 * A LETTER'S FIRST SAVE WHOSE ANSWER WAS LOST, and the person writes on without a connection. The engine,
 * its HTTP adapter and the real drafts routes over one database: whichever answer the line loses, and
 * across a restart, the account ends with one draft that holds the last words.
 */
const app = createApp(apiRoutes);
const KEY = randomUUID();
const DAY = 25 * 3_600_000;
type Save = Extract<EngineMutation, { kind: "draft_save" }>;

/** How the server answers the scheduling questions: today's server can tell, an older one cannot. */
type Server = "today" | "older";

/** The scheduled-send pass's own door, keyed by the secret its timer carries. */
const PASS_SECRET = "first-save-answer-lost-pass-fixture-token";

/** How the lookup by create key is answered: the real route, or an answer no route of this release gives. */
type Lookup = "ok" | "unknown route" | "refused" | "away";

/** The switch's other answers, in the API's own envelope: an older server has no such route, a refusal is a verdict on the ask, an outage is no answer at all. */
function lookupAnswer(how: Exclude<Lookup, "ok">): Response {
  const said = how === "refused" ? { status: 403, code: "forbidden" }
    : how === "away" ? { status: 503, code: "db_busy" } : { status: 404, code: "not_found" };
  return new Response(JSON.stringify({ error: { code: said.code, message: said.code } }), {
    status: said.status, headers: { "content-type": "application/json" },
  });
}

async function world() {
  const { db, deps, clock } = await makeDeps(FIXED_NOW);
  /* The server's OWN doors: the scheduled-send pass, armed and poked as its timer would, and a
     transport that records what went out. No device's line runs through either. */
  deps.alerts = { secret: PASS_SECRET };
  const delivered: OutboundMessage[] = [];
  const transport: OpenSendAdapter = async () => ({
    async send(msg: OutboundMessage) { delivered.push(msg); return { providerMessageId: msg.messageId! }; },
    async messageInSent() { return false; },
    async close() { /* nothing to tear down */ },
  });
  deps.services!.sendAdapter = transport;
  const s = await seedSession(db, { now: FIXED_NOW, accessExpiresAt: new Date(FIXED_NOW.getTime() + 9 * DAY) });
  const { mailboxId } = await seedMessage(db, {
    accountId: s.accountId,
    folder: "INBOX",
    subject: "Hello",
    fromAddress: "mia@people.example",
  });
  /** What the line does with the next requests, in order; `ok` once the list is empty. */
  const line: Array<"ok" | "answer lost"> = [];
  let cut = false;
  let ahead = 0;
  /** How the lookup by create key is answered; "ok" lets the real route answer. */
  let lookup: Lookup = "ok";
  /** How the server answers the scheduling questions; "today" lets the real routes answer. */
  let server: Server = "today";
  /** Every scheduling request this line has carried, POSTs in order. */
  const schedulePosts: string[] = [];
  /** Every text a save of these devices put on the account, in order. */
  const wrote: string[] = [];
  const asked = { create: (): void => undefined };
  const fetchImpl: FetchLike = async (url, init) => {
    const write = (init?.method ?? "GET") !== "GET";
    const fate = cut ? "cut" : write ? line.shift() : undefined;
    if (fate === "cut") throw new TypeError("fetch failed");
    if (url.includes("by=create-key")) asked.create();
    if (url.includes("by=create-key") && lookup !== "ok") return lookupAnswer(lookup);
    if ((init?.method ?? "GET") === "POST" && url.includes("/schedule")) schedulePosts.push(url);
    /* AN OLDER SERVER: send-attempt is answered with {found} only, a word on the appointment or not,
       and the scheduling press is not heard of — the request goes on WITHOUT it, so no receipt stands
       under it and a second one schedules again. */
    if (server === "older" && !write && url.includes("/send-attempt")) {
      return new Response(JSON.stringify({ found: false }), { status: 200, headers: { "content-type": "application/json" } });
    }
    if (server === "older" && (init?.method ?? "GET") === "POST" && url.includes("/schedule") && typeof init?.body === "string") {
      const body = JSON.parse(init.body) as Record<string, unknown>;
      delete body.schedulePress;
      init = { ...init, body: JSON.stringify(body) };
    }
    const headers = new Headers(init?.headers as HeadersInit | undefined);
    headers.set("authorization", `Bearer ${s.token}`);
    const res = await app.handle(new Request(url, { ...init, headers }), {
      ...(deps as ApiDeps),
      session: null,
      idempotency: null,
    });
    if (write && res.ok && typeof init?.body === "string") wrote.push((JSON.parse(init.body) as { body?: string }).body ?? "");
    if (fate === "answer lost") throw new TypeError("fetch failed");
    return res;
  };
  const factory = new IDBFactory();
  const open = async (disk = factory): Promise<{ engine: OhmailEngine; store: IndexedDbMirrorStore }> => {
    const store = new IndexedDbMirrorStore({ owner: "acct-first-save", factory: disk });
    const engine = new OhmailEngine({
      adapter: new HttpAdapter({ baseUrl: "http://localhost", fetch: fetchImpl }),
      store,
      now: () => new Date(clock.now().getTime() + ahead),
      outboxAutoReplay: false,
    });
    await engine.start();
    return { engine, store };
  };
  const save = (body: string): Save => ({
    kind: "draft_save",
    draftId: null,
    mailboxId,
    subject: "Plans",
    body,
    to: [{ name: null, address: "mia@people.example" }],
    cc: [],
    bcc: [],
  });
  const rows = async (): Promise<string[]> =>
    (await db.select({ body: drafts.body }).from(drafts)).map((r) => r.body ?? "").sort();
  /** Another device's line: the same server, but nothing is cut on it and no answer is lost on it. */
  const straight: FetchLike = async (url, init) => {
    const headers = new Headers(init?.headers as HeadersInit | undefined);
    headers.set("authorization", `Bearer ${s.token}`);
    return app.handle(new Request(url, { ...init, headers }), {
      ...(deps as ApiDeps),
      session: null,
      idempotency: null,
    });
  };
  /** The scheduled-send pass, poked as its timer fires it: the server's own door, not a device's line. */
  const pass = async (): Promise<void> => {
    const res = await app.handle(req("GET", SCHEDULED_SEND_CRON_PATH, { bearer: PASS_SECRET }), deps as ApiDeps);
    expect(res.ok, `the pass answered ${res.status}`).toBe(true);
  };
  return {
    db,
    clock,
    wrote,
    delivered,
    schedulePosts,
    fetchImpl,
    straight,
    pass,
    asked,
    open,
    /** Everything well: the queue goes out and the account is read, a few times over. */
    settle: async (engine: OhmailEngine) => {
      for (let i = 0; i < 4; i++) {
        clock.advance(60_000);
        await engine.flushPending();
        await engine.syncOnce();
      }
    },
    save,
    rows,
    line,
    ahead: (ms: number) => { ahead = ms; },
    lookup: (how: Lookup) => { lookup = how; },
    server: (how: Server) => { server = how; },
    offline: (on: boolean) => {
      cut = on;
    },
  };
}

describe("a letter written on after the answer to its first save was lost", () => {
  it.each([
    ["the first save's answer", ["answer lost"]],
    ["and the next save's answer too", ["answer lost", "answer lost"]],
  ] as const)("%s: one draft with the last words", async (_what, losses) => {
    const w = await world();
    let { engine, store } = await w.open();
    w.line.push(losses[0]);
    expect((await engine.mutate(w.save("One."), { key: KEY })).status).toBe("queued");
    expect(await w.rows(), "the precondition: the server made the row").toEqual(["One."]);
    w.offline(true);
    expect((await engine.mutate(w.save("One. Two."), { key: KEY })).status).toBe("queued");
    store.close();

    w.offline(false);
    ({ engine, store } = await w.open());
    // The create is refused for its other words, and the save that follows it may lose its answer again.
    if (losses.length === 2) w.line.push("ok", "answer lost");
    await engine.flushPending();
    if (losses.length === 2) {
      expect(engine.pendingMutations(), "the precondition: the second answer was lost").toHaveLength(1);
      await engine.flushPending();
    }
    expect(await w.rows()).toEqual(["One. Two."]);
    expect([engine.pendingMutations(), engine.abandoned()]).toEqual([[], []]);
    store.close();
  });

  it("a draft changed on another device meanwhile keeps its words, and these become a new draft", async () => {
    const w = await world();
    const { engine, store } = await w.open();
    w.line.push("answer lost");
    await engine.mutate(w.save("One."), { key: KEY });
    w.offline(true);
    await engine.mutate(w.save("One. Two."), { key: KEY });
    await w.db.update(drafts).set({ body: "One. From the phone." });
    w.offline(false);
    await engine.flushPending();
    expect(await w.rows()).toEqual(["One. From the phone.", "One. Two."]);
    store.close();
  });
});

/**
 * A DEVICE CLOCK THAT JUMPS A DAY AHEAD MAKES NO SECOND DRAFT: the server, asked by the create's key,
 * says whether the letter still has a row; the device's own clock may be the one that is wrong.
 */
describe("a device clock a day ahead", () => {
  it("a device clock a day ahead makes no second draft: the server is asked first", async () => {
    const w = await world();
    const { engine, store } = await w.open();
    w.line.push("answer lost");
    await engine.mutate(w.save("One."), { key: KEY });
    w.ahead(DAY);
    await w.settle(engine);
    expect(await w.rows()).toEqual(["One."]);
    store.close();
  });

  it("offline words after the lost answer land on the one draft when the clock jumps", async () => {
    const w = await world();
    const { engine, store } = await w.open();
    w.line.push("answer lost");
    await engine.mutate(w.save("One."), { key: KEY });
    w.offline(true);
    await engine.mutate(w.save("One. Two."), { key: KEY });
    w.ahead(DAY);
    w.offline(false);
    await w.settle(engine);
    expect(await w.rows()).toEqual(["One. Two."]);
    store.close();
  });

  it("a server without the lookup keeps the one draft when the clock jumps", async () => {
    const w = await world();
    const { engine, store } = await w.open();
    w.line.push("answer lost");
    await engine.mutate(w.save("One."), { key: KEY });
    w.lookup("unknown route");
    w.ahead(DAY);
    await w.settle(engine);
    expect(await w.rows()).toEqual(["One."]);
    store.close();
  });

  it("a refused lookup abandons no letter and loses no word", async () => {
    const w = await world();
    const { engine, store } = await w.open();
    w.line.push("answer lost");
    await engine.mutate(w.save("One."), { key: KEY });
    w.ahead(DAY);
    w.lookup("refused");
    /* The question meets the refusal while the letter's words are still the ones its key went out with:
       the create then goes on under that key and the server replays the draft it made. */
    await engine.flushPending();
    expect(engine.abandoned(), "a refusal of the question is no verdict on the letter").toEqual([]);
    w.lookup("ok");
    w.offline(true);
    await engine.mutate(w.save("One. Two."), { key: KEY });
    w.offline(false);
    await w.settle(engine);
    expect(await w.rows()).toEqual(["One. Two."]);
    store.close();
  });

  it("an away server holds the save until the lookup answers", async () => {
    const w = await world();
    const { engine, store } = await w.open();
    w.line.push("answer lost");
    await engine.mutate(w.save("One."), { key: KEY });
    w.offline(true);
    await engine.mutate(w.save("One. Two."), { key: KEY });
    w.offline(false);
    w.lookup("away");
    w.ahead(DAY);
    await w.settle(engine);
    expect(engine.pendingMutations(), "the save waits while the server is away").not.toHaveLength(0);
    expect(await w.rows()).toEqual(["One."]);
    w.lookup("ok");
    await w.settle(engine);
    expect(await w.rows()).toEqual(["One. Two."]);
    store.close();
  });

  it("a server that says for certain nothing was made leaves one draft when the clock jumps", async () => {
    const w = await world();
    const { engine, store } = await w.open();
    w.offline(true);
    await engine.mutate(w.save("One."), { key: KEY });
    w.offline(false);
    w.ahead(DAY);
    await w.settle(engine);
    expect(await w.rows()).toEqual(["One."]);
    store.close();
  });

  /**
   * THE SEQUENCE THE JUMP USED TO DOUBLE: A's first save lost its answer, A pressed Send offline; B
   * opened the draft, signed it and SENT it; A returns a day ahead of the server. The create goes
   * again under its own key and the server repeats its first answer — the row stands as B left it,
   * the letter went once, with B's words.
   */
  for (const restart of [false, true]) {
    it(`another device's signed and sent letter is not sent again when the clock jumps (restart ${restart})`, async () => {
      const w = await world();
      let { engine, store } = await w.open();
      w.line.push("answer lost");
      expect((await engine.mutate(w.save("One."), { key: KEY })).status).toBe("queued");
      const [{ id }] = await w.db.select().from(drafts);
      // A presses Send on the letter whose first save never answered, and stays offline.
      const { kind: _save, draftId: _none, forwardParts: _parts, ...letter } = w.save("One.");
      const send = { ...letter, kind: "mail_send" as const, inReplyTo: null, draftCreateKey: KEY, draftCreateAt: w.clock.now().getTime() };
      w.offline(true);
      expect((await engine.mutate(send)).status).toBe("queued");
      // B opens the draft, adds a signature and sends it: one submission, B's words on the row.
      await w.straight(`http://localhost/drafts/${id}`, {
        method: "PUT", headers: { "content-type": "application/json" },
        body: JSON.stringify({ subject: "Plans", body: "One. Mia", to: [{ name: null, address: "mia@people.example" }], cc: [], bcc: [] }),
      });
      const sent = await w.straight(`http://localhost/drafts/${id}/send`, {
        method: "POST", headers: { "content-type": "application/json", "idempotency-key": randomUUID() }, body: "{}",
      });
      expect(sent.status, "the precondition: B's send was answered").toBe(200);
      expect(w.delivered, "the precondition: B's send delivered").toHaveLength(1);
      w.offline(false);
      w.ahead(DAY);
      if (restart) {
        store.close();
        ({ engine, store } = await w.open());
      }
      await w.settle(engine);
      expect(await w.rows()).toEqual(["One. Mia"]);
      expect(w.delivered, "the letter went once, with the words B sent").toHaveLength(1);
      expect(engine.pendingMutations()).toHaveLength(0);
      store.close();
    });
  }

  it("another device's edit of the letter stands when the clock jumps and the create goes again", async () => {
    const w = await world();
    const { engine, store } = await w.open();
    w.line.push("answer lost");
    expect((await engine.mutate(w.save("One."), { key: KEY })).status).toBe("queued");
    const [{ id }] = await w.db.select().from(drafts);
    w.offline(true);
    // B opens the draft and signs it; B does not send.
    await w.straight(`http://localhost/drafts/${id}`, {
      method: "PUT", headers: { "content-type": "application/json" },
      body: JSON.stringify({ subject: "Plans", body: "One. Mia", to: [{ name: null, address: "mia@people.example" }], cc: [], bcc: [] }),
    });
    w.offline(false);
    w.ahead(DAY);
    await w.settle(engine);
    expect(await w.rows()).toEqual(["One. Mia"]);
    expect(engine.pendingMutations()).toHaveLength(0);
    store.close();
  });
});

/**
 * ONLY THE SERVER'S RECEIPT MAKES A DRAFT THIS LETTER'S. Words that match may be another device's, and a second
 * draft is a small price beside one that is written over.
 */
describe("a save whose receipt is gone, or that another device followed", () => {
  it.each([
    ["the same words", { body: "One." }, false],
    ["nothing at all", { body: "", subject: "", to: [] }, false],
    ["the same words, and the letter was thrown away here", { body: "One." }, true],
  ])("leaves another device's own draft alone a day later: %s", async (_what, same, thrownAway) => {
    const w = await world();
    const { engine, store } = await w.open();
    const first = { ...w.save("One."), ...same };
    w.offline(true);
    await engine.mutate(first, { key: KEY });
    await engine.mutate(w.save("One. Two."), { key: KEY });
    w.offline(false);
    const phone = await w.open(new IDBFactory());
    const theirs = await phone.engine.mutate(first, { key: randomUUID() });
    expect(theirs.status, "the precondition: the phone made a draft of its own").toBe("confirmed");
    w.clock.advance(DAY);
    if (thrownAway) await engine.withdrawQueued(KEY);
    await w.settle(engine);
    expect(await w.rows()).toEqual(thrownAway ? [first.body] : [first.body, "One. Two."].sort());
    const [kept] = (await w.db.select().from(drafts)).filter((d) => d.id === theirs.entityId);
    expect(kept?.body, "the other device's draft was written over").toBe(first.body);
    store.close();
    phone.store.close();
  });

  it("never sends the older words again when the server forgets the key at that moment", async () => {
    const w = await world();
    const { engine, store } = await w.open();
    w.line.push("answer lost");
    await engine.mutate(w.save("One."), { key: KEY });
    w.offline(true);
    await engine.mutate(w.save("One. Two."), { key: KEY });
    w.offline(false);
    w.clock.advance(24 * 3_600_000 - 1_000);
    w.asked.create = () => w.clock.advance(2_000);
    await engine.flushPending();
    expect(w.wrote).toEqual(["One.", "One. Two."]);
    expect(await w.rows()).toEqual(["One.", "One. Two."]);
    store.close();
  });

  it.each(["one that is written", "one that is already so"])("keeps a phone's save that lands between this device's and its answer: %s", async (how) => {
    const w = await world();
    const { engine, store } = await w.open();
    const made = await engine.mutate(w.save("One."), { key: KEY });
    const edit = (body: string, base = made.revision): Save => ({ ...w.save(body), draftId: made.entityId!, ifContentRevision: base });
    // The phone saves the moment this device's write is done, before the server has answered it.
    const run = w.db.transaction;
    let next = false;
    w.db.transaction = async function (this: unknown, ...a: unknown[]) {
      const done: unknown = await Reflect.apply(run, this, a);
      if (next) {
        next = false;
        await w.db.update(drafts).set({ body: "From the phone." });
      }
      return done;
    } as typeof run;
    if (how === "one that is already so") {
      w.line.push("answer lost");
      await engine.mutate(edit("One. Two."), { key: randomUUID() });
    }
    next = true;
    if (how === "one that is already so") await w.settle(engine);
    else await engine.mutate(edit("One. Two."), { key: randomUUID() });
    expect(next, "the precondition: the phone saved in between").toBe(false);
    // Said to its editor, which keeps these words as a new draft; the phone's are not written over.
    expect((await engine.mutate(edit("One. Two. Three."), { key: randomUUID() })).error?.code).toBe("draft_changed");
    expect(await w.rows()).toEqual(["From the phone."]);
    store.close();
  });

  it("a save that arrived is done, though another device has sent the letter since", async () => {
    const w = await world();
    const { engine, store } = await w.open();
    const made = await engine.mutate(w.save("One."), { key: KEY });
    w.line.push("answer lost");
    const edit = { ...w.save("One. Two."), draftId: made.entityId!, ifContentRevision: made.revision };
    expect((await engine.mutate(edit, { key: randomUUID() })).status).toBe("queued");
    // Sent with a signature, so the sent words are not exactly these.
    await w.db.update(drafts).set({ status: "sent", body: "One. Two. Mia" });
    await w.settle(engine);
    expect(await w.rows()).toEqual(["One. Two. Mia"]);
    expect([engine.pendingMutations(), engine.abandoned(), engine.keptAsNewDrafts()]).toEqual([[], [], []]);
    store.close();
  });

  it("words typed after the lost answer become a new draft when another device has sent the letter", async () => {
    const w = await world();
    const { engine, store } = await w.open();
    const made = await engine.mutate(w.save("One."), { key: KEY });
    w.line.push("answer lost");
    const edit = { ...w.save("One. Two."), draftId: made.entityId!, ifContentRevision: made.revision };
    expect((await engine.mutate(edit, { key: randomUUID() })).status).toBe("queued");
    w.offline(true);
    const newer = { ...w.save("One. Two. Three."), draftId: made.entityId!, ifContentRevision: made.revision };
    expect((await engine.mutate(newer, { key: randomUUID() })).status).toBe("queued");
    // The phone sends what did arrive, with a signature; the newer words never reached the server.
    await w.db.update(drafts).set({ status: "sent", body: "One. Two. Mia" });
    w.offline(false);
    await w.settle(engine);
    expect(await w.rows()).toEqual(["One. Two. Mia", "One. Two. Three."]);
    expect(engine.keptAsNewDrafts().map((k) => k.why)).toEqual(["sent"]);
    expect([engine.pendingMutations(), engine.abandoned()]).toEqual([[], []]);
    store.close();
  });
});

describe("Send Later after a lost answer", () => {
  const hour = 3_600_000;
  const sendAt = new Date(FIXED_NOW.getTime() + 6 * hour).toISOString();
  const later = new Date(FIXED_NOW.getTime() + 12 * hour).toISOString();

  async function saved() {
    const w = await world();
    const first = await w.open();
    const made = await first.engine.mutate(w.save("One."), { key: KEY });
    const { kind: _save, draftId: _none, forwardParts: _parts, ...letter } = w.save("One.");
    const draftId = made.entityId!;
    const send = { ...letter, kind: "mail_send" as const, inReplyTo: null, draftId, sendAt };
    const schedule = (at: string | null, key = randomUUID(), id = draftId) =>
      w.fetchImpl(`http://localhost/drafts/${id}/schedule`, {
        method: at === null ? "DELETE" : "POST",
        headers: { "content-type": "application/json", "idempotency-key": key },
        ...(at === null ? {} : { body: JSON.stringify({ sendAt: at }) }),
      });
    return { w, first, send, schedule };
  }

  for (const restart of [false, true]) {
    it.each(["cancelled", "moved", "sent", "discarded", "unchanged"])(
      `leaves a letter %s elsewhere alone (restart ${restart})`, async (what) => {
        const { w, first, send, schedule } = await saved();
        let { engine, store } = first;
        w.line.push("ok", "answer lost");
        expect((await engine.mutate(send)).status).toBe("queued");
        expect(await w.db.select().from(drafts)).toMatchObject([{ status: "scheduled", sendAt: new Date(sendAt) }]);
        if (what === "moved") expect((await schedule(later)).status).toBe(200);
        if (what === "cancelled" || what === "sent" || what === "discarded") {
          expect((await schedule(null)).ok).toBe(true);
          if (what === "sent") await w.db.update(drafts).set({ status: "sent" });
          if (what === "discarded") await w.db.delete(drafts);
        }
        const before = await w.db.select().from(drafts);
        const writes = w.wrote.length;
        if (restart) {
          store.close();
          ({ engine, store } = await w.open());
        }
        await w.settle(engine);
        expect(await w.db.select().from(drafts)).toEqual(before);
        expect(w.wrote).toHaveLength(writes);
        expect([engine.pendingMutations(), engine.abandoned()]).toEqual([[], []]);
        store.close();
      },
    );
  }

  /**
   * A SERVER THAT CANNOT TELL is never asked to schedule again by itself: once the scheduling
   * request may have left, the row is read once — the appointment stands, is not there, or could not
   * be read — and a cancelled appointment stays cancelled.
   */
  it("asks no server that cannot tell to schedule again: a cancelled appointment stays cancelled", async () => {
    const { w, first, send, schedule } = await saved();
    let { engine, store } = first;
    w.server("older");
    w.line.push("ok", "answer lost");
    expect((await engine.mutate(send)).status).toBe("queued");
    expect(w.schedulePosts, "the precondition: one scheduling request left").toHaveLength(1);
    expect(await w.db.select().from(drafts)).toMatchObject([{ status: "scheduled", sendAt: new Date(sendAt) }]);
    // B takes the appointment back.
    expect((await schedule(null)).ok).toBe(true);
    // A restarts and goes on.
    store.close();
    ({ engine, store } = await w.open());
    await w.settle(engine);
    expect(w.schedulePosts, "the server that cannot tell was not asked to schedule again").toHaveLength(1);
    expect(await w.db.select().from(drafts)).toMatchObject([{ status: "draft", sendAt: null }]);
    w.clock.advance(7 * hour);
    await w.pass();
    expect(w.delivered, "nothing was delivered at the cancelled time").toHaveLength(0);
    const [listed] = engine.abandoned();
    expect(listed?.error.code).toBe("schedule_unconfirmed");
    expect(engine.pendingMutations()).toHaveLength(0);
    store.close();
  });

  it("settles the appointment that stands, and it goes out once", async () => {
    const { w, first, send } = await saved();
    let { engine, store } = first;
    w.server("older");
    w.line.push("ok", "answer lost");
    expect((await engine.mutate(send)).status).toBe("queued");
    expect(w.schedulePosts, "the precondition: one scheduling request left").toHaveLength(1);
    // A restarts and goes on; nobody cancelled.
    store.close();
    ({ engine, store } = await w.open());
    await w.settle(engine);
    expect([engine.pendingMutations(), engine.abandoned()]).toEqual([[], []]);
    expect(await w.db.select().from(drafts)).toMatchObject([{ status: "scheduled", sendAt: new Date(sendAt) }]);
    w.clock.advance(7 * hour);
    await w.pass();
    expect(w.delivered, "the appointment went once").toHaveLength(1);
    expect(await w.db.select().from(drafts)).toMatchObject([{ status: "sent" }]);
    store.close();
  });

  it("schedules at the next connection when the line died at the save", async () => {
    const w = await world();
    const { engine, store } = await w.open();
    w.line.push("answer lost");
    expect((await engine.mutate(w.save("One."), { key: KEY })).status).toBe("queued");
    const { kind: _save, draftId: _none, forwardParts: _parts, ...letter } = w.save("One.");
    const send = { ...letter, kind: "mail_send" as const, inReplyTo: null, draftCreateKey: KEY, draftCreateAt: w.clock.now().getTime(), sendAt };
    w.offline(true);
    expect((await engine.mutate(send)).status).toBe("queued");
    w.offline(false);
    await w.settle(engine);
    expect(w.schedulePosts, "the scheduling request went at the next connection").toHaveLength(1);
    expect(await w.db.select().from(drafts)).toMatchObject([{ status: "scheduled", sendAt: new Date(sendAt) }]);
    expect([engine.pendingMutations(), engine.abandoned()]).toEqual([[], []]);
    store.close();
  });

  it("honours a fresh press at the same time under the same compose key after cancellation", async () => {
    const { w, first: { engine, store }, send, schedule } = await saved();
    const key = randomUUID();
    const a = await engine.mutate(send, { key });
    expect(a.status).toBe("confirmed");
    expect((await schedule(null)).ok).toBe(true);
    const b = await engine.mutate(send, { key });
    expect(b.status).toBe("confirmed");
    expect(b.id).not.toBe(a.id);
    expect(await w.db.select().from(drafts)).toMatchObject([{ status: "scheduled", sendAt: new Date(sendAt) }]);
    const receipts = await w.db.select().from(idempotencyKeys);
    expect(receipts.filter(r => r.key.startsWith("schedule:"))).toHaveLength(2);
    store.close();
  });

  it("keeps separate receipts for two drafts under one old app key until one day after the appointment", async () => {
    const { w, first: { engine, store }, schedule } = await saved();
    const other = await engine.mutate(w.save("Two."), { key: randomUUID() });
    const key = randomUUID();
    const a = await schedule(sendAt, key);
    expect(a.status).toBe(200);
    expect((await schedule(sendAt, key, other.entityId!)).status).toBe(200);
    expect((await schedule(null)).ok).toBe(true);
    const repeat = await schedule(sendAt, key);
    expect(repeat.headers.get("x-sync-seq")).toBe(a.headers.get("x-sync-seq"));
    expect(await repeat.json()).toMatchObject({ status: "draft", sendAt: null });
    const receipts = (await w.db.select().from(idempotencyKeys)).filter(r => r.key.startsWith("schedule:"));
    expect(receipts.map(r => r.expiresAt)).toEqual(Array(2).fill(new Date(Date.parse(sendAt) + 24 * hour)));
    w.clock.advance(30 * hour - 1);
    expect((await schedule(sendAt, key)).status).toBe(200);
    w.clock.advance(1);
    expect((await schedule(sendAt, key)).status).toBe(400);
    store.close();
  });
});
