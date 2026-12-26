/** @vitest-environment jsdom */
import { UNDO_MS } from "@ohmail/app-logic/screener/screener-state";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  ISO, act, answerSyncWith, installShellEnv, liveAccountResponse, mailbox, mountShell, teardownShellEnv, tick,
} from "./fixtures/live-walk-shell.js";
import { barVerb, letterShown, lettersShown, menuItem, reportPress, reportSays } from "./ohbox/_finders.js";

/**
 * A MOVE ON OUR OWN LETTER WRITES NO RULE ABOUT OUR OWN ADDRESS, through the shipped
 * shell. The Move strip's press retargeted the rule standing for our own address (one made before
 * the create door refused them) and said "Future mail goes to News too"; on a conversation
 * whose newest letter was ours it took our Sent copy out of Sent and left the reply where it was.
 * Now a conversation's press moves its received letters under their sender's rule and leaves our
 * Sent copies in Sent; a sent letter moved on its own moves with no rule and the plain sentence.
 * The control checks the friend's rule on the wire and the count and destination on screen.
 */
const ME = "walker@example.invalid";
const FRIEND = "friend@example.invalid";
const OTHER = "other@example.invalid";
let seq = 0;
/** Other's letter in t2 still unread: our reply is newer than a letter we have not read. */
let gbUnread = false;
/** t2 carries our reply from the first sync; off, the reply is the one the case sends. */
let t2Answered = true;

const create = (type: string, id: string, entity: Record<string, unknown>) => ({
  type, op: "create", id, seq: ++seq, updatedAt: ISO, entity,
});
const at = (min: number): string => new Date(Date.parse(ISO) - min * 60_000).toISOString();
const message = (id: string, o: { from: string; to: string; folder: string; threadId?: string; ago: number; subject: string; unread?: boolean }) =>
  create("message", id, {
    id, accountId: "acct_live_1", mailboxId: "mb_1", threadId: o.threadId ?? null, messageIdHeader: null, subject: o.subject,
    from: { name: null, address: o.from }, to: [{ name: null, address: o.to }], cc: [],
    date: at(o.ago), arrivedAt: at(o.ago), sortAt: at(o.ago), folder: o.folder, snippet: o.subject, unread: o.unread ?? false,
    hasAttachments: false, attachmentCount: 0, sensitivity: {}, triage: null, labels: [], remoteContent: "none", updatedAt: ISO,
  });
const rule = (id: string, match: string) => create("rule", id, {
  id, kind: "sender", match, destination: "INBOX", priority: 0, provenance: "manual",
  enabled: true, stats: { hits: 0, lastHitAt: null, demotions: 0 }, createdAt: ISO, updatedAt: ISO,
});

function syncPage(): Response {
  const creates = [
    // The rule about our own address, as one made before the create door refused it stands.
    rule("rule_me", ME),
    rule("rule_friend", FRIEND),
    message("c_mine", { from: ME, to: FRIEND, folder: "Sent", threadId: "t1", ago: 300, subject: "Plans" }),
    message("c_reply", { from: FRIEND, to: ME, folder: "INBOX", threadId: "t1", ago: 200, subject: "Re: Plans" }),
    message("c_fwd", { from: ME, to: FRIEND, folder: "Sent", threadId: "t1", ago: 100, subject: "Fwd: Plans" }),
    message("solo", { from: ME, to: FRIEND, folder: "Sent", ago: 50, subject: "Just me" }),
    message("fr", { from: FRIEND, to: ME, folder: "INBOX", ago: 40, subject: "Lunch" }),
    // A conversation two people answered, our letter newest.
    rule("rule_other", OTHER),
    message("g_a", { from: FRIEND, to: ME, folder: "INBOX", threadId: "t2", ago: 30, subject: "Trip" }),
    message("g_b", { from: OTHER, to: ME, folder: "INBOX", threadId: "t2", ago: 20, subject: "Re: Trip", unread: gbUnread }),
    ...(t2Answered ? [message("g_mine", { from: ME, to: FRIEND, folder: "Sent", threadId: "t2", ago: 10, subject: "Re: Trip" })] : []),
    // A letter from our own address still held at the gate (one that failed its sender check).
    message("held_me", { from: ME, to: ME, folder: "ohmail/Screener", ago: 5, subject: "Held note" }),
  ];
  return new Response(JSON.stringify({
    changes: { creates, updates: [], moves: [], deletes: [] }, cursor: `c${seq}`, hasMore: false, serverTime: ISO,
  }), { status: 200, headers: { "content-type": "application/json" } });
}

const settle = async (): Promise<void> => { for (let i = 0; i < 6; i++) await tick(50); };
const click = async (el: Element): Promise<void> => {
  await act(async () => { el.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true })); });
  await settle();
};
/** The row holding `id`: its own, or the folded conversation it is a member of. */
const row = (host: HTMLElement, id: string): HTMLElement => {
  const r = host.querySelector<HTMLElement>(`:is(.row, .oh-row[data-listing])[data-id="${id}"]`)
    ?? [...host.querySelectorAll<HTMLElement>(":is(.row, .oh-row[data-listing])[data-ids]")].find((x) => (x.dataset.ids ?? "").split(" ").includes(id));
  if (!r) throw new Error(`no row ${id}`);
  return r;
};
/** What the press answered: the frame's report at a seated place (today's shell said it in its toast). */
const toasts = (): string[] => [reportSays()].filter(Boolean);
function expectNewsMove(said: string): void {
  const undo = reportPress();
  expect(undo?.textContent).toContain("Undo");
  expect(said).toBe("1 · News New mail from friend@example.invalid goes there too." + undo!.textContent);
}

/** Every write the shell sent, as `METHOD path body`. */
function writes(): string[] {
  const calls = (globalThis.fetch as unknown as ReturnType<typeof vi.fn>).mock.calls as Array<[unknown, RequestInit | undefined]>;
  return calls.flatMap(([input, init]) => {
    const r = input instanceof Request ? input : null;
    const method = (init?.method ?? r?.method ?? "GET").toUpperCase();
    if (method === "GET") return [];
    const url = new URL(String(r?.url ?? input), "https://h.invalid");
    // The account refresh is separate from the complete set of mutations made by Move.
    if (url.pathname === "/auth/refresh") return [];
    return [`${method} ${url.pathname} ${typeof init?.body === "string" ? init.body : ""}`];
  });
}

/** Press Move on the focused action panel and pick a destination. */
async function pressMove(host: HTMLElement, place: string): Promise<void> {
  let move: HTMLElement | null = barVerb(host, "Move");
  if (!move) {
    await click(barVerb(host, "More")!);
    move = menuItem("Move");
  }
  if (!move) throw new Error("no Move action on the reader bar");
  await click(move);
  const target = menuItem(place);
  if (!target) throw new Error(`no move target ${place}`);
  await click(target);
}
/** Open the row, press Move, press the place; then let the undo window close so held rules go. */
async function moveTo(host: HTMLElement, id: string, place: string): Promise<void> {
  await click(row(host, id));
  await pressMove(host, place);
}
const windowCloses = async (): Promise<void> => { for (let i = 0; i < 30; i++) await tick(1000); };
/**
 * The focused panel: the letter of the open conversation the address names (`#/ohbox/m/<id>`), as
 * `conversation-bar-acts-on-the-opened-panel` reads the ringed panel at the seated Ohbox; a single letter rings none.
 */
const focusedPanel = (host: HTMLElement): string | null => {
  const id = /^#\/ohbox\/m\/([^/?]+)/.exec(window.location.hash)?.[1] ?? null;
  return lettersShown(host).length > 1 && id !== null && letterShown(host, id) !== null ? id : null;
};

beforeEach(() => {
  installShellEnv();
  seq = 0;
  gbUnread = false;
  t2Answered = true;
  answerSyncWith(syncPage);
  window.location.hash = "#/ohbox";
});
afterEach(async () => { await teardownShellEnv(); });

const MOUNT = () => mountShell([mailbox({ id: "mb_1", address: ME, lastSyncAt: ISO } as never)]);
const named = (w: string[], needle: string): string[] => w.filter((x) => x.includes(needle));

/* A Move that writes its sender's rule marks its moves `pressRule` (no override of the route it
   rewrites); a Move that writes no rule sends the plain body. */
describe("Move waits for the filing reply", () => {
  for (const status of [200, 403]) {
    it(`waits for the sender shortcut filing reply of ${status}`, async () => {
      const host = await MOUNT();
      await settle();
      const reply = Promise.withResolvers<Response>();
      const serve = globalThis.fetch;
      globalThis.fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) =>
        String(input).endsWith("/messages/fr/move") ? reply.promise : serve(input, init),
      ) as typeof fetch;
      const route = row(host, "fr").parentElement!.querySelector<HTMLElement>('[aria-label^="Move sender to News"]');
      expect(route).toBeTruthy();
      await click(route!);
      expect(named(writes(), "/messages/fr/move")).toHaveLength(1);
      expect(host.querySelector('.oh-row[data-id="fr"]')).toBeNull();
      expect.soft(reportSays().includes("News")).toBe(false);
      expect.soft(reportSays()).not.toContain("Your mail is being moved");
      await tick(150);
      expect.soft(reportSays().includes("Your mail is being moved")).toBe(true);
      expect(reportPress()?.textContent).toContain("Undo");
      reply.resolve(liveAccountResponse(Response.json(status === 200 ? {} : {
        error: { code: "forbidden", message: "Filing refused" },
      }, { status })));
      await settle();
      if (status === 403) {
        expect.soft(reportSays().includes("The server refused the move")).toBe(true);
        expect.soft(document.body.textContent?.includes("Review changes")).toBe(false);
        expect.soft(host.querySelector('.oh-row[data-id="fr"]') !== null).toBe(true);
      } else {
        expect(reportSays().includes("· News")).toBe(true);
      }
      expect(reportPress()?.textContent).toContain("Undo");
      await click(reportPress()!);
      await windowCloses();
      expect(named(writes(), "/messages/fr/move")).toHaveLength(status === 403 ? 1 : 2);
      expect(named(writes(), "/rules/")).toEqual([]);
    });
  }

  it("does not restart Undo when a move is accepted after the routing window", async () => {
    const host = await MOUNT();
    await settle();
    const reply = Promise.withResolvers<Response>();
    const serve = globalThis.fetch;
    globalThis.fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) =>
      String(input).endsWith("/messages/fr/move") ? reply.promise : serve(input, init),
    ) as typeof fetch;
    await moveTo(host, "fr", "News");
    expect(named(writes(), "/move")).toHaveLength(1);
    expect.soft(reportSays()).not.toContain("Your mail is being moved");
    await tick(150);
    expect.soft(reportSays()).toContain("Your mail is being moved");
    await tick(UNDO_MS + 500);
    expect(reportPress()).toBeNull();
    reply.resolve(liveAccountResponse(Response.json({})));
    await settle();
    expect(named(writes(), "/rules/rule_friend")).toHaveLength(1);
    expect(reportSays()).toContain("1 · News");
    expect(reportPress()).toBeNull();
  });

  for (const status of [200, 403, 503]) {
    it(`reports the result of a held move answered with ${status}`, async () => {
      const { createEngine } = await import("../app/shell/engine-config.js");
      const engine = createEngine(false, { NEXT_PUBLIC_API_BASE: "/api" });
      const host = await mountShell([mailbox({ id: "mb_1", address: ME, lastSyncAt: ISO } as never)], { engine });
      await settle();
      const reply = Promise.withResolvers<Response>();
      const serve = globalThis.fetch;
      let attempts = 0;
      globalThis.fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        if (String(input).endsWith("/messages/fr/move") && ++attempts === 1) return reply.promise;
        return serve(input, init);
      }) as typeof fetch;
      await moveTo(host, "fr", "News");
      expect(attempts).toBe(1);
      expect.soft(reportSays()).not.toContain("is now in News");
      expect.soft(reportSays()).not.toContain("Your mail is being moved");
      await tick(150);
      expect.soft(reportSays()).toContain("Your mail is being moved");
      expect(reportPress()?.textContent).toContain("Undo");
      let repeated = false;
      const observe = new MutationObserver(() => {
        if (document.body.textContent?.includes("Review changes")) repeated = true;
      });
      observe.observe(document.body, { childList: true, subtree: true });
      reply.resolve(liveAccountResponse(Response.json(status === 200 ? {} : {
        error: { code: status === 403 ? "forbidden" : "unavailable", message: "Filing refused" },
      }, { status })));
      await settle();
      observe.disconnect();
      if (status === 200) {
        expectNewsMove(reportSays());
      } else if (status === 403) {
        expect(repeated).toBe(false);
        expect(document.body.textContent?.includes("Review changes")).toBe(false);
        expect(engine.abandoned().some(change => change.mutation.kind === "move")).toBe(true);
        expect(reportSays()).toContain("The server refused the move");
        expect(reportSays()).toContain("Future mail from this sender may still go to News");
        expect(reportPress()?.textContent).toContain("Undo");
        await click(reportPress()!);
        await windowCloses();
        expect(named(writes(), "/move")).toHaveLength(1);
        expect(named(writes(), "/rules/")).toEqual([]);
        // An unrelated refusal without a live press must still reach the recovery list.
        globalThis.fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) =>
          String(input).endsWith("/messages/g_b/move")
            ? liveAccountResponse(Response.json({ error: { code: "forbidden", message: "Filing refused" } }, { status: 403 }))
            : serve(input, init),
        ) as typeof fetch;
        await act(async () => {
          await engine.mutate({ kind: "move", messageId: "g_b", folder: "ohmail/News" });
        });
        await settle();
        expect(document.body.textContent?.includes("Review changes")).toBe(true);
      } else {
        expect(reportSays()).toContain("waiting to be retried");
        expect(reportSays()).not.toContain("is now in News");
        await act(async () => {
          window.dispatchEvent(new Event("online"));
          await engine.flushPending();
        });
        await settle();
        expect(attempts).toBe(2);
        expectNewsMove(reportSays());
      }
    });
  }
});

describe("Move on our own letter", () => {
  it("a conversation whose newest letter is ours moves the reply and leaves our Sent copies in Sent", async () => {
    const host = await MOUNT();
    await settle();
    await moveTo(host, "c_fwd", "News");
    const said = toasts().join(" | ");
    expectNewsMove(said);
    await windowCloses();
    const w = writes();
    expect.soft(named(w, "rule_me"), "a rule about our own address was written").toEqual([]);
    expect.soft(named(w, "/messages/c_fwd/").concat(named(w, "/messages/c_mine/")), "our Sent copy left Sent").toEqual([]);
    expect.soft(named(w, "/messages/c_reply/move"), "the reply did not move").toEqual([`POST /api/messages/c_reply/move {"folder":"ohmail/News","pressRule":true}`]);
    expect.soft(named(w, "rule_friend"), "the correspondent's rule").toEqual([`PATCH /api/rules/rule_friend {"destination":"ohmail/News","applyRetro":false}`]);
    expect.soft(said).not.toContain(ME);
  });

  it("a conversation two people answered moves both replies, each under its sender's rule", async () => {
    const host = await MOUNT();
    await settle();
    await moveTo(host, "g_mine", "News");
    const said = toasts().join(" | ");
    await windowCloses();
    const w = writes();
    expect.soft(named(w, "rule_me"), "a rule about our own address was written").toEqual([]);
    expect.soft(named(w, "/messages/g_mine/"), "our Sent copy left Sent").toEqual([]);
    expect.soft(w.filter((x) => x.includes("/move")).sort()).toEqual([
      `POST /api/messages/g_a/move {"folder":"ohmail/News","pressRule":true}`,
      `POST /api/messages/g_b/move {"folder":"ohmail/News","pressRule":true}`,
    ]);
    expect.soft(w.filter((x) => x.includes("/rules/")).sort()).toEqual([
      `PATCH /api/rules/rule_friend {"destination":"ohmail/News","applyRetro":false}`,
      `PATCH /api/rules/rule_other {"destination":"ohmail/News","applyRetro":false}`,
    ]);
    expect(said).not.toContain(ME);
  });

  for (const opened of [false, true]) {
    it(`Other's letter unread under our newer reply, ${opened ? "opened" : "selected"}: Move takes that letter alone`, async () => {
      gbUnread = true;
      const host = await MOUNT();
      await settle();
      expect(row(host, "g_b").dataset.id, "the row stands for the unread letter").toBe("g_b");
      if (opened) await click(row(host, "g_b"));
      await moveTo(host, "g_b", "News");
      await windowCloses();
      const w = writes();
      expect.soft(w.filter((x) => x.includes("/move"))).toEqual([`POST /api/messages/g_b/move {"folder":"ohmail/News","pressRule":true}`]);
      expect(w.filter((x) => x.includes("/rules/"))).toEqual([`PATCH /api/rules/rule_other {"destination":"ohmail/News","applyRetro":false}`]);
    });
  }

  /* Only a press on the conversation's row reaches every sender's letter: a letter reached any
     other way, or opened unread and then answered, is moved as itself. */
  it("Other's letter of the answered conversation opened by its link: Move takes that letter and its sender's rule alone", async () => {
    window.location.hash = "#/ohbox/m/g_b";
    const host = await MOUNT();
    await settle();
    expect(focusedPanel(host), "the premise: the link opened the letter").toBe("g_b");
    await pressMove(host, "News");
    await windowCloses();
    const w = writes();
    expect.soft(w.filter((x) => x.includes("/move"))).toEqual([`POST /api/messages/g_b/move {"folder":"ohmail/News","pressRule":true}`]);
    expect(w.filter((x) => x.includes("/rules/"))).toEqual([`PATCH /api/rules/rule_other {"destination":"ohmail/News","applyRetro":false}`]);
  });

  it("Other's letter opened unread from its row, then answered: Move takes that letter and its sender's rule alone", async () => {
    gbUnread = true;
    t2Answered = false;
    const inner = globalThis.fetch;
    globalThis.fetch = vi.fn(async (input: unknown, init?: RequestInit) => {
      const method = (init?.method ?? "GET").toUpperCase();
      const path = new URL(String(input), "https://h.invalid").pathname;
      const json = (b: unknown) => new Response(JSON.stringify(b), { status: 200, headers: { "content-type": "application/json" } });
      if (method === "POST" && /\/drafts$/.test(path)) return json({ id: "d1", bcc: [], contentRevision: "r1", status: "draft" });
      if (method === "POST" && /\/drafts\/d1\/send$/.test(path)) return json({ status: "sent", providerMessageId: "<pm1@example.invalid>" });
      return (inner as unknown as (i: unknown, n?: RequestInit) => Promise<Response>)(input, init);
    }) as unknown as typeof globalThis.fetch;
    const { createEngine } = await import("../app/shell/engine-config.js");
    const engine = createEngine(false, { NEXT_PUBLIC_API_BASE: "/api" }, null);
    const host = await mountShell([mailbox({ id: "mb_1", address: ME, lastSyncAt: ISO } as never)], { engine });
    await settle();
    await click(row(host, "g_b"));
    await click(row(host, "g_b"));
    expect(engine.openRowHeld(), "the premise: the open holds the letter").toBe("g_b");
    await act(async () => { await engine.mutate({ kind: "mail_send", inReplyTo: "g_b", body: "Sounds good" } as never); });
    await settle();
    expect(engine.openRowHeld(), "the premise: the answer ended the hold").toBeNull();
    expect(row(host, "g_b").dataset.id, "the premise: the answered row stands for the letter").toBe("g_b");
    expect(window.location.hash).toBe("#/ohbox/t/g_b");
    expect(letterShown(host, "g_b")).not.toBeNull();
    await pressMove(host, "News");
    await windowCloses();
    const w = writes();
    expect.soft(w.filter((x) => x.includes("/move"))).toEqual([`POST /api/messages/g_b/move {"folder":"ohmail/News","pressRule":true}`]);
    expect(w.filter((x) => x.includes("/rules/"))).toEqual([`PATCH /api/rules/rule_other {"destination":"ohmail/News","applyRetro":false}`]);
  });

  it("a picked conversation whose newest letter is ours moves the reply, never our Sent copies", async () => {
    const host = await MOUNT();
    await settle();
    await act(async () => {
      row(host, "c_fwd").dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true, ctrlKey: true }));
    });
    await settle();
    /* The selection's Move, by its name on the bar's foot, and the place by its name in the Move question (studio
       `core.js` `moveMenu` lists the places by name, where the old bar wrote "→ News"). */
    const move = [...host.querySelectorAll<HTMLButtonElement>(".pl-selection-foot button")].find((b) => (b.textContent ?? "").trim().startsWith("Move"));
    await click(move!);
    const target = [...document.querySelectorAll<HTMLElement>(":is([role=menu], [role=dialog]) [role=menuitem]")].find((b) => (b.textContent ?? "").trim() === "News");
    await click(target!);
    await windowCloses();
    const w = writes();
    expect(w).toEqual([
      `POST /api/messages/c_reply/move {"folder":"ohmail/News","pressRule":true}`,
      `PATCH /api/rules/rule_friend {"destination":"ohmail/News","applyRetro":false}`,
    ]);
  });

  it("a sent letter moved on its own moves, with no rule and the plain sentence", async () => {
    const host = await MOUNT();
    await settle();
    await moveTo(host, "solo", "Receipts");
    const said = toasts().join(" | ");
    await windowCloses();
    const w = writes();
    expect.soft(named(w, "/rules"), "a press on our own letter wrote a rule").toEqual([]);
    expect.soft(w).toEqual([`POST /api/messages/solo/move {"folder":"ohmail/Receipts"}`]);
    expect.soft(said).not.toContain("files there too");
    expect(said).toContain("No rule was made");
  });

  it("a letter from our own address held at the gate moves, with no decision and no rule", async () => {
    const host = await MOUNT();
    await settle();
    await moveTo(host, "held_me", "News");
    const said = toasts().join(" | ");
    await windowCloses();
    const w = writes();
    expect.soft(w).toEqual([`POST /api/messages/held_me/move {"folder":"ohmail/News"}`]);
    expect(said).toContain("No rule was made");
  });

  it("a friend's letter still teaches its rule and says so (the positive control)", async () => {
    const host = await MOUNT();
    await settle();
    await moveTo(host, "fr", "News");
    const said = toasts().join(" | ");
    expectNewsMove(said);
    await windowCloses();
    const w = writes();
    expect.soft(w).toEqual([
      `POST /api/messages/fr/move {"folder":"ohmail/News","pressRule":true}`,
      `PATCH /api/rules/rule_friend {"destination":"ohmail/News","applyRetro":false}`,
    ]);
  });
});
