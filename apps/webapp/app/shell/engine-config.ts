import { lost } from "@ohmail/client-engine/durable";
import type { FirstPageRead } from "@ohmail/app/host";
import {
  HttpAdapter,
  IndexedDbMirrorStore,
  OhmailEngine,
  purgeLegacyMirror,
  sessionEndedResponse,
  SYNC_ANSWER_TIMEOUT_MS,
  SYNC_BODY_TIMEOUT_MS,
  type StorePolicy,
} from "@ohmail/client-engine";
import { DEMO_NOW, FixturesAdapter } from "@ohmail/testing/adapter";
import { ERASED_DECLARATION, erasedAwareFetch } from "@ohmail/app-logic/session/account-erased";
import { afterFirstPaint, firstPage, firstRead, starting } from "../bootstrap-answer";
import { clientDeclaration } from "./client-declaration";
import { RELOAD_REMEDY, updateAwareFetch } from "./update-answer";
import { createSyncGate, registerSyncGate, type WakeStreamLike } from "@ohmail/app-logic/session/sync-scheduler";
import { retiredSignOutStorageHeld } from "@ohmail/app-logic/storage/storage-owner";
import { sessionFetch, sessionMayAsk } from "@ohmail/app-logic/session/session-truth";
import { webLane, type ResumeLane } from "@ohmail/app-logic/session/resume-lane";
import type { CalendarSettingsWire } from "@ohmail/wire";
import { api, boundApiFamily } from "../api-client";
import { stagingAdmits, stagingUploadSource } from "../../staging-origin.mjs";

/** The demo's frozen day: the fixtures' world is dated around it, and the demo's host says it is today. */
export const DEMO_DAY: Date = DEMO_NOW;

/**
 * The engine decision, extracted so it can be TESTED rather than described. Inside `engine.tsx` (a `"use client"`
 * module) the demo promise could only be asserted structurally, by matching source text; the promise — `?demo=1` ⇒
 * fixtures only, zero network — is about behaviour. So the decision lives in a plain module and
 * `test/demo-zero-network.test.ts` drives it: build with `demo: true`, `start()`, mutate, assert
 * `fetch`/`XMLHttpRequest`/`WebSocket`/`EventSource` were touched exactly zero times, with a control proving the live
 * engine would have been caught. `env` is a parameter: Next inlines `process.env.NEXT_PUBLIC_API_BASE` at build time,
 * so taking it as an argument is what lets a test exercise both branches — including the one that must never run
 * under `?demo=1`. "The client may turn the demo ON, never OFF" still lives in `engine.tsx`, where the URL is.
 */
export interface EngineEnv {
  NEXT_PUBLIC_API_BASE?: string;
  /**
   * `"1"` only in a DESKTOP build — set by `apps/desktop/vite.config.ts`'s `define`, absent from
   * the Next web build. Read through {@link syncsWhileHidden}; see it for what it decides and why
   * it is a build flag rather than a prop.
   */
  NEXT_PUBLIC_DESKTOP?: string;
  /**
   * The storage project a staged upload may go to (`staging-origin.mjs`), compiled by the web build;
   * absent, the page reaches only its own origin. The desktop build folds it to `undefined`.
   */
  NEXT_PUBLIC_STAGING_ORIGIN?: string;
}

/** The build-time environment, read once. */
const BUILD_ENV: EngineEnv = {
  NEXT_PUBLIC_API_BASE: process.env.NEXT_PUBLIC_API_BASE,
  NEXT_PUBLIC_DESKTOP: process.env.NEXT_PUBLIC_DESKTOP,
  NEXT_PUBLIC_STAGING_ORIGIN: process.env.NEXT_PUBLIC_STAGING_ORIGIN,
};

const isolatedScopes = new WeakMap<OhmailEngine, string>();

export function isolatedScopeOf(engine: OhmailEngine): string | undefined {
  return isolatedScopes.get(engine);
}

let saidNoWebLocks = false;
/**
 * A BROWSER WITHOUT WEB LOCKS gives no waiting send an owner, so every window replays every one
 * (the server's key still delivers it once). Said once, by name, because nothing else shows it.
 */
function sayNoWebLocks(): void {
  const locks = (globalThis as { navigator?: { locks?: { request?: unknown } } }).navigator?.locks;
  if (saidNoWebLocks || typeof locks?.request === "function") return;
  saidNoWebLocks = true;
  console.warn("ohmail: outbox_owner_absent — no Web Locks here, so every window replays every waiting send");
}

/**
 * Should the sync scheduler treat "hidden" as meaningful at all? `startSyncScheduler` gates on
 * `document.visibilityState` — right for a tab, wrong for the desktop app: a Tauri window the OS composites out
 * of view (occluded, another Space, merely unfocused) also reads `"hidden"`, so the shared shell would slow a
 * mail client that must stay current to the one-drain-a-minute cadence — mail a minute late unless you click
 * the window. `visibility: null` is the scheduler's own seam for "this environment has no visibility model". A
 * BUILD flag, not a prop: a prop buys a silent-omission mode — a shell that forgets it loads fine and quietly
 * never syncs in the background. The web build never defines `NEXT_PUBLIC_DESKTOP`; a web-side test greps
 * `syncsWhileHidden` so the flag cannot leak into the default environment.
 */
export function syncsWhileHidden(env: EngineEnv = BUILD_ENV): boolean {
  return env.NEXT_PUBLIC_DESKTOP === "1";
}

/**
 * The wake stream decision — which builds hold an `EventSource` on `/events`, decided here so it
 * can be tested rather than described. A factory, or `null` for polling. No stream when the
 * server disables SSE. Other
 * refusals: the desktop build ({@link syncsWhileHidden}) — its API base is the local engine
 * process, which serves no `/events`; no API base — nothing to connect to; no `EventSource` in the
 * environment (SSR, jsdom) — a null is honest where a throw is an event. The demo never reaches
 * this: `engine.tsx` schedules live engines only. The scheduler owns everything after construction
 * — one stream while visible, none hidden, permanent fallback to polling on a terminal refusal;
 * `sync-scheduler.ts`'s header carries the three-state model.
 */
export function cloudWakeStream(
  env: EngineEnv = BUILD_ENV,
  sse?: boolean,
): (() => WakeStreamLike) | null {
  if (sse === false || syncsWhileHidden(env)) return null;
  // Deliberately NOT spelled the way `createEngine` reads the same variable (a local named
  // `apiBase`): `test/api-rewrite.test.ts` pins the ORDER of that exact line against the demo gate
  // by `indexOf`, so an identical occurrence above the gate — even in a comment — would
  // satisfy the grep for the wrong function and the guard would stop guarding.
  const base = env.NEXT_PUBLIC_API_BASE;
  if (!base) return null;
  if (typeof EventSource === "undefined") return null;
  // Same-origin (`/api/events` through the rewrite), so the session cookie rides along without
  // `withCredentials` — the same reason every other engine request needs no auth wiring here.
  // One name per page: each re-dial names the stream it left, and the server ends that one.
  const name = wakeStreamName();
  const url = name === null ? `${base}/events` : `${base}/events?stream=${name}`;
  return () => new EventSource(url);
}

/**
 * The push wake on the web: the service worker posts `{type: "ohmail:wake"}` to this app's windows
 * when a push arrives (`public/sw.js`), and the scheduler drains on it. A subscribe function, or
 * `null` on the desktop build, with no API base, or where there is no full service worker
 * container. Best effort: a container that fails to subscribe is a no-op, never a throw.
 */
export function cloudPushWakes(
  env: EngineEnv = BUILD_ENV,
  container: Partial<Pick<ServiceWorkerContainer, "addEventListener" | "removeEventListener" | "startMessages">> | null =
    typeof navigator === "undefined" ? null : navigator.serviceWorker ?? null,
): ((onWake: () => void) => () => void) | null {
  if (syncsWhileHidden(env) || !env.NEXT_PUBLIC_API_BASE || container === null) return null;
  if (typeof container.addEventListener !== "function" || typeof container.removeEventListener !== "function") return null;
  const sw = container as Pick<ServiceWorkerContainer, "addEventListener" | "removeEventListener" | "startMessages">;
  return (onWake) => {
    const onMessage = (event: Event): void => {
      if ((event as MessageEvent).data?.type === "ohmail:wake") onWake();
    };
    try {
      sw.addEventListener("message", onMessage);
      // A listener added this way hears nothing until the queue is started.
      sw.startMessages?.();
    } catch {
      // A push that cannot be heard leaves the tab on its poll.
    }
    return () => {
      try { sw.removeEventListener("message", onMessage); } catch { /* already gone */ }
    };
  };
}

function wakeStreamName(): string | null {
  try {
    return Array.from(crypto.getRandomValues(new Uint8Array(16)), (b) => b.toString(16).padStart(2, "0")).join("");
  } catch {
    return null;
  }
}

/**
 * The resume lane decision, beside the stream's: the live web build orders its returns through
 * `webLane` (`resume-lane.ts`); the desktop (its API is the local engine) and a build with no API
 * base get `null`, and their scheduler returns as before.
 */
export function cloudLane(env: EngineEnv = BUILD_ENV): ResumeLane | null {
  if (syncsWhileHidden(env)) return null;
  return env.NEXT_PUBLIC_API_BASE ? webLane : null;
}

/**
 * A live engine was asked for and this build has no server to point it at. `createEngine` used to answer with a
 * `FixturesAdapter` — the branch `?demo=1` takes — and the two situations must never share an outcome: `?demo=1` is
 * somebody ASKING for Mila's fictional world, while `demo: false` with no API base is a MISCONFIGURED BUILD.
 * Answering the latter with fixtures hands a signed-in, paying customer a stranger's invented mailbox, renders it in
 * the live chrome (no demo ribbon — `AppShell` reads the engine's mode), and accepts their clicks as though they were
 * organising their own mail. It looks like it works, which makes it the worst failure shape in this product: a
 * missing environment variable must never SELECT the demo. So the unarmed live request throws, loudly, at
 * construction.
 */

/**
 * Second ring by design — `next.config.mjs` refuses to BUILD a production bundle with no `TF_API_ORIGIN`
 * (`assertApiArmed`); this is the ring that holds if the first is configured away, and the one a test can drive
 * directly.
 */
export class EngineUnarmedError extends Error {
  constructor() {
    super(
      "ohmail: a live engine was requested but this build has no NEXT_PUBLIC_API_BASE. " +
        "Refusing to fall back to demo fixtures — set TF_API_ORIGIN and rebuild, or ask for " +
        "the demo explicitly with ?demo=1.",
    );
    this.name = "EngineUnarmedError";
  }
}

/**
 * THE TWO MIRROR WINDOWS moved to `store-windows.ts` — a leaf the desktop's door can import
 * without conveying this module's sync-scheduler import into the paired-device bundle. Re-exported
 * here because this is where every consumer and its pin already look for it.
 */
import { BROWSER_WINDOW } from "@ohmail/app-logic/session/store-windows";
export { BROWSER_WINDOW, DESKTOP_WINDOW } from "@ohmail/app-logic/session/store-windows";

/**
 * Build the engine for a resolved mode. `demo` WINS over everything: checked first, and no
 * configuration, environment variable or argument can make a `demo: true` call return an engine
 * with an `HttpAdapter` — the whole safety property, and why the condition is `!demo && apiBase`
 * rather than any arrangement consulting the base first. The demo engine also gets NO mirror
 * store: `IndexedDbMirrorStore` would persist a fixture world into the visitor's browser, and
 * "nothing leaves this tab" should also mean "nothing stays behind in it".
 */

/**
 * `owner` is the persistence key, and `null` means "do not persist". This used to build `new IndexedDbMirrorStore()`
 * with no arguments — ONE database name, `ohmail-mirror`, for every account that ever signed in on a given browser.
 * Two accounts on a shared browser therefore shared a cursor and persisted records; `/sync` is account-filtered but
 * only MERGES pages, so the first account's mail rendered to the second. The account id is now a REQUIRED argument
 * for the persistent path, and it must be one the SERVER confirmed — `app/shell/engine.tsx` gets it from `GET
 * /auth/session` and does not render the shell until it has it. `null` is legal and gives a live engine with an
 * in-memory mirror: correct for a session whose owner is not yet known, never the shipped path.
 */
/** Some confirmed writes, including mail triage, have no sequence header. */
function wakesWindow(url: string, method: string | undefined, response: Response): boolean {
  if (!response.ok || !["PATCH", "POST", "PUT", "DELETE"].includes(method ?? "")) return false;
  return response.headers.has("x-sync-seq") ||
    /\/messages\/[^/?]+\/triage(?:\?|$)/.test(url);
}

export function createEngine(
  demo: boolean,
  env: EngineEnv = BUILD_ENV,
  owner: string | null = null,
  isolatedScope?: string,
): OhmailEngine {
  // `demo` FIRST, and it returns — so there is no configuration, no environment variable
  // and no argument that can make a `demo: true` call yield an `HttpAdapter`. Unchanged in
  // effect from the old `!demo && apiBase` ordering; spelled as an early return because the
  // branch below now throws, and "the demo is decided before anything can fail" has to stay
  // obvious.
  // `{ mode: "full" }`, SAID rather than inherited. The demo world's rows are client-local
  // fixtures with no server behind them, so an evicted one can never come back — a window here
  // could only delete part of the story Mila is being shown. It is spelled out because the
  // absent branch is now a window: this is the one client that genuinely wants no bound, and
  // it is also the only mirror small enough for that to be true.
  if (demo) return new OhmailEngine({ adapter: new FixturesAdapter(), storePolicy: { mode: "full" } });

  // FIXTURES ARE NOT A FALLBACK. See {@link EngineUnarmedError}: reaching here without a
  // base used to return the demo world to a real signed-in account, silently.
  const apiBase = env.NEXT_PUBLIC_API_BASE;
  if (!apiBase) throw new EngineUnarmedError();

  const initial: FirstPageRead | undefined = owner && isolatedScope === undefined && starting()
    ? (mode, since, types, limit) => firstPage(owner, mode, since, types, limit) : undefined;
  let persist = false;
  if (isolatedScope === undefined && owner !== null) {
    try {
      persist = typeof indexedDB !== "undefined";
    } catch {
      // A denied property read is a refusal. Hosts without this API can still journal locally.
      lost("mirror");
    }
  }
  if (persist) sayNoWebLocks();
  if (persist && !retiredSignOutStorageHeld()) {
    // Fire-and-forget, once per engine: the pre-repair database is not ours to read and
    // is not something to leave lying on the origin. It is never opened, only deleted.
    void purgeLegacyMirror().catch(() => {
      /* blocked by another tab, or storage refused — hygiene, not an invariant */
    });
  }
  /**
   * THE LIVE TRANSPORT IS GATED, and only the live one. `engine.syncOnce()` pages internally until `hasMore` is
   * false, so the scheduler's visibility gate could decide whether a drain STARTED and never whether it continued — a
   * hidden or closed tab kept issuing the remaining pages of a bootstrap. The gate wraps the adapter here because
   * `adapter.sync()` IS the page boundary; the scheduler claims it and refuses the next page while its loop has been
   * torn down. Read `sync-scheduler.ts` for why the association goes through a `WeakMap` rather than this function's
   * return type. IT ALSO CARRIES THE MIRROR'S NAME, which is the second question it answers. `/sync` returns no
   * account identity, and the engine writes what comes back straight into `ohmail-mirror:<owner>` — so a page fetched
   * under a session belonging to somebody else lands in this account's mailbox and stays there.
   */

  /**
   * The gate is built CLOSED for a named mirror and opens only when the confirm names an account equal to `owner`; it
   * re-reads `tf_owner` on every request, so a browser that signs into another account mid-session stops this loop
   * instead of feeding it. The demo returns above, so it never gets one: it has no transport to gate.
   */
  /*
   * THE MIRROR'S NAME, handed to the gate — this is the whole of the identity half.
   *
   * `owner` is the same value that names the IndexedDB database below, so the gate can ask
   * "is the account this browser's session belongs to the account this mirror is FOR?" without
   * anything new on the wire. `undefined` (the demo path returns earlier; an embedder that
   * builds an un-named engine) becomes `null`, which the gate reads as "no mirror on disk to
   * pollute" and leaves open.
   */
  const gate = createSyncGate(owner ?? null);
  const uploadSource = stagingUploadSource(env.NEXT_PUBLIC_STAGING_ORIGIN);
  const store = persist ? new IndexedDbMirrorStore({ owner: owner! }) : undefined;
  const engine = registerSyncGate(
    new OhmailEngine({
      /**
       * `stageAttachments: true` — A send whose attachment bytes exceed what the inline transport can carry mints an
       * upload ticket per file, PUTs the bytes straight into storage, and sends references. That is what lets this
       * window's compose form promise the sending mailbox's own announced limit rather than the ~4.5 MB serverless
       * request cap expressed as 3 MB of raw bytes. The desktop's hosted door stages too (`bridge-fetch.ts`), its
       * PUT carried by the local engine; its standalone and paired doors never do — no hosted storage stands
       * behind them. The server still accepts the inline shape older builds send.
       * `uploadAdmits` is the page policy's own answer (`staging-origin.mjs`): a grant on a host it refuses
       * ends the send with a sentence instead of a PUT the browser blocks on every retry.
       */
      /*
       * `mayAsk` — THE ENGINE'S HALF OF THE DEAD-SESSION GATE. The sync gate above answers "is this
       * mirror's account the one this browser is signed in to"; this answers the prior question,
       * "is this browser signed in at all", and it is a different fact with a different remedy: a
       * confirmed death closes every door in the adapter until a session is minted again, so the
       * drain, the body reads and the attachment lists stop asking instead of each classifying its
       * own 401. Supplied only here — the desktop's and the phone's adapters have no Cloud session
       * to lose and get the permissive default.
       */
      /*
       * `fetch` — EVERY PRESS AND EVERY PAGE LEAVES THROUGH THE SESSION'S TRANSPORT: a request the
       * lapsed access refused is renewed and sent once more under its own key (`api-client.ts`),
       * the recovery the desktop's and the phone's bearer managers already make on theirs.
       * AND IT DECLARES AND HEARS AN ERASED ACCOUNT (`account-erased.ts`): a `410 account_erased`
       * goes to the erased door, and the adapter is handed the dead session's refusal instead — the
       * 410 reads to it as a cursor expiry, whose remedy is a re-bootstrap against a gone account.
       */
      /*
       * `syncDeadlines` — A DRAIN READ ON A DEAD CONNECTION ENDS. Sent after sleep or a network
       * change, a `/sync` or `/sync/snapshot` could wait for ever, and every later drain and replay
       * with it; past the deadline it is a retryable `timeout` the scheduler counts as a failed drain.
       */
      adapter: gate.guard(
        new HttpAdapter({
          baseUrl: apiBase, stageAttachments: true, mayAsk: sessionMayAsk,
          firstPage: initial,
          ...(owner ? {
            saveCalendarSettings: (body) => api<CalendarSettingsWire>("/calendar/settings", {
              method: "PATCH", body, expectedOwner: owner, expectedFamily: boundApiFamily(owner) ?? undefined,
            }),
          } : {}),
          uploadAdmits: (url) => stagingAdmits(url, uploadSource, globalThis.location?.origin ?? ""),
          headers: () => ({ ...ERASED_DECLARATION, ...clientDeclaration() }),
          fetch: updateAwareFetch(erasedAwareFetch(
            async (url, init) => {
              if (owner && starting() && url.startsWith(apiBase + "/") && (init?.method ?? "GET") === "GET") {
                const path = url.slice(apiBase.length);
                const body = await firstRead(path, owner);
                if (body !== undefined) return Response.json(body);
                const paint = afterFirstPaint(path, init?.priority);
                if (paint) await paint;
              }
              const response = await sessionFetch(url, init, owner);
              if (wakesWindow(url, init?.method, response)) {
                store?.outboxNotices()?.post({ t: "sync-committed" });
              }
              return response;
            }, sessionEndedResponse,
          ), RELOAD_REMEDY),
          syncDeadlines: { answerMs: SYNC_ANSWER_TIMEOUT_MS, bodyMs: SYNC_BODY_TIMEOUT_MS },
          // A forward naming its kept files asks /hello first: an older server would send them all.
          forwardPartsCheck: true,
          // Send later with files asks /hello too: only a server that names its horizon keeps them.
          scheduleFilesCheck: true,
        }),
      ),
      ...(store ? { store } : {}),
      storePolicy: BROWSER_WINDOW,
      /**
       * EAGER RECENT-WINDOW HYDRATION — the live browser client opts in (ruling 2026-08-21).
       * After each settled drain the engine prefetches bodies for the mirror's newest messages,
       * so opening recent mail costs no round trip at the moment of intent — measured at
       * ~100 ms warm and seconds on a serverless cold start per body before this. Bounded and
       * admission-gated in the engine (`EAGER_BODIES_MAX`, `bodyPlan`); ready bodies persist in
       * the IndexedDB mirror above, which is what makes re-opens instant across sessions. The
       * demo returns above and never prefetches: its fixture rows already carry their bodies.
       */
      eagerBodies: true,
      // A server without the Cancel route, said once per send on the console.
      onWithdrawUnsupported: () => console.warn("ohmail: send_withdraw_unsupported — this server has no Cancel route"),
      // Embedded pictures by their object URL, which the mail frame loads by reference: a `data:`
      // copy is written into the frame's document and copied again at every step that reads it.
      inlineImageUrls: "object",
    }),
    gate,
  );
  if (isolatedScope !== undefined) isolatedScopes.set(engine, isolatedScope);
  return engine;
}
