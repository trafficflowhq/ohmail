import {
  needsActionSettings, readScreeningPane, screenerLearningSettings, setScreeningPreference,
  DEFAULT_OHBOX_BAR, type ScreeningPreferenceUpdate,
} from "@trafficflow/services/mail";
import { serviceContext } from "../context.js";
import { withIdempotency } from "../middleware.js";
import { jsonResponse } from "../responses.js";
import type { NeedsActionView, ScreenerLearningView } from "@ohmail/wire";
import type { ApiDeps, HelloConfig } from "../deps.js";
import type { Route } from "../router.js";
import { readBody } from "./shared.js";

/**
 * Why Needs action cannot be turned on here: a self-hosted server without a model (its administrator connects
 * one), the desktop's own engine without one (chosen in Settings, Desktop), or the account's AI switched off.
 */
export function aiUnavailableOf(hello: HelloConfig | undefined, aiEnabled: boolean): NeedsActionView["aiUnavailable"] {
  if (hello?.flavor === "selfhost" && !hello.features.ai) return "no_model";
  if (hello?.flavor === "local" && !hello.features.ai) return "no_model_here";
  return aiEnabled ? null : "disabled";
}

async function readLearning(
  req: Request,
  deps: ApiDeps,
  mailboxId: unknown,
  edit?: unknown,
): Promise<ScreenerLearningView> {
  const view = await screenerLearningSettings(serviceContext(deps, req), mailboxId, edit);
  const noModel = deps.hello?.flavor === "selfhost" && !deps.hello.features.ai;
  return { ...view, aiUnavailable: noModel ? "no_model" : view.aiEnabled ? null : "disabled" };
}

/** Needs action's settings, with why the switch cannot be turned on when no model can answer. */
async function readNeedsAction(req: Request, deps: ApiDeps, edit?: unknown, compact = false): Promise<NeedsActionView> {
  const view = await needsActionSettings(serviceContext(deps, req), edit, {
    readOnlyFlight: deps.readOnlyFlight === true,
    idempotency: deps.idempotency, compact, replay: edit === undefined && req.method === "PATCH",
  });
  return { ...view, aiUnavailable: aiUnavailableOf(deps.hello, view.aiEnabled) };
}

/** Only Action presses claim a receipt. The other screening controls remain ordinary state edits. */
async function actionResponse(req: Request, deps: ApiDeps, edit: unknown, compact: boolean): Promise<Response> {
  let first: Response | undefined;
  const action: Route = {
    method: "PATCH", pattern: "/account/screening", relay: true, cost: "work", options: { idempotent: true },
    handler: async (request, bound) => {
      first = jsonResponse(await readNeedsAction(request, bound, edit, compact));
      return first;
    },
  };
  const response = await withIdempotency(action.handler, action)(req, deps, {});
  if (!response.ok || response === first) return response;
  const result = await response.json() as Partial<NeedsActionView>;
  // The ledger stores only what this press did. Never replay an earlier switch or exclusion list.
  return jsonResponse({ ...await readNeedsAction(req, deps), ...result });
}

/**
 * `GET/PATCH /account/screening` — the editable Ohbox preference: the posture (`ohboxPolicy`)
 * that turns bulk-mail demotion on, and the bar (`ohboxBar`) — the account owner's own words,
 * threaded into the classifier's user turn. Both live on `account_settings`, both nullable, and
 * NULL reads as the lenient default. Its own file on `ai-settings.ts`'s reasoning: a new module
 * reduces the shared surface with concurrent route edits to one import line. No step-up:
 * reversible by the same request with the opposite value, destroys nothing, moves no money. The
 * service does the strict validation (enum + byte length) and throws; there is no coercion here —
 * this is a consent surface, and guessing what the caller meant is the bug.
 */
export const screeningRoutes: Route[] = [
  {
    method: "GET",
    pattern: "/account/screening",
    relay: true,
    cost: "read",
    handler: async (req, deps) => {
      // On a reader, the values its holders last applied and where the last change went.
      const mailboxId = new URL(req.url).searchParams.get("learningMailbox");
      if (mailboxId !== null) return jsonResponse(await readLearning(req, deps, mailboxId));
      if (new URL(req.url).searchParams.get("needsAction") !== null) return jsonResponse(await readNeedsAction(req, deps));
      const pref = await readScreeningPane(serviceContext(deps, req));
      // `defaultBar` travels with the read so the client shows the product default as the textarea
      // PLACEHOLDER when `ohboxBar` is null, rather than hardcoding the copy and drifting from it.
      return jsonResponse({ ...pref, defaultBar: DEFAULT_OHBOX_BAR });
    },
  },
  {
    /**
     * `cost: "work"`, and every route's cost is pinned by a frozen census so that none of them can
     * change class without somebody saying so. A settings write is not a metered AI action, but
     * `work` is the class for "an authenticated mutation that is not a read", and this changes
     * account state.
     */
    method: "PATCH",
    pattern: "/account/screening",
    relay: true,
    cost: "work",
    replay: "state",
    options: {
      allowLapsedAccess: async (req) => {
        const body = await req.clone().json().catch(() => null);
        // Action: everything but turning it on (or the Undo of Off, which turns it on) spends nothing, so a
        // lapsed account keeps it.
        const needs = body?.needsActionEdit;
        if (needs && typeof needs === "object") {
          return !((needs.kind === "enable" && needs.enabled === true) || needs.kind === "undo_off");
        }
        const edit = body?.learningEdit;
        return edit?.kind === "forget" || edit?.kind === "reset"
          || (edit?.kind === "enable" && edit.enabled === false);
      },
    },
    handler: async (req, deps) => {
      // (`screenerAutoApply`, which a client one release older still sends, is read by nothing: the
      // pass it switched was retired and its column went with mail 0202.)
      const body = await readBody<{
        ohboxPolicy?: unknown; ohboxBar?: unknown; impersonationFiling?: unknown;
        learningMailbox?: unknown; learningEdit?: unknown; needsActionEdit?: unknown; compact?: unknown;
      }>(req.headers.has("idempotency-key") ? req.clone() : req);
      // Action: the switch, the Excluded list, and Done / Not action / Move on a letter in Action.
      if ("needsActionEdit" in body) {
        return actionResponse(req, deps, body.needsActionEdit, body.compact === true);
      }
      if ("learningMailbox" in body || "learningEdit" in body) {
        return jsonResponse(await readLearning(req, deps, body.learningMailbox, body.learningEdit));
      }
      // Only the axes the caller ACTUALLY sent are forwarded: a body that names just `ohboxBar` must
      // not reset `ohboxPolicy` to its default. Presence is `in`, never a truthiness or `!==
      // undefined` test — the whole point is that an explicit `null` (revert to default) is a real,
      // distinct instruction from "leave this axis alone".
      const update: ScreeningPreferenceUpdate = {};
      if ("ohboxPolicy" in body) update.ohboxPolicy = body.ohboxPolicy as ScreeningPreferenceUpdate["ohboxPolicy"];
      if ("ohboxBar" in body) update.ohboxBar = body.ohboxBar as ScreeningPreferenceUpdate["ohboxBar"];
      // Filing a held impersonation to Spam: a boolean, and the SERVICE does the type check (a
      // non-boolean is a 400 there), so this forwards the raw value rather than coercing — the same
      // no-guessing rule the other two axes follow on this consent surface.
      if ("impersonationFiling" in body) {
        update.impersonationFiling = body.impersonationFiling as ScreeningPreferenceUpdate["impersonationFiling"];
      }
      const pref = await setScreeningPreference(serviceContext(deps, req), update);
      return jsonResponse({ ...pref, defaultBar: DEFAULT_OHBOX_BAR });
    },
  },
];
