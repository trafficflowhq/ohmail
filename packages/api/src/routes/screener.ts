import {
  ServiceError, dismissHeldRelease, heldReleaseSummary, releaseHeld, HELD_RELEASE_GROUPS_MAX,
  screenUnscreened, unscreenedSummary, organizeDecisionCount, OHBOX_UNSCREENED_GROUPS_MAX, isUnscreenedPile,
  UNSCREENED_CURSOR_MAX_CHARS,
  autoFiledSummary, undoAutoFiled, AUTO_FILED_PAGE_MAX, whyStayed, WHY_STAYED_IDS_MAX,
} from "@trafficflow/services/mail";
import { ReadDeadlineError } from "@trafficflow/db";
import { serviceContext } from "../context.js";
import { answer, jsonResponse } from "../responses.js";
import {
  listJunk, junkBody, rescueJunk, dismissJunkRescue, searchJunk, junkSweepPreview, requestJunkSweep,
} from "../junk-window.js";
import type { Route } from "../router.js";
import { screener, readBody, refundObligationsOf } from "./shared.js";
import { pagingNumber } from "../query-bounds.js";
import type { RequestOf, ScreenBody, UntrustedBody } from "@ohmail/wire";

/**
 * The flagship Screener. `GET /screener` is the derived first-contact queue (one entry per held
 * sender). `POST /screener/:id` decides yes/no: promotes a rule, re-routes the held mail by
 * writing desired `folder_state` + changes, feeds the learning loop; idempotent — the service
 * writes the row in its decide tx, so a replay never re-creates the rule. No IMAP: the service is
 * built without an adapter, so the physical move defers to the worker. The GET spends nothing,
 * and that is load-bearing: it used to call the model once per held sender — up to 200 calls on
 * one `read` request, re-fetched per poll and scroll. Generation lives at `POST
 * /screener/suggest`; the read returns what is stored.
 */
/**
 * The wire shape of `POST /screener/suggest`, declared HERE rather than imported.
 *
 * The service package's public barrel does not re-export `ScreenerSuggestBody` — that one line
 * is still owed — and this is the shape the route accepts either way: every field is `unknown`
 * because the service validates them, and a route that pre-narrowed them would be a second,
 * weaker copy of the rule that refuses an absent sender set. `automatic` marks the opt-in's
 * unpressed batch, which the service holds to the automatic rule.
 */
interface SuggestBody { senders?: unknown; dryRun?: unknown; automatic?: unknown }

function junkPageHandler(search: boolean): Route["handler"] {
  return async (req, deps) => {
    const ctx = serviceContext(deps, req);
    const url = new URL(req.url);
    const cursor = url.searchParams.get("cursor") ?? undefined;
    if (search) return jsonResponse(await searchJunk(deps, ctx.accountId, url.searchParams.get("q") ?? "", { cursor }));
    return jsonResponse(await listJunk(deps, ctx.accountId, { cursor }));
  };
}

export const screenerRoutes: Route[] = [
  {
    /**
     * WHY THESE STAYED — the sender sheet asks it about the rows a finished rule pass left where
     * they were, so the split names a reason rather than a bare count. A read over the caller's own
     * messages: `ids` comma-separated, at most `WHY_STAYED_IDS_MAX`, only classified rows answered.
     */
    method: "GET",
    pattern: "/screener/stayed",
    wire: true,
    relay: true,
    cost: "read",
    handler: async (req, deps) => {
      const ctx = serviceContext(deps, req);
      const raw = new URL(req.url).searchParams.get("ids") ?? "";
      // Bounded before it is split: an id is 36 characters and a comma.
      if (raw.length > WHY_STAYED_IDS_MAX * 37) throw new ServiceError("validation_failed", 400, "too many ids");
      const ids = raw === "" ? [] : raw.split(",");
      return answer<"GET /screener/stayed">()({ stayed: await whyStayed(ctx.db, ctx.accountId, ids), max: WHY_STAYED_IDS_MAX });
    },
  },
  {
    /**
     * MAIL HELD AT THE GATE BEHIND A RULE ITS OWNER ALREADY WROTE — the groups, and the count
     * beside each one. A read: it spends nothing, opens no mailbox and changes no row.
     *
     * NO STEP-UP, on either door. Nothing here names a credential or a destination the caller
     * did not already choose — the answer is a summary of their own rules over their own held
     * mail — and the local twin comes for free, because `localRoutes` spreads this table whole.
     */
    method: "GET",
    pattern: "/screener/held-releases",
    wire: true,
    relay: true,
    cost: "read",
    handler: async (req, deps) => {
      const ctx = serviceContext(deps, req);
      const { groups, senders, total, fingerprint, dismissed } = await heldReleaseSummary(ctx.db, ctx.accountId);
      // `total` is DISTINCT messages and never the sum of the group counts — a domain rule and a
      // sender rule inside it both claim the same mail, honestly, and adding them up would tell a
      // person they hold more than they do. `max` travels so the client learns the ceiling by
      // READING it rather than carrying a constant of its own that drifts — `GET /screener`'s
      // `maxPerRequest` argument. `fingerprint` is this set's identity (what a dismissal names)
      // and `dismissed` whether the account already said "not now" to exactly this set.
      // `senders` are contacts nobody wrote a rule for; their mail is outside `total`, because an
      // older client reads `total` as the rule groups' figure.
      return answer<"GET /screener/held-releases">()({ groups, senders, total, max: HELD_RELEASE_GROUPS_MAX, fingerprint, dismissed });
    },
  },
  {
    /**
     * "NOT NOW" — the offer's dismissal, persisted per account so it holds on every device and
     * every session until the SET changes (new held mail from a decided sender is a new offer).
     * The body's `fingerprint` is the one the read above answered, so a set that moved between
     * the read and the press stays offered. Same door rule as the read: nothing here names a
     * credential or moves mail.
     */
    method: "POST",
    pattern: "/screener/held-releases/dismiss",
    wire: true,
    relay: true,
    cost: "work",
    replay: "state",
    handler: async (req, deps) => {
      const ctx = serviceContext(deps, req);
      const body = await readBody<UntrustedBody<RequestOf<"POST /screener/held-releases/dismiss">>>(req);
      return answer<"POST /screener/held-releases/dismiss">()(await dismissHeldRelease(ctx, { fingerprint: body.fingerprint }));
    },
  },
  {
    /**
     * THE PRESS. Releases the named groups — or every group when `ruleIds` is absent — by
     * recording your consent on each rule and re-opening its backlog, and decides each named
     * contact-only sender (`senders`) into the Ohbox through the Screener's own door. It files
     * nothing itself: the rule engine decides and the reconciler moves the mail.
     *
     * Idempotent by the predicate rather than by a key: a released rule is in flight and is no
     * longer a group, so a replay releases nothing and says so. Same door rule as the read above.
     */
    method: "POST",
    pattern: "/screener/held-releases",
    wire: true,
    relay: true,
    cost: "work",
    replay: "guarded",
    handler: async (req, deps) => {
      const ctx = serviceContext(deps, req);
      const body = await readBody<UntrustedBody<RequestOf<"POST /screener/held-releases">>>(req);
      // Left `unknown` to the service on purpose: the service refuses a non-array, a non-string
      // member and more than `HELD_RELEASE_GROUPS_MAX` ids or senders, and a route that
      // pre-narrowed them would be a second, weaker copy of that rule. An absent `senders`
      // releases no contact-only sender: an older client never showed one.
      const result = await releaseHeld(ctx, {
        ruleIds: body.ruleIds as readonly string[] | undefined,
        senders: body.senders as readonly string[] | undefined,
      });
      return answer<"POST /screener/held-releases">()(result);
    },
  },
  {
    /**
     * WHAT THE SCREENER FILED ON ITS OWN — the recent auto-apply moves still where the pass put
     * them, newest first, bounded. A read: it spends nothing and moves no row. No step-up, for the
     * held-release pair's reason: a summary of the caller's own mail.
     */
    method: "GET",
    pattern: "/screener/auto-filed",
    wire: true,
    relay: true,
    cost: "read",
    handler: async (req, deps) => {
      const ctx = serviceContext(deps, req);
      const page = await autoFiledSummary(ctx.db, ctx.accountId);
      return answer<"GET /screener/auto-filed">()({ ...page, max: AUTO_FILED_PAGE_MAX });
    },
  },
  {
    /**
     * PUT BACK — the named messages return to the Screener and the pass never files them again.
     * Desired state only, through the move door; the reconciler moves the mail. A name that is no
     * longer an automatic filing still in place is skipped, so a replay puts nothing back twice.
     */
    method: "POST",
    pattern: "/screener/auto-filed/undo",
    wire: true,
    relay: true,
    cost: "work",
    replay: "guarded",
    handler: async (req, deps) => {
      const ctx = serviceContext(deps, req);
      const body = await readBody<UntrustedBody<RequestOf<"POST /screener/auto-filed/undo">>>(req);
      // Left `unknown`: the service refuses a non-array, a bad id and more than the page's bound.
      return answer<"POST /screener/auto-filed/undo">()(await undoAutoFiled(ctx, { messageIds: body.messageIds }));
    },
  },
  {
    /**
     * OHBOX MAIL FROM SENDERS NOBODY EVER DECIDED ABOUT — the sender groups and the count beside
     * each one. A read: it spends nothing, opens no mailbox and moves no row.
     *
     * NO STEP-UP, on either door, for the held-release pair's reason: the answer is a summary of
     * the caller's own Ohbox against their own rules, and the local twin comes for free because
     * `localRoutes` spreads this table whole.
     *
     * ONE REQUEST READS FOR A BOUNDED TIME. A large account's answer comes in parts: one that the
     * read's budget stopped carries `next`, and the same request with `?after=<next>` goes on from
     * there. The parts add up; a client that never asks again holds a true floor.
     */
    method: "GET",
    pattern: "/screener/unscreened",
    wire: true,
    relay: true,
    cost: "read",
    handler: async (req, deps) => {
      const ctx = serviceContext(deps, req);
      const query = new URL(req.url).searchParams;
      // `pile` asks News or Receipts instead of the Ohbox, inside the account's screening window.
      const pile = query.get("pile");
      if (pile !== null && !isUnscreenedPile(pile)) {
        throw new ServiceError("validation_failed", 400, "pile must be news or receipts");
      }
      // Bounded before it is read: the service refuses anything that is not an earlier answer's `next`.
      const after = query.get("after");
      if (after !== null && after.length > UNSCREENED_CURSOR_MAX_CHARS) {
        throw new ServiceError("validation_failed", 400, "after must be the next of an earlier answer");
      }
      const { groups, total, complete, next } = await unscreenedSummary(
        ctx.db, ctx.accountId, ctx.now(), pile ?? undefined, ctx.loopTurn, after === null ? {} : { after },
      );
      // `total` is the SHOWN groups' messages: every message has one sender, so a list cut at the
      // bound must not report the mail behind the cut as offered. `max` travels so a client learns
      // the ceiling by READING it rather than carrying a constant of its own that drifts.
      // `complete: false` says the walk stopped at its bound, so `total` is a floor. The pile is
      // said back: a server from before piles answers the Ohbox's offer, and a client reads that
      // answer's missing `pile` as "this door has no such note".
      return answer<"GET /screener/unscreened">()({
        groups, total, complete, max: OHBOX_UNSCREENED_GROUPS_MAX, ...(pile === null ? {} : { pile }),
        ...(next === undefined ? {} : { next }),
      });
    },
  },
  {
    /**
     * WHAT AGREEING WILL MOVE, read before the press — one mailbox, the window the answer would
     * store, the person's own filing left out; the organizer moves the same set after the press.
     * A read: no lock, no write, no mailbox opened. `dormancyDays` and `scope` are the window step's
     * answer and are refused out of range rather than coerced.
     */
    method: "GET",
    pattern: "/screener/unscreened/count",
    relay: true,
    cost: "read",
    handler: async (req, deps) => {
      const ctx = serviceContext(deps, req);
      const url = new URL(req.url);
      const mailboxId = url.searchParams.get("mailboxId") ?? "";
      if (!/^[0-9a-f-]{36}$/i.test(mailboxId)) {
        throw new ServiceError("validation_failed", 400, "mailboxId must be a mailbox id");
      }
      const daysRaw = url.searchParams.get("dormancyDays");
      const scopeRaw = url.searchParams.get("scope");
      const dormancyDays = daysRaw === null ? undefined : Number(daysRaw);
      if (scopeRaw !== null && scopeRaw !== "window" && scopeRaw !== "all_time") {
        throw new ServiceError("validation_failed", 400, "scope must be window or all_time");
      }
      return jsonResponse(await organizeDecisionCount(ctx, mailboxId, {
        ...(dormancyDays === undefined ? {} : { dormancyDays }),
        ...(scopeRaw === null ? {} : { scope: scopeRaw }),
      }));
    },
  },
  {
    /**
     * HOW MANY SENDERS WAIT WITH MAIL IN ONE MAILBOX — the first-run decide step's count. The
     * queue's own total narrowed to held mail in the mailbox; a read, no lock, no mailbox opened.
     */
    method: "GET",
    pattern: "/screener/waiting/count",
    relay: true,
    cost: "read",
    handler: async (req, deps) => {
      const ctx = serviceContext(deps, req);
      const mailboxId = new URL(req.url).searchParams.get("mailboxId") ?? "";
      if (!/^[0-9a-f-]{36}$/i.test(mailboxId)) {
        throw new ServiceError("validation_failed", 400, "mailboxId must be a mailbox id");
      }
      return jsonResponse(await screener(deps).waitingCount(ctx, mailboxId));
    },
  },
  {
    /**
     * THE PRESS. Sends the named sender groups — or every group shown, when `addresses` is absent
     * — to the Screener, through the door a fresh arrival takes. It writes the intent and the
     * delta and opens no mailbox: the organizer's reconciler performs the physical move.
     *
     * Idempotent by the predicate rather than by a key: a moved row is desired into the Screener
     * and is no longer a candidate, so a replay moves nothing and says so.
     */
    method: "POST",
    pattern: "/screener/unscreened",
    wire: true,
    relay: true,
    cost: "work",
    replay: "guarded",
    handler: async (req, deps) => {
      const ctx = serviceContext(deps, req);
      const body = await readBody<UntrustedBody<RequestOf<"POST /screener/unscreened">>>(req);
      // Left `unknown` to the service on purpose: it refuses a non-array, a non-string member, an
      // over-long address and more than `OHBOX_UNSCREENED_GROUPS_MAX` of them, and a pile that is
      // not News or Receipts; a route that pre-narrowed them would be a second, weaker copy.
      return answer<"POST /screener/unscreened">()(await screenUnscreened(ctx, {
        addresses: body.addresses as readonly string[] | undefined,
        ...(body.pile === undefined ? {} : { pile: body.pile }),
        ...(body.after === undefined ? {} : { after: body.after }),
      }));
    },
  },
  {
    method: "GET",
    pattern: "/screener",
    wire: true,
    relay: true,
    cost: "read",
    handler: async (req, deps) => {
      const url = new URL(req.url);
      const cursor = url.searchParams.get("cursor") ?? undefined;
      const limit = pagingNumber(url.searchParams.get("limit"));
      // `live=1` (exactly "1"): the caller presents a removed mailbox's mail itself, so the page
      // leaves those senders out and names the mailboxes (`gone`). An older client asks without it.
      const live = url.searchParams.get("live") === "1";
      const ctx = serviceContext(deps, req);
      let page;
      try {
        page = await screener(deps).list(ctx, { cursor, limit, live });
      } catch (err) {
        if (!(err instanceof ReadDeadlineError)) throw err;
        const failure = new ServiceError("db_busy", 503, "The Screener took too long to load. Try again shortly.", { retryAfter: 5 }, true);
        // Both the fault table and the structured log take their class from the name.
        failure.name = "ScreenerPageDeadlineError";
        failure.cause = err;
        throw failure;
      }
      // `suggestable` is the set a control may offer — `{ senders, maxPerRequest, … }`, and no
      // price: the figure a person consents to is the dry run's `quotedCredits` over that set.
      //
      // `pendingDecisions` is the OTHER half of the same idea (0.14.1): a sender this install has
      // decided on but whose organizer has not applied it yet is already GONE from `items` — the
      // service excludes them, so a queue that simply rendered `items` would show the press
      // working and say nothing about what happened next. The client needs the excluded set BY
      // NAME to say "waiting for <holder>" rather than leaving a row it just removed unexplained.
      // Dropping it here is how the exclusion becomes a disappearance, which is why this field is
      // on the wire before any client reads it.
      return answer<"GET /screener">()({
        items: page.items, nextCursor: page.nextCursor, suggestable: page.suggestable,
        pendingDecisions: page.pendingDecisions,
        // The queue's exact size, on the first page only — see `ScreenerPage.total`.
        ...(page.total !== undefined ? { total: page.total } : {}),
        ...(page.gone !== undefined ? { gone: page.gone } : {}),
      });
    },
  },
  {
    /**
     * Buy AI suggestions for an explicit set of senders. `cost: "work"`, which is the point of
     * the row: this is the only screener path that reaches a model, so it is the one an
     * unverified account cannot reach and the one the spend census counts (`POST /screener/:id`
     * is `work` because it writes; `GET /screener` stays `read`). It sits before `/screener/:id`
     * for readability only — a static segment outranks a param, so `/screener/suggest` wins
     * whatever the order. `idempotent: true` because this is a purchase: a retry after a lost
     * response must replay the answer rather than buy again; the service claims the key itself
     * (see `ScreenerService.suggest`).
     */
    method: "POST",
    pattern: "/screener/suggest",
    relay: true,
    cost: "work",
    options: { idempotent: true },
    handler: async (req, deps) => {
      const body = await readBody<SuggestBody>(req);
      const result = await screener(deps).suggest(serviceContext(deps, req), body, {
        idempotency: deps.idempotency ?? null,
        // Where a refund this press owes is written down, composed beside the gate as for drafts.
        ...(refundObligationsOf(deps) ? { obligations: refundObligationsOf(deps)! } : {}),
        requireQuoteGrant: true,
      });
      return jsonResponse(result);
    },
  },
  /**
   * The junk window (§16.2). The two READS are `connection`: each opens an IMAP socket to the
   * user's own provider (through the admission-capped `openMailboxImap`), and an unverified
   * account must not make this service dial. The two COMMANDS — the rescue and the sweep — are
   * `work`: they record what the person asked for and the organizer executes it, because the API
   * never opens IMAP to apply organization. All gated on the folders flag (409 off). The window
   * never writes mirror rows (`junk-window.test.ts` counts the tables).
   * Static-beats-param: `/screener/junk` outranks `/screener/:id`.
   */
  {
    method: "GET",
    pattern: "/screener/junk",
    relay: true,
    cost: "connection",
    handler: junkPageHandler(false),
  },
  {
    // Body-on-open: live fetch, parsed to TEXT (junk renders no HTML — no remote content, no
    // markup, no tracker), bounded by `JUNK_BODY_MAX_BYTES`, never persisted. The client keeps
    // its own session cache; this route re-reads the folder every time it is asked.
    method: "GET",
    pattern: "/screener/junk/body",
    relay: true,
    cost: "connection",
    handler: async (req, deps) => {
      const ctx = serviceContext(deps, req);
      const url = new URL(req.url);
      const mailboxId = url.searchParams.get("mailboxId") ?? "";
      const uid = Number(url.searchParams.get("uid"));
      // The row's epoch, REQUIRED: a UID names a message only within one UIDVALIDITY, and a
      // renumbered folder must answer 410 — never the body of whatever now wears the number.
      const uidValidity = url.searchParams.get("uidValidity") ?? "";
      if (!mailboxId || !Number.isInteger(uid) || uid <= 0 || !uidValidity) {
        throw new ServiceError("validation_failed", 400, "mailboxId, a positive integer uid and uidValidity are required");
      }
      return jsonResponse(await junkBody(deps, ctx.accountId, { mailboxId, uid, uidValidity }));
    },
  },
  {
    // The search-append (§16.2's table): one server-side SEARCH per junk folder, behind the
    // same read budget as the list, the newest hits merged. The client asks only after its own
    // filter over the loaded window came up empty, so the first paint never waits on this.
    method: "GET",
    pattern: "/screener/junk/search",
    options: { queryBody: true },
    relay: true,
    cost: "connection",
    handler: junkPageHandler(true),
  },
  {
    // The one-time sweep offer's DRY RUN (§16.1): how much still sits in ohmail/Quarantine
    // per mailbox, whether it can move, whether a press is queued. Database only — `read`, not
    // `connection`, because nothing here dials.
    method: "GET",
    pattern: "/screener/junk/sweep",
    relay: true,
    cost: "read",
    handler: async (req, deps) => {
      const ctx = serviceContext(deps, req);
      return jsonResponse(await junkSweepPreview(deps, ctx.accountId));
    },
  },
  {
    // A sweep replaces the offered set only if that account's preview still matches.
    method: "POST",
    pattern: "/screener/junk/sweep",
    relay: true,
    cost: "work",
    replay: "state",
    handler: async (req, deps) => {
      const ctx = serviceContext(deps, req);
      const confirmation = /^"([A-Za-z0-9_-]{43})"$/.exec(req.headers.get("if-match") ?? "")?.[1];
      if (!confirmation) {
        throw new ServiceError("stale_junk_sweep", 409, "read a fresh Quarantine preview before confirming");
      }
      return jsonResponse(await requestJunkSweep(deps, ctx, confirmation));
    },
  },
  {
    // "Not junk" — the user's command to move ONE message out of \Junk, to the place of their own rule
    // for its sender or back to INBOX (the organizer decides; the body names no place), RECORDED
    // here (`junk_rescues`) with the doorbell and executed by the organizer under its lease; the
    // message then re-enters through the worker's NORMAL ingest. 202, because nothing has moved
    // yet. `work` and not `connection`: this opens no socket.
    // `allow: { sender }` is the SECOND VERB — "Not junk, always allow": the sender's spam rule is
    // disabled and their allow minted in the SAME transaction as the command, so an interrupted
    // request leaves neither. Same route, never a parallel one.
    method: "POST",
    pattern: "/screener/junk/rescue",
    relay: true,
    cost: "work",
    replay: "guarded",
    handler: async (req, deps) => {
      const ctx = serviceContext(deps, req);
      const body = await readBody<{ mailboxId?: unknown; uid?: unknown; uidValidity?: unknown; allow?: unknown }>(req);
      const mailboxId = typeof body.mailboxId === "string" ? body.mailboxId : "";
      const uid = typeof body.uid === "number" ? body.uid : NaN;
      const uidValidity = typeof body.uidValidity === "string" ? body.uidValidity : "";
      if (!mailboxId || !Number.isInteger(uid) || uid <= 0 || !uidValidity) {
        throw new ServiceError("validation_failed", 400, "mailboxId, uid and uidValidity are required");
      }
      let allow: { sender: string; pressedAt?: Date } | undefined;
      if (body.allow !== undefined) {
        const { sender, pressedMsAgo } = (body.allow ?? {}) as { sender?: unknown; pressedMsAgo?: unknown };
        if (typeof sender !== "string" || sender.trim().length === 0) {
          throw new ServiceError("validation_failed", 400, "allow.sender must be the row's sender address");
        }
        // How long a press waited on its device. Anything but a length of time counts as pressed now, as without it.
        const waited = typeof pressedMsAgo === "number" && pressedMsAgo > 0 && pressedMsAgo < 1e10 ? pressedMsAgo : null;
        allow = { sender, ...(waited === null ? {} : { pressedAt: new Date(ctx.now().getTime() - waited) }) };
      }
      // 202 AND NOT 200: the press is recorded, the move has not happened, and the surface's
      // sentence is "will be moved" rather than "moved" — the screener decision's own rule one
      // route down, for the same reason.
      return jsonResponse(await rescueJunk(deps, ctx, {
        mailboxId, uid, uidValidity, ...(allow !== undefined ? { allow } : {}),
      }), { status: 202 });
    },
  },
  {
    // Clear a "Not junk" the mail server refused: the message stays in Junk and the row stops
    // saying so. `work`, organizer only, and only a refused command (a pending one is the
    // organizer's). The `:id` is shape-checked as a uuid before the pipeline, like every path id.
    method: "DELETE",
    pattern: "/screener/junk/rescue/:id",
    relay: true,
    cost: "work",
    replay: "state",
    handler: async (req, deps, params) => {
      return jsonResponse(await dismissJunkRescue(deps, serviceContext(deps, req), params.id!));
    },
  },
  {
    method: "POST",
    pattern: "/screener/:id",
    wire: true,
    relay: true,
    cost: "work",
    options: { idempotent: true },
    handler: async (req, deps, params) => {
      const body = await readBody<RequestOf<"POST /screener/:id">>(req);
      const { result, seq } = await screener(deps).decideAnswered(serviceContext(deps, req), params.id!, body, {
        idempotency: deps.idempotency ?? null,
      });
      // ── 200 IS A DECISION APPLIED; 202 IS A DECISION QUEUED, AND THEY ARE NOT THE SAME NEWS ──
      //
      // On a mailbox this install ORGANIZES, `decide` writes: the rule exists, the mail has moved,
      // 200. On a mailbox it merely READS, the decision becomes a request for whoever holds the
      // mailbox and NOTHING has been applied yet — the honest code for that is 202, and it is
      // what the service already stores for the idempotent replay (`requestAsReader`'s
      // `claimIdempotencyKey` call, `responseStatus: 202`). Returning 200 on the live call would
      // make the FIRST press and its REPLAY answer differently for one unchanged decision, which
      // is the one thing an idempotent route may not do. `messages.ts`'s own 202 is the precedent.
      const status = "pending" in result && result.pending === true ? 202 : 200;
      // The seq rides the 200 for the same reason: the replay re-emits the one the claim stored.
      return answer<"POST /screener/:id">()(result, { status, ...(status === 200 && seq !== null ? { seq } : {}) });
    },
  },
];
