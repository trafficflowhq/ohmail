import type { EngineMessage, EngineMutation, RuleEntity as RuleDTO } from "@ohmail/wire";
import { contactQuestion, contactScreening, screenContact } from "@ohmail/app-logic/press";
import {
  consentIndex,
  consentPartition,
  createRoutingWindow,
  decidedDestination,
  HttpAdapter,
  OhmailEngine,
  planScreenCommit,
  presentationReader,
  rulesList,
  screenerSegments,
  undoInOrder,
  type JarIntent,
  type MutationResult,
  type ScreenIntent,
} from "@ohmail/client-engine";
import { describe, expect, it } from "vitest";
import { verbWorld, type VerbWorld } from "./verb-parity/world.js";

/**
 * "EVERYONE AT A DOMAIN" WITH "MOVE MAIL ALREADY HERE", from the sender's card to the worker's own pass. The sender
 * already had a decision, and an address outranks its domain, so the new rule filed nothing: the card counted seven
 * letters, moved none, and promised the next one a place it did not go to.
 */
const HOST = "mail.bigexchange.example";
const ADDRESS = `do-not-reply@${HOST}`;

async function letters(w: VerbWorld, from: string, count: number, folder: string): Promise<string[]> {
  const ids: string[] = [];
  for (let i = 0; i < count; i++)
    ids.push(await w.seedMail({ fromAddress: from, folder, subject: `Notice ${i}` }));
  return ids;
}

const WINDOW_MS = 8000;

/** The card as a shell opens it on a letter, its press, and the pass that files the mail already here. */
function cardOn(w: VerbWorld, seedId: string, address = ADDRESS) {
  const said: Array<[string, unknown]> = [];
  const waiting: Array<() => void> = [];
  const shown: string[] = [];
  const dispatched: EngineMutation[] = [];
  const jar = new Map<string, string>();
  let pressed: { after?(outcome: unknown): void } | null = null;
  let sent: Promise<void> = Promise.resolve();
  /** The reversals the shell's Undo button would fire, offered through `toastWithUndo`. */
  let offered: (() => EngineMutation[]) | null = null;
  /** The Undo window as a shell holds it: the press in a journal, its rules planned again when the window closes. */
  const windowOver = (engine: OhmailEngine) =>
    createRoutingWindow<JarIntent>({
      door: {
        get: (key) => jar.get(key) ?? null,
        set: (key, value) => (jar.set(key, value), "stored") as never,
        remove: (key) => (jar.delete(key), "stored") as never,
      },
      key: "presses",
      windowMs: WINDOW_MS,
      setTimer: (() => 0) as never,
      clearTimer: () => {},
      plan: (intent) => planScreenCommit(engine.verbRead(), intent as ScreenIntent).writes,
      dispatch: (mutations) => {
        dispatched.push(...mutations);
        sent = (async () => {
          const results: MutationResult[] = [];
          for (const write of mutations) results.push(await engine.mutate(write));
          pressed?.after?.({ worst: "confirmed", results, mutations, changed: [], moved: 1 });
        })();
        return sent;
      },
    });
  let held = windowOver(w.engine);
  const input = {
    engine: w.engine,
    press: {
      fileAndRefresh: <T>(sent: Promise<T>) => sent,
      routing: {
        planOver: { current: null },
        subjectOf: (address: string, scope: string) => `${scope} ${address}`,
        holdScreen: ({
          after,
          moves: _moves,
          note: _note,
          ...press
        }: ScreenIntent & { after(outcome: unknown): void; moves: unknown; note: unknown }) => {
          shown.push(...press.messageIds);
          pressed = { after };
          return held.open({ ...press, v: 2, verb: "screen", at: Date.now() });
        },
        undo: () => true,
      },
      reserveUndo: () => null,
      toastWithUndo: (_sentence: string, reverse: () => EngineMutation[]) => {
        offered = reverse;
      },
      pressWatch: { watch: (watch: { done(state: "done"): void }) => waiting.push(() => watch.done("done")) },
    } as never,
    consent: {
      known: true,
      standalone: false,
      dormancyDays: 90,
      screeningBaselineAt: null,
      screeningScope: "all_time" as const,
      foldersEnabled: false,
    },
    demo: false,
    ownAddresses: [w.ownAddress],
    seedId,
    address,
  };
  return {
    said,
    counts: () => contactScreening(input)!.sender.scopes.domain.places,
    asks: () =>
      contactQuestion({ ...input, dest: "screened", scope: "domain", makeRule: true, applyRetro: true }),
    /** What the card's note would say before a press: how many letters move, and whether that is exact. */
    moving: (scope: "sender" | "domain", makeRule: boolean, applyRetro: boolean) =>
      contactScreening(input)!.movingFor(scope, makeRule, applyRetro),
    /** The Undo as the shell's button fires it: the accepted reversals, in order, through the engine. */
    undo: async () => {
      return Promise.all(undoInOrder(offered ? offered() : []).map((mutation) => w.engine.mutate(mutation)));
    },
    lines: () => {
      const { lines, inside } = contactScreening(input)!.rulesFor("domain");
      return [
        ...lines.map((line) => [line.rules[0]!.destination, line.count]),
        ...(inside?.places ?? []).map((p) => [p.place, p.count]),
      ];
    },
    /** The letters the lists show at the place while the press can be taken back, beside the one it was made on. */
    shown,
    /** Every write the window dispatched at its close, in order. */
    dispatched,
    async press(answer?: "keep" | "remove", stop?: "stop before the window closes") {
      const before = said.length;
      screenContact({
        ...input,
        dest: "screened",
        scope: "domain",
        makeRule: true,
        applyRetro: true,
        answer,
        name: "Bigexchange",
        place: "Screened out",
        t: ((key: string, values?: { count?: number }) => {
          said.push([key, values?.count]);
          return key;
        }) as never,
        toast: (() => {}) as never,
      });
      await expect.poll(() => said.length, { timeout: 10_000 }).toBeGreaterThan(before);
      await expect.poll(() => said.at(-1)![0], { timeout: 10_000 }).not.toBe("screening.toastMovePending");
      if (stop) return;
      held.flush();
      await sent;
      await w.pass.ruleRetro();
      await w.engine.syncOnce();
      for (const done of waiting.splice(0)) done();
    },
    /** The app is gone with everything it held in memory; a new one reads the same mirror and the same journal. */
    async startAgain() {
      pressed = null;
      const adapter = new HttpAdapter({ baseUrl: "http://localhost", fetch: w.fetchImpl });
      const engine = new OhmailEngine({ adapter, store: w.store, now: () => w.clock.now() });
      await engine.hydrate();
      held = windowOver(engine);
      await held.replay(Date.now() + WINDOW_MS);
      await sent;
    },
  };
}

const ruleOf = (w: VerbWorld, match: string) =>
  w.store.list<RuleDTO>("rule").find((rule) => rule.match === match)?.destination;

/** Who the Screener asks about, by the server's list and by the app's. */
async function waiting(w: VerbWorld) {
  const page = (await (await w.fetchImpl("http://localhost/screener")).json()) as {
    items: Array<{ sender: { address: string } }>;
  };
  await w.engine.refreshScreenerWaiting();
  await w.engine.syncOnce();
  const now = w.clock.now();
  const read = w.engine.verbRead();
  const shown = consentPartition(read, { now, ownAddresses: [w.ownAddress], screeningScope: "all_time" });
  return {
    server: page.items.map((item) => item.sender.address).sort(),
    app: screenerSegments(presentationReader(read, shown), now)
      .waiting.map((row) => row.from.address)
      .sort(),
  };
}

const places = (w: VerbWorld, ids: readonly string[]) =>
  ids.map((id) => w.store.get<EngineMessage>("message", id)!.folder);

describe("everyone at a domain, with the mail already here", () => {
  it.each(["a rule for the address", "a decision in the Screener"])(
    "moves every letter the card counted over %s",
    async (prior) => {
      const w = await verbWorld();
      let ids: string[];
      if (prior === "a rule for the address") {
        await w.engine.mutate({
          kind: "rule_create",
          ruleKind: "sender",
          match: ADDRESS,
          destination: "ohmail/News",
        });
        ids = await letters(w, ADDRESS, 7, "ohmail/News");
      } else {
        ids = [];
        for (let i = 0; i < 7; i++)
          ids.push(await w.seedHeld({ fromAddress: ADDRESS, subject: `Notice ${i}` }));
        const decided = await w.engine.mutate({
          kind: "screener_decide",
          senderId: ids[0]!,
          decision: "yes",
          scope: "sender",
          dest: "reads",
          applyRetro: true,
        });
        expect(decided.status).toBe("confirmed");
        await w.engine.syncOnce();
      }
      const card = cardOn(w, ids[0]!);
      expect(card.counts()).toEqual([{ place: "reads", count: 7 }]);

      await card.press();

      expect(places(w, ids)).toEqual(ids.map(() => "ohmail/Screened"));
      expect(card.shown, "the other six stand there at once").toHaveLength(6);
      expect(card.said.at(-1), "the number the press told").toEqual(["screening.toastPressRuled", 7]);
      expect(card.lines(), "never 0 messages beside letters that lie there").toEqual([
        ["ohmail/Screened", 7],
      ]);
      const rules = consentIndex(rulesList(w.store as never));
      expect(decidedDestination(rules, ADDRESS), "the next letter").toBe("ohmail/Screened");
      expect(decidedDestination(rules, `somebody-new@${HOST}`)).toBe("ohmail/Screened");
    },
  );

  it("leaves another sender's own rule alone, and tells only the letters that come", async () => {
    const w = await verbWorld();
    const other = `billing@${HOST}`;
    await w.engine.mutate({
      kind: "rule_create",
      ruleKind: "sender",
      match: ADDRESS,
      destination: "ohmail/News",
    });
    await w.engine.mutate({
      kind: "rule_create",
      ruleKind: "sender",
      match: other,
      destination: "ohmail/Receipts",
    });
    const mine = await letters(w, ADDRESS, 3, "ohmail/News");
    const theirs = await letters(w, other, 2, "ohmail/Receipts");
    const card = cardOn(w, mine[0]!);

    await card.press();

    expect(places(w, [...mine, ...theirs])).toEqual([
      ...mine.map(() => "ohmail/Screened"),
      ...theirs.map(() => "ohmail/Receipts"),
    ]);
    expect(card.said.at(-1)).toEqual(["screening.verdictKeptMany", 3]);
    expect(card.lines()).toEqual([
      ["ohmail/Screened", 3],
      ["ohmail/Receipts", 2],
    ]);
    expect(w.store.list<RuleDTO>("rule").find((rule) => rule.match === other)?.destination).toBe(
      "ohmail/Receipts",
    );
  });

  it("never takes another sender's rule for the one pressed when their letter is the one that waits", async () => {
    const w = await verbWorld();
    const other = `billing@${HOST}`;
    await w.engine.mutate({
      kind: "rule_create",
      ruleKind: "sender",
      match: ADDRESS,
      destination: "ohmail/News",
    });
    const mine = await letters(w, ADDRESS, 2, "ohmail/News");
    const theirs = await letters(w, other, 1, "ohmail/Receipts");
    const stranger = await w.seedHeld({ fromAddress: `hello@${HOST}`, date: new Date(0) });
    const waits = await w.seedHeld({ fromAddress: other });
    await w.engine.mutate({
      kind: "rule_create",
      ruleKind: "sender",
      match: other,
      destination: "ohmail/Receipts",
      applyRetro: false,
    });
    const card = cardOn(w, mine[0]!);
    expect(card.asks()?.senders, "the card asks about their rule first").toBe(1);

    await card.press();

    expect(places(w, [...mine, stranger])).toEqual([...mine, stranger].map(() => "ohmail/Screened"));
    expect(places(w, [...theirs, waits]), "their letters stay with their rule, the waiting one too").toEqual([
      "ohmail/Receipts",
      "ohmail/Screener",
    ]);
    expect(ruleOf(w, other)).toBe("ohmail/Receipts");
  });

  it('asks about a sender on "ask me again" too, who goes on waiting unless the person says otherwise', async () => {
    const w = await verbWorld();
    const again = `sales@${HOST}`;
    await w.engine.mutate({
      kind: "rule_create",
      ruleKind: "sender",
      match: ADDRESS,
      destination: "ohmail/News",
    });
    await w.engine.mutate({
      kind: "rule_create",
      ruleKind: "sender",
      match: again,
      destination: "ohmail/Screener",
    });
    const mine = await letters(w, ADDRESS, 1, "ohmail/News");
    const waits = await w.seedHeld({ fromAddress: again });
    const card = cardOn(w, mine[0]!);
    expect(card.asks()).toMatchObject({ senders: 1, moves: { keep: 1, remove: 2 } });

    await card.press();

    expect(places(w, [...mine, waits])).toEqual(["ohmail/Screened", "ohmail/Screener"]);
    expect(ruleOf(w, again)).toBe("ohmail/Screener");
    expect(await waiting(w), "and the Screener goes on asking").toEqual({ server: [again], app: [again] });

    await card.press("remove");

    expect(places(w, [waits])).toEqual(["ohmail/Screened"]);
    expect(ruleOf(w, again)).toBe("ohmail/Screened");
  });

  it("goes on asking about such a sender after a decision for their domain from another row", async () => {
    const w = await verbWorld();
    const again = `sales@${HOST}`;
    const row = await w.seedHeld({ fromAddress: ADDRESS });
    const waits = await w.seedHeld({ fromAddress: again });
    await w.engine.mutate({
      kind: "rule_create",
      ruleKind: "sender",
      match: again,
      destination: "ohmail/Screener",
    });

    await w.engine.mutate({
      kind: "screener_decide",
      senderId: row,
      decision: "yes",
      scope: "domain",
      dest: "ohbox",
      applyRetro: true,
    });
    await w.pass.ruleRetro();

    expect(await waiting(w)).toEqual({ server: [again], app: [again] });
    expect(places(w, [row, waits])).toEqual(["INBOX", "ohmail/Screener"]);
  });

  it("makes the domain's rule where another device decided the waiting letter a moment before", async () => {
    const w = await verbWorld();
    await w.engine.mutate({
      kind: "rule_create",
      ruleKind: "sender",
      match: ADDRESS,
      destination: "ohmail/News",
    });
    const mine = await letters(w, ADDRESS, 2, "ohmail/News");
    const stranger = `hello@${HOST}`;
    const waits = await w.seedHeld({ fromAddress: stranger });
    const card = cardOn(w, mine[0]!);
    const elsewhere = await w.fetchImpl(`http://localhost/screener/${waits}`, {
      method: "POST",
      headers: { "content-type": "application/json", "idempotency-key": "another-device" },
      body: JSON.stringify({ decision: "yes", scope: "sender", dest: "ohmail/Receipts" }),
    });
    expect(elsewhere.status).toBe(200);

    await card.press();

    expect(ruleOf(w, HOST)).toBe("ohmail/Screened");
    expect(places(w, [...mine, waits]), "the other device's answer stays").toEqual([
      "ohmail/Screened",
      "ohmail/Screened",
      "ohmail/Receipts",
    ]);
    expect(card.said.map(([key]) => key)).not.toContain("screening.toastDecideRefused");
    expect(card.said.at(-1)![1], "what moved is said").toBe(2);
  });

  it("never takes the person's own mail for somebody at the domain", async () => {
    const w = await verbWorld();
    const host = w.ownAddress.split("@")[1]!;
    const colleague = `news@${host}`;
    const [theirs] = await letters(w, colleague, 1, "INBOX");
    const [own] = await letters(w, w.ownAddress, 1, "INBOX");
    const card = cardOn(w, theirs!, colleague);
    expect(card.counts().map((place) => place.count)).toEqual([1]);

    await card.press();

    expect(places(w, [theirs!, own!])).toEqual(["ohmail/Screened", "INBOX"]);
  });

  it("goes on after a stop in the Undo window and one half way through the mail", async () => {
    const w = await verbWorld();
    await w.engine.mutate({
      kind: "rule_create",
      ruleKind: "sender",
      match: ADDRESS,
      destination: "ohmail/News",
    });
    const ids = await w.seedMany(130, { fromAddress: ADDRESS, folder: "ohmail/News" });
    const card = cardOn(w, ids[0]!);
    await card.press("keep", "stop before the window closes");
    expect(card.shown, "a screenful stands there at once").toHaveLength(50);
    expect(card.said.at(-1), "only what is there now").toEqual(["screening.toastCheckingOlder", 51]);
    expect(ruleOf(w, ADDRESS), "nothing of the rule is sent yet").toBe("ohmail/News");

    // The app starts again: the journal still holds the press, and finishes it.
    await card.startAgain();
    expect(ruleOf(w, ADDRESS)).toBe("ohmail/Screened");
    await w.pass.ruleRetro();
    await w.engine.syncOnce();
    const half = places(w, ids).filter((folder) => folder === "ohmail/Screened").length;
    expect(half, "the pass stops half way").toBe(101);
    expect(card.lines(), "and the card says what is true").toEqual([["ohmail/Screened", half]]);

    await w.pass.ruleRetro();
    const server = await w.freshStore();
    expect(
      ids.filter((id) => server.get<EngineMessage>("message", id)!.folder !== "ohmail/Screened"),
    ).toEqual([]);
  });

  it("does not drag a letter back that another device filed elsewhere", async () => {
    const w = await verbWorld();
    await w.engine.mutate({
      kind: "rule_create",
      ruleKind: "sender",
      match: ADDRESS,
      destination: "ohmail/News",
    });
    const [seed] = await letters(w, ADDRESS, 1, "ohmail/News");
    const card = cardOn(w, seed!);
    await card.press(undefined, "stop before the window closes");

    // Another device files the letter to Receipts after the press moved it.
    const elsewhere = await w.fetchImpl(`http://localhost/messages/${seed}/move`, {
      method: "POST",
      headers: { "content-type": "application/json", "idempotency-key": "another-device" },
      body: JSON.stringify({ folder: "ohmail/Receipts" }),
    });
    expect(elsewhere.status).toBe(200);

    const results = await card.undo();
    expect(
      results.map((r) => r.status),
      "the drag back was refused, not applied",
    ).toEqual(["superseded"]);
    const server = await w.freshStore();
    expect(server.get<EngineMessage>("message", seed!).folder, "the other device's filing stands").toBe(
      "ohmail/Receipts",
    );
  });

  it("brings the letter back when nothing else touched it", async () => {
    const w = await verbWorld();
    await w.engine.mutate({
      kind: "rule_create",
      ruleKind: "sender",
      match: ADDRESS,
      destination: "ohmail/News",
    });
    const [seed] = await letters(w, ADDRESS, 1, "ohmail/News");
    const card = cardOn(w, seed!);
    await card.press(undefined, "stop before the window closes");

    const results = await card.undo();
    expect(results.map((r) => r.status)).toEqual(["confirmed"]);
    const server = await w.freshStore();
    expect(server.get<EngineMessage>("message", seed!).folder).toBe("ohmail/News");
  });

  it.each([
    [
      "stays away where another device filed the letter on",
      true,
      ["superseded", "superseded"],
      "ohmail/Receipts",
      "none",
    ],
    ["comes back with the letter", false, ["confirmed", "confirmed"], "INBOX", "resurfaced"],
  ] as const)("a letter's place in Resurfaced %s", async (_, filedOn, statuses, folder, state) => {
    const w = await verbWorld();
    await w.engine.mutate({ kind: "rule_create", ruleKind: "sender", match: ADDRESS, destination: "INBOX" });
    const [seed] = await letters(w, ADDRESS, 1, "INBOX");
    await w.engine.mutate({ kind: "triage_set", messageId: seed!, state: "resurfaced" });
    const card = cardOn(w, seed!);
    await card.press(undefined, "stop before the window closes");
    if (filedOn)
      await w.fetchImpl(`http://localhost/messages/${seed}/move`, {
        method: "POST",
        headers: { "content-type": "application/json", "idempotency-key": "another-device" },
        body: JSON.stringify({ folder: "ohmail/Receipts" }),
      });

    expect((await card.undo()).map((r) => r.status)).toEqual(statuses);

    const letter = (await w.freshStore()).get<EngineMessage>("message", seed!)!;
    expect([letter.folder, letter.triage?.state ?? "none"]).toEqual([folder, state]);
  });

  it("an Undo pressed offline waits whole: a letter filed on meanwhile is neither moved nor pinned", async () => {
    const w = await verbWorld();
    let online = true;
    const adapter = new HttpAdapter({
      baseUrl: "http://localhost",
      fetch: (async (...ask: Parameters<typeof fetch>) => {
        if (!online) throw new TypeError("Failed to fetch");
        return w.fetchImpl(...ask);
      }) as typeof fetch,
    });
    const engine = new OhmailEngine({ adapter, store: w.store, now: () => w.clock.now() });
    await engine.hydrate();
    await engine.mutate({ kind: "rule_create", ruleKind: "sender", match: ADDRESS, destination: "INBOX" });
    const [seed] = await letters(w, ADDRESS, 1, "INBOX");
    await engine.syncOnce();
    await engine.mutate({ kind: "triage_set", messageId: seed!, state: "resurfaced" });
    const card = cardOn({ ...w, engine }, seed!);
    await card.press(undefined, "stop before the window closes");

    online = false;
    expect((await card.undo()).map((r) => r.status)).toEqual(["queued", "queued"]);
    await w.fetchImpl(`http://localhost/messages/${seed}/move`, {
      method: "POST",
      headers: { "content-type": "application/json", "idempotency-key": "another-device" },
      body: JSON.stringify({ folder: "ohmail/Receipts" }),
    });
    online = true;
    await engine.flushPending();

    const letter = (await w.freshStore()).get<EngineMessage>("message", seed!)!;
    expect([letter.folder, letter.triage?.state ?? "none"]).toEqual(["ohmail/Receipts", "none"]);
  });

  it("never offers an answer the journal cannot hold whole", async () => {
    const withBodyRules = async (count: number) => {
      const w = await verbWorld();
      await w.engine.mutate({
        kind: "rule_create",
        ruleKind: "sender",
        match: ADDRESS,
        destination: "ohmail/News",
      });
      for (let i = 0; i < count; i++) {
        const made = await w.engine.mutate({
          kind: "rule_create",
          ruleKind: "sender",
          match: `term${i}@${HOST}`,
          destination: "ohmail/Receipts",
          bodyContains: `zzterm${i}`,
        });
        expect(made.status).toBe("confirmed");
      }
      const [seed] = await letters(w, ADDRESS, 1, "ohmail/News");
      return { w, card: cardOn(w, seed!) };
    };

    const many = await withBodyRules(201);
    expect(
      many.card.asks(),
      "past what the journal holds, an answer would be cut — no question is asked",
    ).toBeNull();

    const whole = await withBodyRules(200);
    expect(whole.card.asks()?.rules).toHaveLength(200);
    expect(whole.card.asks()?.senders).toBe(200);

    await whole.card.press("remove");

    const deleted = whole.card.dispatched.filter((mutation) => mutation.kind === "rule_delete");
    expect(deleted, "the whole list is written, none cut").toHaveLength(200);
  }, 60_000);

  it("says up to when another sender's own rule can keep a letter at the place", async () => {
    const w = await verbWorld();
    const other = `billing@${HOST}`;
    await w.engine.mutate({
      kind: "rule_create",
      ruleKind: "sender",
      match: ADDRESS,
      destination: "ohmail/News",
    });
    await w.engine.mutate({
      kind: "rule_create",
      ruleKind: "sender",
      match: other,
      destination: "ohmail/Receipts",
    });
    const mine = await letters(w, ADDRESS, 29, "ohmail/News");
    await letters(w, other, 1, "ohmail/News");
    const card = cardOn(w, mine[0]!);
    expect(card.moving("domain", true, true)).toEqual({ moves: 30, stays: 0, exact: false });
  });

  it("counts what the pass moves: the answered and the hand-placed stay out of the number", async () => {
    const w = await verbWorld();
    await w.engine.mutate({
      kind: "rule_create",
      ruleKind: "sender",
      match: ADDRESS,
      destination: "ohmail/News",
    });
    const first = await letters(w, ADDRESS, 2, "ohmail/News");
    const rest = await letters(w, ADDRESS, 2, "ohmail/News");
    // The answered letter: our own reply to this sender sits in its conversation.
    const answered = await w.seedAnswered({
      fromAddress: ADDRESS,
      folder: "ohmail/News",
      subject: "Notice 2",
    });
    // The hand-placed letter: the person filed it, its place is decided.
    const placed = await w.engine.mutate({ kind: "move", messageId: rest[0]!, folder: "ohmail/Receipts" });
    expect(placed.status).toBe("confirmed");
    await w.engine.syncOnce();
    const ids = [first[0]!, first[1]!, answered, rest[0]!, rest[1]!];
    const card = cardOn(w, ids[0]!);

    await card.press();

    const server = await w.freshStore();
    expect(
      ids.map((id) => server.get<EngineMessage>("message", id)!.folder),
      "what the server moved: the press's own, and the two the pass files",
    ).toEqual(["ohmail/Screened", "ohmail/Screened", "ohmail/News", "ohmail/Receipts", "ohmail/Screened"]);
    expect(
      card.said.filter(([key]) => key === "screening.toastPressRuled"),
      "the report counts three, not four",
    ).toEqual([["screening.toastPressRuled", 3]]);
    expect(card.said.at(-1), "and the last word says that some of the sender's mail stayed").toEqual([
      "screening.verdictStillSpread",
      3,
    ]);
    expect(card.shown, "the letters drawn at the place are the ones that come").toEqual(
      expect.arrayContaining([first[1]!, rest[1]!]),
    );
    expect(card.shown, "the answered letter is not drawn at the place").not.toContain(answered);
    expect(card.shown, "the hand-placed letter is not drawn at the place").not.toContain(rest[0]!);
  });
});
