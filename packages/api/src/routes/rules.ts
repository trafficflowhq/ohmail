import {
  IdempotencyRaceLost, ServiceError, sha256, withScreenerRuleRelease,
  type RuleRemoval, type RuleRequestResult,
} from "@trafficflow/services/mail";
import { PUBLISHED_RULE_ID } from "@trafficflow/core/rule-order";
import { serviceContext } from "../context.js";
import { lookupIdempotent, replayOf } from "../idempotency.js";
import { canonicalQuery } from "../middleware.js";
import { answer, jsonResponse } from "../responses.js";
import type { Route } from "../router.js";
import { message, rules, readBody } from "./shared.js";
import type { CreateRuleBody, PatchRuleBody, RequestOf, UntrustedBody } from "@ohmail/wire";

/**
 * Rules CRUD. Mutations emit a `rule` change (X-Sync-Seq echoed); all account-scoped (404
 * cross-account); invalid kind/destination/priority → 400. All three honour `Idempotency-Key`,
 * and the service writes the row in its own transaction — `idempotent: true` alone fixes nothing:
 * the middleware only exposes the handle, and a claim outside the transaction leaves the
 * concurrent case doubling the effect. What a retry costs differs per verb: POST — a different
 * answer (a create over a key that already has a rule reconciles it and answers 200, so a replay
 * must hand back the first press's 201); DELETE — a wrong answer, 404 for a revoke that succeeded;
 * PATCH — churn, not data.
 */
export const rulesRoutes: Route[] = [
  {
    method: "GET",
    pattern: "/rules",
    relay: true,
    cost: "read",
    handler: async (req, deps) => {
      const items = await rules(deps).list(serviceContext(deps, req));
      return jsonResponse({ items });
    },
  },
  {
    method: "POST",
    pattern: "/rules",
    wire: true,
    relay: true,
    cost: "work",
    // One rule per four-field key: a create over an existing key answers that rule (200), so a
    // second rule is never minted. The key decides the replay's STATUS: a retry gets its first
    // press's answer back, 201 included.
    options: { idempotent: true },
    handler: async (req, deps) => {
      const body = await readBody<RequestOf<"POST /rules">>(req);
      const ctx = serviceContext(deps, req);
      const idempotency = deps.idempotency ?? null;
      const create = (inside: typeof ctx) => rules(deps).create(inside, body, { idempotency });
      if (body.release !== undefined && (body.kind !== "sender" || typeof body.match !== "string"
        || body.subjectContains != null || body.bodyContains != null || body.enabled === false)) {
        throw new ServiceError("validation_failed", 400, "a Screener release requires a sender rule");
      }
      const result = body.release === undefined ? await create(ctx) : await withScreenerRuleRelease(
        ctx, body.release, { sender: body.match, destination: body.destination }, message(deps), idempotency, create,
      );
      // 201 IS A RULE THAT EXISTS; 202 IS A RULE ASKED FOR — the Screener route's rule, and the
      // same reason (mail 0094). On an account whose every live mailbox another install
      // organizes, no `rules` row was written and there is nothing to hand back at 201. The
      // service stores exactly this status for the idempotent replay, so a first press and its
      // replay agree. `travel` says which install each request is waiting on.
      if ("pending" in result) return answer<"POST /rules">()(result, { status: 202 });
      return answer<"POST /rules">()(
        // `travel` rides BESIDE the rule on a mixed account, never instead of it: the row exists
        // here AND the same edit is in flight to the installs holding the other mailboxes.
        result.travel === undefined ? result.rule : { ...result.rule, travel: result.travel },
        // 201 a new rule, 200 the rule already under this key; no X-Sync-Seq when nothing changed.
        { status: result.created ? 201 : 200, seq: result.seq ?? undefined },
      );
    },
  },
  {
    method: "GET",
    pattern: "/rules/:id",
    relay: true,
    cost: "read",
    handler: async (req, deps, params) => {
      const dto = await rules(deps).get(serviceContext(deps, req), params.id!);
      return jsonResponse(dto);
    },
  },
  {
    method: "PATCH",
    pattern: "/rules/:id",
    wire: true,
    relay: true,
    cost: "work",
    // A retried edit used to emit a SECOND `rule` change at a DIFFERENT seq, waking
    // every synced client for a delta that changes nothing. The response is JSON, so this
    // verb rides the ordinary middleware replay; `RulesService.update` claims the row inside
    // its update transaction and materializes the stored DTO there too.
    options: { idempotent: true },
    handler: async (req, deps, params) => {
      const patch = await readBody<RequestOf<"PATCH /rules/:id">>(req);
      const ctx = serviceContext(deps, req);
      const idempotency = deps.idempotency ?? null;
      const id = params.id!;
      const update = (inside: typeof ctx) => rules(deps).update(inside, id, patch, { idempotency });
      if (patch.release !== undefined && (typeof patch.destination !== "string" || patch.key !== undefined
        || patch.kind !== undefined || patch.match !== undefined || patch.enabled === true
        || patch.subjectContains !== undefined || patch.bodyContains !== undefined)) {
        throw new ServiceError("validation_failed", 400, "a Screener release can only retarget a sender rule");
      }
      const result = patch.release === undefined ? await update(ctx) : await withScreenerRuleRelease(
        ctx, patch.release, { ruleId: id, destination: patch.destination!, enabled: patch.enabled }, message(deps), idempotency, update,
      );
      // 202 when the edit wrote nothing here — see the create route above. The body carries the
      // UNCHANGED rule, because that is what this install still holds.
      if ("pending" in result) return answer<"PATCH /rules/:id">()(result, { status: 202 });
      return answer<"PATCH /rules/:id">()(
        result.travel === undefined ? result.rule : { ...result.rule, travel: result.travel },
        { status: 200, seq: result.seq },
      );
    },
  },
  {
    method: "DELETE",
    pattern: "/rules/:id",
    wire: true,
    relay: true,
    cost: "work",
    replay: "handler",

    // The key dance is done HERE rather than by `options: { idempotent: true }` for one reason:
    // the concurrent case ends in `not_found` more often than in a lost claim (the loser blocks on
    // the winner's ROW lock at the delete and wakes to zero rows), and `withIdempotency` catches
    // only the lost claim. The lookup and the hash are mirrored line for line (`canonicalQuery`
    // imported, so the two cannot drift).
    //
    // What is NOT done here is the replay's SHAPE — it was, and that is this route's defect: every
    // stored row was rendered as the ordinary 204, so a QUEUED delete replayed as done.
    handler: async (req, deps, params) => {
      const key = req.headers.get("idempotency-key");
      const accountId = deps.session?.accountId;

      /** The revoke's answer: 204, no body, the seq of the delete that actually happened. */
      const revoked = (seq: number | null) =>
        answer<"DELETE /rules/:id">()(null, { status: 204, seq: seq ?? undefined });

      /**
       * ONE VALUE IS BOTH THE ANSWER AND THE STORED RESPONSE — the shape `POST /rules` and
       * `PATCH /rules/:id` already use. `202` is a delete that removed nothing here (mail 0094):
       * the row kept is the only visible copy of a rule still running on the machine that runs
       * it, so 204 would be a false claim, and `claimRequestReplay` stores exactly this object at
       * exactly this status. A mixed account still answers 204 — the row IS gone there — and the
       * request in flight shows on the rules surface instead. What is new is that nothing
       * re-derives which of the two states it holds.
       */
      const answered = (r: RuleRemoval | RuleRequestResult) =>
        "pending" in r ? answer<"DELETE /rules/:id">()(r, { status: 202 }) : revoked(r.seq);

      // No key ⇒ nothing distinguishes a retry from a probe, so the service's plain 404 for
      // an id that is not there stands. `accountId` is belt-and-braces: `withSession` has
      // already 401'd an unauthenticated caller on this protected route.
      /* The published rule's key, read only at its address; `null` there for a body without one (a 400). */
      const id = params.id!;
      const body = (await req.clone().json().catch(() => null)) as UntrustedBody<RequestOf<"DELETE /rules/:id">> | null;
      const ruleKey = id === PUBLISHED_RULE_ID ? body?.key ?? null : undefined;
      const ctx = serviceContext(deps, req);
      const remove = (idempotency?: { key: string; requestHash: string }) => {
        const write = (inside: typeof ctx) => rules(deps).remove(inside, id, { idempotency, key: ruleKey });
        return body?.release === undefined ? write(ctx) : withScreenerRuleRelease(
          ctx, body.release, { ruleId: id, delete: true }, message(deps), idempotency, write,
        );
      };

      if (!key || !accountId) {
        return answered(await remove());
      }

      const url = new URL(req.url);
      const requestHash = sha256(
        `${req.method}\n${url.pathname}\n${canonicalQuery(url)}\n${await req.clone().text()}`,
      ).toString("hex");

      // A DIFFERENT hash under the same key is a different request — most usefully, the same key
      // aimed at another rule's id — and that is a 409, never a silent success. A MATCHING hash
      // is answered by the row itself: this route has two statuses, and the premise that it could
      // only have stored the 204 is what made a queued delete replay as done. A row an erasure
      // stamped is 410 before either, as at every other door (`replayOf`).
      const found = await lookupIdempotent(deps.db, accountId, key, deps.now());
      if (found) return replayOf(found, requestHash);

      try {
        return answered(await remove({ key, requestHash }));
      } catch (err) {
        // A concurrent same-key delete ends in two different ways, and `IdempotencyRaceLost` is
        // not the common one. Two requests deleting the same rule contend on the rules row first:
        // the loser blocks inside `tx.delete`, wakes after the winner commits, matches 0 rows and
        // throws `not_found` — never reaching the key claim. Handling only the lost claim would
        // leave the fix answering 404 for exactly the concurrent case it exists for. The lost
        // claim is reachable with one key aimed at two different ids: disjoint row locks,
        // colliding claim — resolved below to a 409, because the winner's stored hash names a
        // different path. Sound under READ COMMITTED both ways: the loser observes neither
        // outcome until the winner commits.
        const raced = err instanceof IdempotencyRaceLost;
        const vanished = err instanceof ServiceError && err.code === "not_found";
        if (!raced && !vanished) throw err;

        const winner = await lookupIdempotent(deps.db, accountId, key, deps.now());
        // Nothing stored ⇒ this was not a race. Either the rule genuinely does not exist
        // (rethrow the honest 404, key unburnt) or the claim vanished, which is a real fault
        // and must become a 500 rather than a fabricated success.
        if (!winner) throw err;
        return replayOf(winner, requestHash);
      }
    },
  },
];
