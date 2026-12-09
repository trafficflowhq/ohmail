import {
  readScreeningPane, screenerLearningSettings, setScreeningPreference,
  DEFAULT_OHBOX_BAR, type ScreeningPreferenceUpdate,
} from "@trafficflow/services/mail";
import { serviceContext } from "../context.js";
import { jsonResponse } from "../responses.js";
import type { ScreenerLearningView } from "@ohmail/wire";
import type { ApiDeps } from "../deps.js";
import type { Route } from "../router.js";
import { readBody } from "./shared.js";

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
        const edit = (await req.clone().json().catch(() => null))?.learningEdit;
        return edit?.kind === "forget" || edit?.kind === "reset"
          || (edit?.kind === "enable" && edit.enabled === false);
      },
    },
    handler: async (req, deps) => {
      // (`screenerAutoApply`, which a client one release older still sends, is read by nothing: the
      // pass it switched was retired and its column went with mail 0202.)
      const body = await readBody<{
        ohboxPolicy?: unknown; ohboxBar?: unknown; impersonationFiling?: unknown;
        learningMailbox?: unknown; learningEdit?: unknown;
      }>(req);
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
