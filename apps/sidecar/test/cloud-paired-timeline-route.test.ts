import type { MessageDTO, SyncChange, SyncResponse, ThreadDTO } from "@ohmail/wire";
import { rmSync } from "node:fs";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createCloudSidecar, type CloudSidecar } from "../src/cloud-engine.js";
import { hostedMailbox, mailboxList } from "./fixtures/hosted-mailbox.js";
import { waitForCopiedLetters } from "./fixtures/wait-for-copied-letters.js";
import { freshDataDir } from "./_datadir.js";

/**
 * HISTORY ON A PAIRED DESKTOP. `GET /messages/timeline` is relayed; the mirror's `/messages/:id`
 * read used to take it with id "timeline", and the uuid column threw a plain error the window
 * logged as a failed request, so History showed nothing. Driven through `createCloudSidecar`
 * over a fake hosted account: the answer the window receives is the claim.
 *
 * AND THE LETTER ROUTE'S ORDER TODAY: `/messages/:id` asks the ACCOUNT first — a letter copied
 * from an older server lacks whom to answer (Reply-To), and the account's own row has it — while
 * the copy answers only when the account cannot be reached (`cloud-account-first.ts`). The cases
 * below pin that order and the relay/local split that remains: the timeline route relays, a read
 * the copy alone answers stays a read of the copy, and a misshapen id gets the account's own 400
 * passed through whole.
 */

const CLOUD_MAILBOX = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
const TIMELINE = { items: [{ id: "hosted-row" }], nextCursor: null };

/* THE LETTER THE COPY HOLDS — seeded on the first `/sync`, as a letter from an older server:
   no Reply-To on it. The account's own row for the same letter carries one; that difference is
   the reason the route asks the account first, and it is what tells the two answers apart. */
const LETTER = "eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee";
const LETTER_THREAD = "ffffffff-ffff-4fff-8fff-ffffffffffff";
const COPY_SUBJECT = "the letter the copy holds";
const ACCOUNT_SUBJECT = "the account's own row";
const REPLY_TO = [{ name: null, address: "reply@sender.test" }];
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const iso = (): string => new Date().toISOString();

function letterDTO(subject: string, over: Partial<MessageDTO> = {}): MessageDTO {
  const at = iso();
  return {
    id: LETTER, accountId: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa", mailboxId: CLOUD_MAILBOX,
    threadId: LETTER_THREAD, messageIdHeader: `<${LETTER}@sender.test>`, subject,
    from: { name: null, address: "stranger@nowhere.test" }, to: [{ name: null, address: "me@ohmail.test" }],
    cc: [], arrivedAt: at, date: at, folder: "INBOX", snippet: "the letter", unread: true,
    lastReadAt: null, hasAttachments: false, attachmentCount: 0,
    sensitivity: { sensitive: false, category: null, no_ai: false, no_forward: false, no_kb: false, priority: false },
    triage: null, labels: [], remoteContent: "none", updatedAt: at, ...over,
  };
}

/** The account's first `/sync` page: the letter, and the thread it hangs from. */
function seededPage(): SyncResponse {
  const at = iso();
  const thread: ThreadDTO = {
    id: LETTER_THREAD, accountId: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa", subject: COPY_SUBJECT,
    messageIds: [LETTER], participants: [], lastMessageAt: at, unreadCount: 1, muted: false,
    folder: "INBOX", updatedAt: at,
  };
  const creates: SyncChange[] = [
    { type: "thread", op: "create", id: LETTER_THREAD, seq: 1, updatedAt: at, entity: thread },
    { type: "message", op: "create", id: LETTER, seq: 2, updatedAt: at, entity: letterDTO(COPY_SUBJECT) },
  ];
  return { changes: { creates, updates: [], moves: [], deletes: [] }, cursor: "end", hasMore: false, serverTime: at };
}

const asked: string[] = [];
/** The account's reach on the letter route: false makes it the account that cannot be reached. */
const reachable = { yes: true };
let seeded = false;
let sidecar: CloudSidecar;
let dataDir: string;
beforeAll(async () => {
  dataDir = await freshDataDir("ohmail-paired-timeline-");
  sidecar = await createCloudSidecar({
    dataDir,
    cloudUrl: "https://cloud.test",
    address: "me@ohmail.test",
    tokens: { accessToken: "a", refreshToken: "r" },
    fetchImpl: hostedFetch(asked),
    pollIntervalMs: 3_600_000,
  });
  await sidecar.start();
  // A door's stand-up reads ~10 s under load, the hook default: red at base as at tip, so the bound is its own.
}, 30_000);
afterAll(async () => {
  await sidecar?.stop().catch(() => undefined);
  if (dataDir) rmSync(dataDir, { recursive: true, force: true });
});

const emptyPage = (): SyncResponse => ({
  changes: { creates: [] as SyncChange[], updates: [], moves: [], deletes: [] },
  cursor: "end", hasMore: false, serverTime: new Date().toISOString(),
});

function hostedFetch(asked: string[]): typeof fetch {
  return (async (input: string | URL | Request): Promise<Response> => {
    const raw = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    const url = new URL(raw);
    asked.push(url.pathname);
    const send = (v: unknown, status = 200): Response =>
      new Response(JSON.stringify(v), { status, headers: { "content-type": "application/json" } });
    if (url.pathname === "/mailboxes") return send(mailboxList([hostedMailbox(CLOUD_MAILBOX, "me@ohmail.test")]));
    if (url.pathname === "/sync") {
      // The bootstrap drains `?types=rule` first; the seed belongs to the mail drain alone.
      if (!seeded && url.searchParams.get("types") !== "rule" && url.searchParams.get("since") === "0") {
        seeded = true;
        return send(seededPage());
      }
      return send(emptyPage());
    }
    if (url.pathname === "/sync/snapshot") return send({ asOfSeq: 0, changes: [], nextCursor: null, window: { days: 90, minRows: 5000 } });
    if (url.pathname === "/messages/bodies") return send({ items: [], nextCursor: null });
    if (url.pathname === "/messages/timeline") return send(TIMELINE);
    /* THE LETTER ROUTE, ANSWERED AS THE ACCOUNT'S SERVER ANSWERS IT: a misshapen id is its own
       400 (the envelope `packages/api` answers, `retryable: false` included), the letter it holds
       is its row — Reply-To and all — and a letter it does not hold is its 404. The door relays
       here and hands the answer on whole, or answers from the copy when this stand-in cannot be
       reached (a 503; a thrown fetch marks the install offline, so the refusal is an answer). */
    const letter = /^\/messages\/([^/]+)$/.exec(url.pathname);
    if (letter) {
      if (!UUID.test(letter[1]!)) return send({ error: { code: "validation_failed", message: "id must be an id", retryable: false } }, 400);
      if (letter[1] === LETTER) {
        if (!reachable.yes) return send({ error: { code: "service_unavailable", message: "the account cannot be reached" } }, 503);
        return send(letterDTO(ACCOUNT_SUBJECT, { replyTo: REPLY_TO }));
      }
      return send({ error: { code: "not_found", message: "message not found" } }, 404);
    }
    return new Response("not found", { status: 404 });
  }) as unknown as typeof fetch;
}

const get = (path: string): Promise<Response> =>
  sidecar.handle(new Request(`http://sidecar${path}`, {
    headers: { authorization: `Bearer ${sidecar.sessionToken}` },
  }));

describe("the paired door routes the timeline to the hosted account", () => {
  it("GET /messages/timeline answers the hosted page", async () => {
    const res = await get("/messages/timeline?limit=50");
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual(TIMELINE);
    expect(asked).toContain("/messages/timeline");
  });

  it("CONTROL: a read the copy alone answers is answered from the copy, not relayed", async () => {
    /* The letter route is no longer this control — `/messages/:id` asks the account first, which
       the case below pins. A thread read is the UUID-addressed read the copy still answers alone:
       the read table and the relay table tie on `/threads/:id`, and the tie keeps the read, so a
       thread the copy does not hold is a local 404 and the account is never asked. */
    const id = "dddddddd-dddd-4ddd-8ddd-dddddddddddd";
    const res = await get(`/threads/${id}`);
    expect(res.status).toBe(404);
    expect(asked).not.toContain(`/threads/${id}`);
  });

  it("a misshapen id is a 400 naming the parameter, not a thrown error", async () => {
    const res = await get("/messages/not-an-id");
    expect(res.status).toBe(400);
    // The account's own refusal, passed through whole — the relay does not rewrite a body, so
    // the envelope is the account's key for key, `retryable: false` included.
    expect(await res.json()).toEqual({ error: { code: "validation_failed", message: "id must be an id", retryable: false } });
  });

  it("the letter route asks the account first, and the copy answers when it cannot be reached", async () => {
    // The copy holds the letter first — asked through the door's own feed, since the letter route
    // no longer says what the copy holds (that is the point of this case, not a premise to assume).
    const copied = await waitForCopiedLetters(sidecar, [LETTER]);
    expect(copied.has(LETTER), "the copy never filled").toBe(true);

    // ACCOUNT FIRST: the account's own row answers — the row with the Reply-To the copy lacks —
    // and its answer carries no stamp of the copy's.
    const first = await get(`/messages/${LETTER}`);
    expect(first.status).toBe(200);
    const accountBody = (await first.json()) as { subject: string; replyTo?: unknown; answeredFrom?: string };
    expect(accountBody.subject).toBe(ACCOUNT_SUBJECT);
    expect(accountBody.replyTo).toEqual(REPLY_TO);
    expect(accountBody.answeredFrom).toBeUndefined();
    expect(asked).toContain(`/messages/${LETTER}`);

    // AND THE COPY WHEN THE ACCOUNT DOES NOT ANSWER: unreachable — and the read comes back out of
    // the copy, stamped as the copy's, with the copy's row (no Reply-To on it).
    reachable.yes = false;
    const second = await get(`/messages/${LETTER}`);
    expect(second.status).toBe(200);
    const mirrorBody = (await second.json()) as { subject: string; answeredFrom?: string };
    expect(mirrorBody.subject).toBe(COPY_SUBJECT);
    expect(mirrorBody.answeredFrom).toBe("mirror");
  });
});