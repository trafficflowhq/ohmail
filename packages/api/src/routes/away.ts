import type { AnswerOf, RequestOf } from "@ohmail/wire";
import { serviceContext } from "../context.js";
import { answer } from "../responses.js";
import type { Route } from "../router.js";
import { away, readBody } from "./shared.js";

/**
 * §5.16 — away / autoresponder (2 endpoints). GET returns the single per-account
 * row or a default disabled shape, on a reader the one its organizer holds; PUT upserts it (full replace). `startsAt` must
 * be ≤ `endsAt` when both are set → else 400. REST-only, account-scoped.
 */
export const awayRoutes: Route[] = [
  {
    method: "GET",
    pattern: "/away-responder",
    wire: true,
    relay: true,
    cost: "read",
    handler: async (req, deps) => {
      const ctx = serviceContext(deps, req);
      return answer<"GET /away-responder">()(await away(deps).pane(ctx));
    },
  },
  {
    method: "PUT",
    pattern: "/away-responder",
    wire: true,
    relay: true,
    cost: "work",
    replay: "state",
    handler: async (req, deps) => {
      const body = await readBody<RequestOf<"PUT /away-responder">>(req);
      const ctx = serviceContext(deps, req);
      const result = await away(deps).put(ctx, body);
      // 202 when the edit wrote nothing here and is waiting on the installs that organize this
      // account's mailboxes (mail 0094) — the Screener route's rule. `travel` rides BESIDE the
      // responder on a mixed account, so an ordinary one-install answer is unchanged byte for byte.
      if (result.pending) {
        return answer<"PUT /away-responder">()(
          { ...(await away(deps).pane(ctx)), pending: true, travel: result.travel },
          { status: 202 },
        );
      }
      return answer<"PUT /away-responder">()(
        result.travel === undefined ? result.responder : { ...result.responder, travel: result.travel },
      );
    },
  },
];
