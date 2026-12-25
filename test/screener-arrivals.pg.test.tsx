/*
 * SCREENING A DOMAIN WHILE MORE MAIL ARRIVES, over the real engine and the real routes.
 *
 * THE MAIL IS IN POSTGRES AND THE WINDOW IS A jsdom DOCUMENT, AND THE TWO DO NOT SHARE ONE vitest environment
 * here: with that environment every pooled statement of this world dies, because the handle it dials through
 * closes a socket the driver has not written to within three loop turns. So the window is put up by hand, in the
 * node environment, and the place is rendered into it. A comment in this file must not spell out that
 * environment's pragma either: vitest reads the pragma out of the source text, and the file would then run in
 * the wrong world and hang on its first statement.
 */
import { randomUUID } from "node:crypto";
import { IDBFactory } from "fake-indexeddb";
import { JSDOM } from "jsdom";
import { useEffect, useMemo, useState } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { rules, users } from "@trafficflow/db";
import { apiRoutes, createApp, type ApiDeps } from "@trafficflow/api";
import { HttpAdapter, IndexedDbMirrorStore, OhmailEngine, type FetchLike } from "@ohmail/client-engine";
import { createUndoDoor } from "@ohmail/app-logic/press/undo-door";
import { useScreenerModel, type ScreenerState, type ScreenerText } from "@ohmail/app-logic/screener";
import type { Translator } from "@ohmail/app-logic/text/translator";
import { Frame } from "@ohmail/app/frame";
import { NONE } from "@ohmail/app/host";
import { ScreenerAbove, screenerPlace, type ScreenerBeside } from "@ohmail/app/screener";
import { useTextLookup } from "@ohmail/app/text";
import { KeymapProvider } from "./support/keymap-provider.tsx";
import { TestConsent, inWords } from "../packages/app/test/screener/screener-world.js";
import { fakeHost } from "../packages/app/test/support/fake-host.js";
import { fakeAddress, fakeWindow } from "../packages/app/test/support/fake-window.js";
import { makeDeps, seedMessage, seedSessionFor } from "../packages/api/test/helpers.js";
import { ruleRetroPass } from "@ohmail/organizer/rule-retro";
import { PG_UP, releaseWorlds } from "../packages/api/test/_screener-release-world.js";

/* The window, up before anything asks the document for something. */
const room = new JSDOM("<!doctype html><html><body></body></html>", {
  url: "http://localhost/", pretendToBeVisual: true,
}).window;
for (const key of [
  "window", "document", "navigator", "HTMLElement", "Element", "Node", "Event", "MouseEvent", "KeyboardEvent",
  "getComputedStyle", "DOMParser", "requestAnimationFrame", "cancelAnimationFrame", "Text", "CustomEvent",
  "HTMLInputElement", "SVGElement", "DocumentFragment", "NodeFilter", "MutationObserver", "DOMTokenList", "CSS",
  "XPathResult", "Range", "Selection", "DOMException", "AbortController", "EventTarget", "location", "history",
  "localStorage", "sessionStorage", "matchMedia", "getSelection", "innerWidth", "innerHeight", "devicePixelRatio",
  "scrollTo", "scroll", "Image", "Blob", "File", "FormData",
] as const) {
  const value = (room as unknown as Record<string, unknown>)[key];
  if (value !== undefined) Object.defineProperty(globalThis, key, { value, configurable: true, writable: true });
}
/* The window's own listeners, called with the window as their receiver: node's global is no event target. */
for (const key of ["addEventListener", "removeEventListener", "dispatchEvent"] as const) {
  Object.defineProperty(globalThis, key, {
    value: (...args: unknown[]) => (room[key] as (...a: unknown[]) => void).apply(room, args),
    configurable: true, writable: true,
  });
}
Object.defineProperty(globalThis, "IS_REACT_ACT_ENVIRONMENT", { value: true, configurable: true, writable: true });
Element.prototype.animate ??= (() => ({ cancel() {}, finished: Promise.resolve() })) as never;
Element.prototype.scrollIntoView ??= function scrollIntoView() {};

/* The one library that insists on a document of its own, and so comes after the window. */
const { act, cleanup, fireEvent, render, within } = await import("@testing-library/react");

const app = createApp(apiRoutes);
/* The world's own clock start, so the door's requests and the letters share one now. */
const DAY = new Date("2026-10-22T10:00:00.000Z");

const ADA = "ada@cedar.example";
const BO = "bo@cedar.example";
const STRANGER = "cleo@cedar-other.example";
const CEDAR = "cedar.example";
const GATE = "ohmail/Screener";
const SCREENED = "ohmail/Screened";
const NEWS = "ohmail/News";
const RECEIPTS = "ohmail/Receipts";

/** Which sender leads and which box each arrival lands in: the seed's own choice, written down. */
const SEEDS: Record<number, { lead: string; other: string; during: string; after: string }> = {
  5: { lead: ADA, other: BO, during: BO, after: ADA },
  17: { lead: BO, other: ADA, during: ADA, after: BO },
};

type World = Awaited<ReturnType<ReturnType<typeof releaseWorlds>>>;
type Clock = { now(): Date; advance(ms: number): void };

/** The seat the web gives the Screener: one model over the engine, the frame's undo door beside it. */
function Seated({
  engine,
  accountId,
  kept,
  said,
}: {
  engine: OhmailEngine;
  accountId: string;
  kept: { current: ScreenerState | null };
  said: string[];
}) {
  const lookup = useTextLookup();
  const [version, setVersion] = useState(0);
  useEffect(() => engine.subscribe(() => setVersion((v) => v + 1)), [engine]);
  const door = useMemo(() => createUndoDoor((line) => void said.push(line)), [said]);
  const text = useMemo((): ScreenerText => ({
    screener: lookup("screener") as unknown as Translator,
    screening: lookup("screening") as unknown as Translator,
    ohbox: lookup("ohbox") as unknown as Translator,
    session: lookup("session") as unknown as Translator,
    piles: { ohbox: "Ohbox", reads: "News", receipts: "Receipts", screened: "Screened out", spam: "Spam" },
    places: {},
    locale: "en",
    zone: () => "UTC",
  }), [lookup]);
  const model = useScreenerModel({
    engine,
    scope: accountId,
    version,
    toast: door.toast,
    text,
    suggestions: null,
    presented: null,
    autoUnsubscribe: false,
    role: { mode: "organizer", name: null, reason: null, oauthOnly: false, pressRefusal: null },
    outstanding: [],
    ownAddresses: [],
    shownAt: () => [],
    decisionVerdict: null,
    releaseWindow: null,
  });
  kept.current = model;
  const { host } = useMemo(
    () => fakeHost({
      engine, service: "self", scope: accountId, places: { screener: screenerPlace },
      address: fakeAddress("#/screener"), window: fakeWindow("desktop"),
    }),
    [engine, accountId],
  );
  const beside = useMemo((): ScreenerBeside => ({
    letters: NONE, junk: NONE, unsubscribe: NONE, mailboxWord: () => null, suggest: NONE, invitation: NONE,
    facts: { settled: true, owed: false, storeImportOpen: false, notOrganizingYet: null },
    undo: door.press,
  }), [door]);
  return (
    <ScreenerAbove model={model} beside={beside}>
      <Frame host={host} />
    </ScreenerAbove>
  );
}

/** The engine over the real routes, on this world's own database, with a session of its own. */
async function seatOf(world: World): Promise<{ engine: OhmailEngine; clock: Clock }> {
  const made = await makeDeps(DAY, {}, { db: world.owned });
  const [user] = await world.owned.insert(users).values({
    accountId: world.accountId, email: `reader+${world.accountId}@cedar.example`, displayName: "Reader",
    emailVerifiedAt: DAY,
  }).returning({ id: users.id });
  const session = await seedSessionFor(world.owned, { accountId: world.accountId, userId: user!.id, now: DAY });
  const ask: FetchLike = async (url, init) => {
    const headers = new Headers(init?.headers as HeadersInit | undefined);
    headers.set("authorization", `Bearer ${session.token}`);
    return app.handle(new Request(url, { ...init, headers }), {
      ...(made.deps as ApiDeps), session: null, idempotency: null,
    });
  };
  const store = new IndexedDbMirrorStore({ owner: `acct-${world.accountId}`, factory: new IDBFactory() });
  const engine = new OhmailEngine({
    adapter: new HttpAdapter({ baseUrl: "http://localhost", fetch: ask }),
    store, now: () => made.clock.now(), outboxAutoReplay: false,
  });
  await engine.start();
  await engine.syncOnce();
  /* The queue is the store's word, and the store only speaks when it is asked. */
  await engine.refreshScreenerWaiting();
  await engine.syncOnce();
  return { engine, clock: made.clock as Clock };
}

/** Long enough for the mirror's own writes to land: each turn yields to the loop, not only to microtasks. */
const settle = async (turns = 20) => {
  for (let i = 0; i < turns; i++)
    await act(async () => {
      await new Promise((done) => setTimeout(done, 0));
    });
};

describe.skipIf(!PG_UP)("screening a domain while more mail arrives", () => {
  const worlds = releaseWorlds();
  afterEach(cleanup);

  it.each([[5, "arrivals"], [17, "arrivals"], [5, "both stand"]] as const)("a domain decision covers the right arrivals in both mailboxes, seed %i, %s", async (seed, story) => {
    const plan = SEEDS[seed]!;
    const w = await worlds({ secondMailbox: true });
    const A = w.mailboxId;
    const B = w.mailboxTwo!;

    /* One letter filed by hand before this walk, and one waiting letter in each mailbox. */
    const older = await seedMessage(w.owned, {
      accountId: w.accountId, mailboxId: A, fromAddress: plan.lead, subject: "Earlier", folder: RECEIPTS,
      date: DAY, arrivedAt: DAY, nativeLocator: { folder: RECEIPTS, ref: "1:900" },
    });
    const leadGate = await w.ingest(plan.lead, A);
    const otherGate = await w.ingest(plan.other, B);
    expect(leadGate.folder).toBe(GATE);
    expect(otherGate.folder).toBe(GATE);

    const { engine, clock } = await seatOf(w);
    const said: string[] = [];
    const kept: { current: ScreenerState | null } = { current: null };
    let seated!: Awaited<ReturnType<typeof render>>;
    await act(async () => {
      seated = render(inWords(
        <KeymapProvider>
          <TestConsent scope={w.accountId} transport="none">
            <Seated engine={engine} accountId={w.accountId} kept={kept} said={said} />
          </TestConsent>
        </KeymapProvider>,
      ));
    });
    await settle();

    const click = async (button: HTMLElement) => {
      await act(async () => {
        fireEvent.click(button);
      });
      await settle();
    };
    const press = async (key: string) => {
      await act(async () => {
        fireEvent.keyDown(document.body, { key });
      });
      await settle();
    };
    /** The row of one sender: the two boxes are one queue here, and a sender stands once. */
    const rowOf = (address: string) => {
      const row = seated.getAllByRole("listitem").find((item) => (item.textContent ?? "").includes(address));
      if (row === undefined) throw new Error(`no waiting row for ${address}`);
      return within(row);
    };
    /** The scope menu lands in the document, not in the place's own corner of it. */
    const menu = () => within(document.body);
    const waiting = () => (kept.current?.waiting ?? []).map((row) => row.from.address);
    /* The account's own enabled rules, and no other account's: this world owns its database. */
    const rulesOn = async () => (await w.db.select({
      accountId: rules.accountId, kind: rules.kind, match: rules.match,
      destination: rules.destination, enabled: rules.enabled,
    }).from(rules))
      .filter((row) => row.accountId === w.accountId && row.enabled)
      .map(({ kind, match, destination }) => ({ kind, match, destination }));

    /** Out with the store's word and the mirror's, so the next look is at the world as it stands. */
    const reopen = async () => {
      await act(async () => {
        for (let i = 0; i < 10 && engine.pendingMutations().length > 0; i++) {
          clock.advance(20_000);
          await engine.flushPending();
        }
        await engine.syncOnce();
        await engine.refreshScreenerWaiting();
      });
      await settle();
    };

    /** The sender's sheet, widened to the whole domain, and the domain screened out of it. */
    const screenOutDomain = async (address: string) => {
      await click(rowOf(address).getByRole("button", { name: "Choose a place" }));
      await click(seated.getByRole("button", { name: /Decision scope/ }));
      await click(menu().getByRole("menuitemradio", { name: /Whole domain/ }));
      await click(seated.getByRole("button", { name: "Screen out" }));
    };

    /* The queue holds both senders, each once, though the two boxes are separate. */
    expect(waiting().sort()).toEqual([plan.lead, plan.other].sort());
    expect(new Set(waiting()).size).toBe(2);
    expect(await w.placed(older.id)).toBe(RECEIPTS);

    if (story === "both stand") {
      /* One sender to News, then the whole domain out through the other sender: neither decision takes the other's. */
      await click(rowOf(plan.lead).getByRole("button", { name: /Move sender to News/ }));
      await screenOutDomain(plan.other);
      await click(seated.getByRole("button", { name: /^Screened out/ }));
      await vi.waitFor(async () => expect(await rulesOn()).toHaveLength(2), { timeout: 5_000 });
      await reopen();
      expect(await rulesOn()).toEqual(expect.arrayContaining([
        { kind: "sender", match: plan.lead, destination: NEWS }, { kind: "domain", match: CEDAR, destination: SCREENED },
      ]));
      expect([await w.placed(leadGate.id), await w.placed(otherGate.id)]).toEqual([NEWS, SCREENED]);
      return;
    }

    /* ONE. The whole domain is screened out, and the leading sender is accepted to News. */
    await screenOutDomain(plan.other);
    await click(rowOf(plan.lead).getByRole("button", { name: /Move sender to News/ }));

    /* TWO. The newer of the two is taken back inside its window: nothing of it stands. */
    await press("z");
    expect(await rulesOn()).toEqual([]);
    expect(waiting()).toContain(plan.lead);

    /* THREE. The list is left with the window open, and what was open is what stands. */
    await click(seated.getByRole("button", { name: /^Screened out/ }));
    await reopen();

    /* The decision's own request may still be on its way when the list is left. */
    await vi.waitFor(async () => {
      expect(await rulesOn()).toEqual([{ kind: "domain", match: CEDAR, destination: SCREENED }]);
    }, { timeout: 5_000 });
    await reopen();
    /* The domain reaches every letter of its senders, in the box each one arrived in. */
    expect(await w.placed(leadGate.id)).toBe(SCREENED);
    expect(await w.placed(otherGate.id)).toBe(SCREENED);
    /* The letter filed by hand never asked for retroactive filing, and it does not move. */
    expect(await w.placed(older.id)).toBe(RECEIPTS);

    /* FOUR. One sender of the screened domain is let through, by the release that names its letters. */
    const through = await w.press("/rules", "POST", "", {
      kind: "sender", match: plan.other, destination: NEWS,
      release: { messageIds: [otherGate.id], from: SCREENED, to: NEWS },
    });
    expect(through.status).toBe(201);
    const { id: exception } = await through.json();
    /* A release moves only the letters it names: the other sender's letter stays where the domain put it. */
    expect(await w.placed(otherGate.id)).toBe(NEWS);
    expect(await w.placed(leadGate.id)).toBe(SCREENED);
    /* The sender's rule stands over the domain's, and the sender's next letter follows the sender. */
    const nextOne = await w.ingest(plan.other, A);
    expect(nextOne.folder).toBe(NEWS);

    /* FIVE. The release is taken back the way it was made, and the domain rule stands under it. */
    const back = await w.press("/rules/:id", "DELETE", exception, {
      release: { messageIds: [otherGate.id], from: NEWS, to: SCREENED },
    });
    expect(back.status).toBe(204);
    expect(await w.placed(otherGate.id)).toBe(SCREENED);
    expect(await w.placed(nextOne.id)).toBe(NEWS);
    expect(await rulesOn()).toEqual([{ kind: "domain", match: CEDAR, destination: SCREENED }]);

    /* SIX. Mail arrives while the decision stands: into the other box, and from a domain nothing touched. */
    const mid = await w.ingest(plan.during, B);
    const far = await w.ingest(STRANGER, A);
    expect(mid.folder).toBe(SCREENED);
    expect(far.folder).toBe(GATE);

    /* SEVEN. The retroactive work that waits is carried out, and only for the senders it was asked for. */
    await ruleRetroPass(w.db, { accountId: w.accountId, trustedAuthservIdsFor: async () => new Set<string>() });
    expect(await w.placed(older.id)).toBe(RECEIPTS);
    expect(await w.placed(mid.id)).toBe(SCREENED);

    /* EIGHT. The device is brought up to date, and the place opened again on the world as it is. */
    await reopen();

    /* The last arrival, after the last Undo, checked on its own. */
    const last = await w.ingest(plan.after, A);
    expect(await w.placed(last.id)).toBe(SCREENED);

    /* What the place shows and what the world holds are one answer, sender by sender. */
    const planted: [string, string][] = [
      [plan.lead, leadGate.id], [plan.other, otherGate.id], [plan.during, mid.id], [STRANGER, far.id],
      [plan.after, last.id],
    ];
    const held: string[] = [];
    for (const [from, id] of planted) {
      if ((await w.placed(id)) === GATE) held.push(from);
    }
    expect(waiting().sort()).toEqual(held.sort());
    expect(new Set(waiting()).size).toBe(waiting().length);
    expect(await rulesOn()).toEqual([{ kind: "domain", match: CEDAR, destination: SCREENED }]);
  }, 60_000);
});