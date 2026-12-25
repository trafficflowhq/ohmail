import type { AnswerOf, HelloUnavailable } from "@ohmail/wire";
import type { Answered, Refused } from "../responses.js";
import { API_VERSION } from "../version.js";
import type { HelloConfig } from "../deps.js";
import type { Route } from "../router.js";
import { silentLogger } from "@trafficflow/core/mail";
import { clientIdentityOf, reportsEnabled } from "../client-identity.js";

/**
 * `GET /hello` — server identity + capability negotiation, before any credential exists: it makes
 * not-mounting a surface safe — an absent route is announced here, not discovered by a 404
 * mid-ceremony. `public + anonymous + raw` as `GET /health`; the handler never throws. The body
 * is the injected {@link HelloConfig} and nothing else — a host that injects nothing gets a 503,
 * never a guessed `flavor`. The wire shape is frozen (a contract test pins the keys); a failed
 * `needsSetup` capability is a 503, never a guessed boolean. `features.accountHeader` is a
 * constant — a fact about the build — and its absence on older servers IS the negotiation. Always
 * `no-store`.
 */
export const helloRoutes: Route[] = [
  {
    method: "GET",
    pattern: "/hello",
    wire: true,
    relay: true,
    cost: "unauthenticated",
    options: { public: true, raw: true, anonymous: true },
    handler: async (req, deps) => {
      const hello = deps.hello;
      if (!hello) {
        return helloResponse(503, {
          error: "hello_unconfigured",
          detail: "this host injected no hello descriptor, so it cannot state what it is",
        });
      }
      let needsSetup: boolean;
      if (typeof hello.needsSetup === "function") {
        try {
          needsSetup = await hello.needsSetup();
        } catch {
          // The capability failed (on a standalone server: the database did not answer). A
          // capability endpoint that cannot compute its answer says so; it never guesses.
          return helloResponse(503, {
            error: "hello_unavailable",
            detail: "this host could not determine its setup state",
          });
        }
      } else {
        needsSetup = hello.needsSetup;
      }
      // Where a server keeps a scheduled letter's files sealed, how many days ahead it takes one.
      const kept = deps.services?.scheduledFiles;
      const scheduleFilesDays = kept?.atRest === "sealed" ? Math.floor(kept.maxAheadMs / DAY_MS) : null;
      // About one line per app start: the web asks here at each load, the phone at each session
      // start, a desktop's engine once per launch. The one line that carries the client's kind and
      // release (`client-identity.ts`): how many are on which build.
      const client = clientIdentityOf(req.headers);
      (deps.logger ?? silentLogger).info("hello_served", { flavor: hello.flavor, ...client });
      const wait = deps.sse?.wait && deps.sse.holds !== false && deps.changeWake;
      const maxMs = wait && deps.sse ? Math.min(deps.sse.lifetimeMs, deps.sse.waitWebMaxMs ?? 24_000) : 0;
      return helloResponse(200, {
        product: "ohmail",
        flavor: hello.flavor,
        apiVersion: hello.apiVersion ?? API_VERSION,
        needsSetup,
        auth: {
          password: hello.auth.password,
          totp: hello.auth.totp,
          webauthn: hello.auth.webauthn,
          publicSignup: hello.auth.publicSignup,
        },
        features: {
          ...(hello.features.startVeto?.length ? { startVeto: hello.features.startVeto } : {}),
          sse: hello.features.sse,
          ...(wait ? { syncWait: true } : {}),
          ...(maxMs > 24_000 ? { syncWaitMaxMs: maxMs } : {}),
          ...(deps.sse?.waitShared && (wait || hello.features.sse) ? { syncWaitShared: true } : {}),
          ...(deps.bootstrap ? { bootstrap: 1 as const } : {}),
          staging: hello.features.staging,
          ai: hello.features.ai,
          pairing: hello.features.pairing,
          remoteImages: hello.features.remoteImages,
          scheduleFiles: hello.features.scheduleFiles,
          ...(scheduleFilesDays !== null ? { scheduleFilesDays } : {}),
          ...(hello.features.draftFiles === true ? { draftFiles: true as const } : {}),
          // Not `hello.features.accountHeader` — see the header. This composition sets the
          // account header because `createApp.handle` does, and that is not the host's to choose.
          accountHeader: true,
          // The send route takes `forwardParts`; a fact of this build, as `accountHeader` is.
          forwardParts: true,
          // Only where the composition keeps a calendar: absent, the answer is the one it always was.
          ...(hello.features.calendar === true ? { calendar: true } : {}),
          ...(reportsEnabled(hello, client.clientKind) ? { clientReports: true as const } : {}),
          ...(hello.features.placeSuggestions === true ? { placeSuggestions: true as const } : {}),
          // `POST /messages/:id/invitation/answer` is mounted in every table; a fact of this build.
          invitationAnswer: true,
          // `GET /search` takes `to`, `party`, `unread` and the two dates, and a blank `q` with a filter; a fact of this build.
          searchPeople: true,
        },
      });
    },
  },
];

const DAY_MS = 24 * 60 * 60 * 1000;

/**
 * Same discipline as `/health`'s responder: JSON, and never cached. A 200 is the wire's hello; a
 * 503 is a host that cannot say what it is, in this route's own two words and not the envelope.
 */
function helloResponse(status: 200, body: AnswerOf<"GET /hello">): Answered<"GET /hello">;
function helloResponse(status: 503, body: HelloUnavailable): Refused;
function helloResponse(status: number, body: object): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json", "Cache-Control": "no-store" },
  });
}
