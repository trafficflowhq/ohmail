import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

import { readMailboxFactsVia } from "../src/mailbox-facts-wire.js";

/**
 * ═══ THE SEAM BETWEEN THE LOCAL ENGINE AND THE SHARED SHELL MAY NOT DROP A FIELD ═══════════
 *
 * `readMailboxFactsVia` narrows `GET /mailboxes` into `MailboxFacts` with a HAND-WRITTEN field
 * list, and the wire it narrows keeps growing. That arrangement has now lost a field three
 * times, silently, and each loss disabled a surface rather than breaking a build:
 *
 *  · `smtpMaxSizeBytes` — the compose surface fell back to the hosted constant instead of the
 *    user's own server's announced ceiling. Recorded in the map's own comment.
 *  · `serverMessageCount` — driven against a live local engine, which answers this field on
 *    every mailbox row while the shell received nothing at all. `pullRemaining` therefore had
 *    no denominator, the first-run pull stage rendered no remaining counter, no progress bar
 *    and never an ETA, and NOTHING on the standalone door could tell "the walk reached the
 *    end" from "the walk is still going" — the terminal condition the import sentence needs.
 *  · `displayName`, `organizeConsentedAt`, `pendingMoves` — declared on `MailboxFacts`, served
 *    by the engine, absent from the narrowing, found in the same sweep.
 *
 * A type cannot catch this. Every field on `MailboxFacts` that could be lost is OPTIONAL —
 * necessarily so, because an engine older than a column must reach the ladder as `undefined`
 * rather than as a false `null` — and an object literal that omits an optional property is a
 * valid value of the type. So the compiler is structurally unable to notice, and this file is
 * the thing that does.
 *
 * ── HOW THE REQUIRED SET IS DERIVED, AND WHY NOT FROM A LIST HERE ───────────────────────────
 *
 * The keys are read out of `mail-state.ts`'s own `MailboxFacts` declaration at run time. A
 * second hand-written list in this file would be the very defect under test wearing a test's
 * name: it would drift from the interface exactly as the map did, and go green while doing it.
 * Interfaces are erased before run time, so the source is the only place the truth exists.
 */

/** Top-level property names of `MailboxFacts`, read from the declaration itself. */
function mailboxFactsKeys(): string[] {
  const src = readFileSync(
    new URL("../../../packages/app-logic/src/mail-state/mail-state.ts", import.meta.url), "utf8",
  );
  const start = src.indexOf("export interface MailboxFacts {");
  expect(start, "MailboxFacts must still be declared in mail-state.ts").toBeGreaterThan(-1);
  const body = src.slice(start, src.indexOf("\n}", start));
  // Two-space indent only — top-level members. Nested object members (`organizedBy`'s three)
  // are indented deeper and must not be mistaken for fields of their own.
  return [...body.matchAll(/^ {2}([a-zA-Z][a-zA-Z0-9]*)\??:/gm)].map((m) => m[1]!);
}

/**
 * The one key the seam DERIVES instead of forwarding, with the reason it may.
 *
 * `legacyStandDown` has no wire field of its own: it is the answer to "did the engine omit
 * `organizerRole` altogether", which the map must compute at the last point that distinction
 * still exists (one line later `organizerRole` has been coerced to `organizer`). Asserted as an
 * EXACT set below, so exempting a second key is a visible edit to this file rather than a quiet
 * widening — the mechanism that failed three times was precisely a quiet widening.
 */
const DERIVED_NOT_FORWARDED = ["legacyStandDown"];

describe("the desktop mailbox-facts seam", () => {
  it("forwards every field MailboxFacts declares", async () => {
    const keys = mailboxFactsKeys();
    // The census is worthless if the parse found nothing; pin the shape it must have found.
    expect(keys).toContain("serverMessageCount");
    expect(keys.length).toBeGreaterThan(15);
    expect(keys).not.toContain("kind"); // `organizedBy`'s nested members are not fields

    /* ONE WIRE ROW CARRYING EVERY KEY, each with a value distinguishable from a default. The
       engine really does answer all of these — the SHAPE is the local door's; the figures are
       synthetic, so nothing here has to be read as a measurement. */
    const wire: Record<string, unknown> = {
      id: "mb-1",
      address: "someone@example.invalid",
      displayName: "Someone",
      senderNameOffer: "Someone Else",
      senderNameDecidedAt: new Date(Date.UTC(2026, 8, 2, 10, 44)).toISOString(),
      service: {
        state: "catching_up",
        since: new Date(Date.UTC(2026, 8, 2, 10, 44)).toISOString(),
        until: null,
      },
      status: "connected",
      errorCode: null,
      errorDetail: "MAILBOX_PLAINTEXT_REFUSED",
      /* Beside `auth`/`timeout` the engine says the server is on this computer (a gateway). */
      errorLocalServer: true,
      /* The local door's outage clock, overlaid on the row from the first failed dial: the list's
         status line and a Pull press say "can't reach the mail server" from it. */
      unreachableSince: "2026-09-02T10:45:00.000Z",
      failedAt: new Date(Date.UTC(2026, 8, 2, 10, 44)).toISOString(),
      disabledReason: null,
      syncBlockedReason: null,
      syncBlockedSince: null,
      lastSyncAt: "2026-09-02T10:46:27.719Z",
      initialImportCompletedAt: "2026-09-02T10:40:36.058Z",
      firstImportProgressUntil: "2026-09-03T10:40:36.058Z",
      organizerRole: "reader",
      organizedBy: { kind: "local", name: "a-machine", since: "2026-09-02T10:00:00.000Z" },
      organizerState: "held",
      organizeConsentedAt: "2026-09-02T09:00:00.000Z",
      pendingMoves: 4,
      /* The filing SPLIT (mail 0097) — the engine answers it on every row. `lastCycleAt` is null
         here as it is in production on this door: there is no heartbeat, because the organizer is
         this process. Every member carries a value distinguishable from a default so a `?? {}` or
         a dropped member at the seam is visible. */
      filing: {
        due: 3, deferred: 1, oldestPendingAt: "2026-09-02T10:31:00.000Z",
        nextAttemptAt: "2026-09-02T10:51:00.000Z", attempts: 2, lastRefusalClass: "read_only",
        asOf: "2026-09-02T10:46:27.719Z", lastCycleAt: null,
      },
      serverMessageCount: 4242,
      smtpMaxSizeBytes: 26_214_400,
      /* Whose word on a sender is read: `false` at a provider no authserv-id is known for, so a
         seam that dropped it would keep promising an unsubscribe nothing sends. */
      providerConfirms: false,
      /* The provider's own Junk folder (mail 0065) — the local engine discovers it on every
         attach and answers it here. Nested on purpose: the surfaces that render it show the
         LEAF, so a seam that forwarded a truncated path would still look right in one test and
         wrong on any server that keeps Junk under INBOX. */
      junkFolder: "INBOX/Junk",
      /* The Sent folder the attach recorded (mail 0132), nested and dotted on purpose: the engine
         matches it exactly, so a seam that re-spelled it would lose the account's own letters. */
      sentFolder: "INBOX.Verzonden",
      /* WHERE A BUDGETED FIRST SYNC IS CONTINUING (mail 0115) — the local engine's own column,
         nested for `junkFolder`'s reason: the strip renders the path the server states, and a
         seam that truncated it would look right here and wrong on any server with a tree. */
      firstSyncStopFolder: "cust/001",
      /* Why sending is not set up — the local door records it when only the SUBMISSION dial is
         refused, so a mailbox can be receiving perfectly with no way to send. A member of the
         probe taxonomy, so the value here is one a real engine answers with. */
      sendingUnsettledReason: "auth",
      hostedMessageCount: 4200,
      /* The ACCOUNT's first-import stamp, on the Cloud door beside the mirror's own above: the
         Screener dates a Cloud claim by it, so it arrives untouched and apart. */
      hostedImportCompletedAt: "2026-08-30T08:00:00.000Z",
      /* Cloud's own scan of the mailbox, on the Cloud door only: the Ohbox's "Checked" line reads
         it there, because the row's `lastSyncAt` is the mirror's pull. */
      hostedLastSyncAt: "2026-09-02T10:45:00.000Z",
      inboxCheckedAt: new Date(Date.UTC(2026, 8, 2, 10, 47)).toISOString(),
      /* The Cloud mirror's refused-row count beside `errorCode: "storage"` — the whole shape,
         which the seam forwards only whole. */
      storeRefusals: { count: 612, retrying: 500, exact: true },
      /* The import's numerator — `?counts=1` only. Distinct from the two above and from the
         renderer's own row count, which on a windowed mirror is the policy floor, not the
         mailbox. */
      messageCount: 4210,
      inboundQuietSince: "2026-08-20T00:00:00.000Z",
      inboundQuietDismissedAt: null,
      /* The organizer notice's pair, the release stamp and the holder's answer. The pair is a
         COMPARISON, so both halves have to arrive or the line is derived from half a fact; the
         other two decide a sentence and a set of controls. All four are the local engine's own
         columns, and this row is the shape it answers with. */
      organizerEventAt: "2026-09-02T11:00:00.000Z",
      organizerEventSeenAt: null,
      organizerReleasedAt: null,
      organizerParkedAt: null,
      /* The two pending asks (0.14.1): the standing "stop organizing here" request the engine's
         pass has not yet confirmed, and the standing "organize here" press the gate has not yet
         spent. Both are the engine's own columns, projected raw. */
      releaseRequestedAt: null,
      /* WHY a standing stop has not finished (mail 0121) — `sibling_lapse` on the clone
         refusal, `null` everywhere else. `null` here because the request above is `null` too:
         the projection never answers a refusal without the request it explains. */
      releaseRefusal: null,
      takeoverAuthorizedAt: null,
      /* The gap offer's count (mail 0151): the engine answers it while the offer waits. Unforwarded,
         no desktop door drew the offer. */
      gapLetters: 2,
      /* Its stranger count (mail 0158), beside it. */
      gapStrangers: 3,
      /* Whether new mail is being fetched: a Cloud account's rows carry the server's answer. Unforwarded,
         no desktop door could say that the server had stopped fetching. */
      fetching: { behind: true, since: "2026-11-12T18:42:34.000Z" },
      organizerChecked: false,
      addressIsOwn: false,
      organizerAcceptsRequests: false,
      /* HOW the mailbox is signed in. On this door it is always a password — the local engine
         has no OAuth ceremony — but the field is on the wire and the shell reads it, so the
         seam has to forward it rather than drop it silently. */
      authKind: "password",
      plaintextServers: ["imap"],
      createdAt: "2026-09-02T10:39:31.446Z",
    };
    // Every declared key must be answerable by the engine, or the census is testing a fiction.
    const undeclared = keys.filter((k) => !(k in wire) && !DERIVED_NOT_FORWARDED.includes(k));
    expect(undeclared, "extend this row when MailboxFacts grows a field").toEqual([]);

    const { service, ...mailbox } = wire;
    const [got] = await readMailboxFactsVia(async () =>
      new Response(JSON.stringify({ items: [mailbox], service }), {
        status: 200, headers: { "content-type": "application/json" },
      }) as never);

    const dropped = keys.filter((k) =>
      !DERIVED_NOT_FORWARDED.includes(k) && !(k in (got as object)));
    expect(dropped, "readMailboxFactsVia dropped a field MailboxFacts declares").toEqual([]);
    // Forwarded UNTOUCHED, not merely present: a `?? 0` on the two counts would assert an empty
    // account, which is the failure `hostedMessageCount`'s comment names.
    expect(got!.serverMessageCount).toBe(4242);
    expect(got!.hostedMessageCount).toBe(4200);
    expect(got!.hostedImportCompletedAt).toBe("2026-08-30T08:00:00.000Z");
    expect(got!.hostedLastSyncAt).toBe("2026-09-02T10:45:00.000Z");
    expect(got!.inboxCheckedAt).toBe(wire.inboxCheckedAt);
    expect(got!.messageCount).toBe(4210);
    expect(got!.pendingMoves).toBe(4);
    expect(got!.errorLocalServer).toBe(true);
    /* Untouched, path and all: the rail and search derive the leaf themselves, and a seam that
       normalised it here would put two spellings of one folder into the product. */
    expect(got!.junkFolder).toBe("INBOX/Junk");
    expect(got!.sentFolder).toBe("INBOX.Verzonden");
    expect(got!.displayName).toBe("Someone");
    expect(got!.service).toEqual(service);
    expect(got!.organizeConsentedAt).toBe("2026-09-02T09:00:00.000Z");
    expect(got!.gapLetters).toBe(2);
    expect(got!.gapStrangers).toBe(3);
    /* THE NOTICE IS A COMPARISON OF TWO INSTANTS, so a seam that forwarded one and defaulted the
       other would derive a line from half a fact — and the half it would default is the one that
       silences it. `null` must arrive as `null` and not become a stamp. */
    expect(got!.organizerEventAt).toBe("2026-09-02T11:00:00.000Z");
    expect(got!.organizerEventSeenAt).toBeNull();
    /* And `false` must arrive as `false` rather than as absent, because the two mean the same
       thing here only by accident: absent is "this engine cannot say" and false is "the holder
       said no". Both withhold the controls; only one of them would survive a later change of
       mind about the default. */
    expect(got!.organizerAcceptsRequests).toBe(false);
  });

  it("exempts exactly one derived key, and it is the one with a reason", () => {
    expect(DERIVED_NOT_FORWARDED).toEqual(["legacyStandDown"]);
  });

  /**
   * ── AN ABSENT FIELD MUST ARRIVE ABSENT, NEVER AS A VALUE ────────────────────────────────
   *
   * The distinction the whole map is built on: `undefined` is "this engine predates the column"
   * and `null` is "the column is empty". Collapsing the first into the second is how the import
   * floor was once broken, and collapsing it into `0` would assert an empty account.
   */
  it("does not invent values for fields the engine did not send", async () => {
    const [got] = await readMailboxFactsVia(async () =>
      new Response(JSON.stringify({
        items: [{ id: "mb-2", address: "x@example.invalid", status: "connected", lastSyncAt: null }],
      }), { status: 200, headers: { "content-type": "application/json" } }) as never);

    expect("serverMessageCount" in (got as object)).toBe(false);
    expect("hostedMessageCount" in (got as object)).toBe(false);
    expect("messageCount" in (got as object)).toBe(false);
    expect("initialImportCompletedAt" in (got as object)).toBe(false);
    expect("firstImportProgressUntil" in (got as object)).toBe(false);
    expect("pendingMoves" in (got as object)).toBe(false);
    expect("displayName" in (got as object)).toBe(false);
    expect("service" in (got as object)).toBe(false);
  });

  /**
   * ── `createdAt` MUST NOT BE DEFAULTED TO NOW ─────────────────────────────────────────────
   *
   * `importFloorSpeaks` obeys the import floor ABSOLUTELY for `IMPORT_FLOOR_MAX_MS` (24 h)
   * measured from `createdAt`, and only past that window does it require the client to
   * corroborate before repeating a claim the server never made. A `?? new Date()` re-based that
   * window on every poll — `now - connectedAt` was always ~0 — so the bound could never elapse
   * and the strip announced "Syncing your mail" for ever over a finished mirror.
   *
   * The replacement must be a stamp that reads as UNKNOWN, which every consumer already handles
   * via a NaN guard. Asserted as "not a parseable time", not as a literal, so the empty string
   * is an implementation choice rather than a second contract.
   */
  it("never substitutes the current time for a createdAt the engine did not send", async () => {
    const before = Date.now();
    const [got] = await readMailboxFactsVia(async () =>
      new Response(JSON.stringify({
        items: [{ id: "mb-3", address: "y@example.invalid", status: "connected", lastSyncAt: null }],
      }), { status: 200, headers: { "content-type": "application/json" } }) as never);

    const t = new Date(got!.createdAt).getTime();
    expect(Number.isFinite(t)).toBe(false);
    // The defect stated as the thing it must not be: a stamp inside the run's own instant.
    expect(t >= before && t <= Date.now()).toBe(false);
  });

  it("forwards a createdAt the engine did send, untouched", async () => {
    const [got] = await readMailboxFactsVia(async () =>
      new Response(JSON.stringify({
        items: [{
          id: "mb-4", address: "z@example.invalid", status: "connected", lastSyncAt: null,
          createdAt: "2026-09-02T10:39:31.446Z",
        }],
      }), { status: 200, headers: { "content-type": "application/json" } }) as never);
    expect(got!.createdAt).toBe("2026-09-02T10:39:31.446Z");
  });
});

/**
 * ═══ ABSENT AND `null` ARE DIFFERENT ANSWERS ABOUT WHO ORGANIZES A MAILBOX ═══════════════════
 *
 * This mapper read `m.organizedBy ? {…} : null`, so a wire row that did not CARRY the field
 * arrived downstream as the wire saying "nobody organizes this mailbox". The DTO declares the
 * field non-optional and the service projects it unconditionally, so absent can only mean an
 * engine older than the field — a read that did not ANSWER.
 *
 * It matters because the first-run claim question routes on exactly that distinction, and with it
 * collapsed here the arm written for "no answer" could never be entered: a lagging read took the
 * claim screen away, and the screen after it is where a takeover is authorized.
 *
 * WATCH IT FAIL: put the ternary back — the first case reds with the key present and `null`.
 */
describe("the mapper keeps 'the engine did not say' apart from 'nobody organizes it'", () => {
  const wire = (row: Record<string, unknown>): Promise<Response> =>
    Promise.resolve(new Response(JSON.stringify({
      items: [{
        id: "mb-h", address: "h@example.invalid", status: "connected", lastSyncAt: null, ...row,
      }],
    }), { status: 200, headers: { "content-type": "application/json" } }));

  it("an OMITTED organizedBy stays omitted", async () => {
    const [got] = await readMailboxFactsVia(async () => (await wire({})) as never);
    expect("organizedBy" in got!, "a field the engine never sent was invented as 'nobody'")
      .toBe(false);
  });

  it("CONTROL — an explicit null is carried as null, and an object is normalized", async () => {
    const [free] = await readMailboxFactsVia(async () =>
      (await wire({ organizedBy: null })) as never);
    expect("organizedBy" in free!, "the answer 'nobody organizes this' was dropped").toBe(true);
    expect(free!.organizedBy).toBeNull();

    const [held] = await readMailboxFactsVia(async () =>
      (await wire({ organizedBy: { kind: "cloud" } })) as never);
    expect(held!.organizedBy, "a present holder lost the members this narrowing owns")
      .toEqual({ kind: "cloud", name: null, since: null });
  });
});

it("needs an explicit empty mailbox list before reporting an empty account", async () => {
  await expect(readMailboxFactsVia(async () => Response.json({}))).rejects.toThrow(/mailbox list/);
  await expect(readMailboxFactsVia(async () => Response.json({ items: [] }))).resolves.toEqual([]);
});
