import { hintKey, mirrorCursor, pagePath, refusedHint, unsupportedKey } from "./bootstrap-script";
import { sessionFetch, sessionMayAsk } from "@ohmail/app-logic/session/session-truth";
import { ERASED_DECLARATION } from "@ohmail/app-logic/session/account-erased";
import { startupMarks } from "@ohmail/app-logic/session/ui-vitals";
import { useEffect } from "react";
import type { LaneTicket } from "@ohmail/app-logic/session/resume-lane";
import { NAMED_FEED_KINDS, encodeSeqCursor, mirrorDbName, type OhmailEngine } from "@ohmail/client-engine";
import type { AnswerOf, BootstrapMirror } from "@ohmail/wire";
import { BODY_PRELOAD_IDS_MAX, BODY_PRELOAD_LIMIT_HEADER } from "@trafficflow/core/drain-policy";
import { readSessionFamily } from "./signed-out-signal";
import { clientDeclaration } from "./shell/client-declaration";

type Start = AnswerOf<"GET /bootstrap">;
interface Boot {
  owner: string;
  readOwner: () => string | null;
  family: string | null;
  controller: AbortController;
  ready: Promise<void>;
  ticket?: LaneTicket;
  received: number;
  since?: string;
  receipt?: string;
  first?: BootstrapMirror;
  snapshot?: boolean;
  atHead?: boolean;
  spent: Set<string>;
  pageTaken?: boolean;
  baseline?: string;
  suppliedCursor?: string;
  late?: boolean;
  painted?: boolean;
  pageOnly?: boolean;
  refusal?: string;
  paint?: Promise<void>;
  sections: Map<string, unknown>;
}


function hint(owner: string, base: string): string {
  return JSON.stringify([owner, new URL(base, location.origin).href]);
}

/** Only a negotiated capability survives navigation. No account data or answer is stored. */
export function canBootstrap(owner: string, base: string): boolean {
  try { return localStorage.getItem(hintKey) === hint(owner, base); }
  catch { return false; }
}

export function bootstrapStatus(owner: string, status: number): void {
  const base = process.env.NEXT_PUBLIC_API_BASE;
  if (base && (status === 400 || status === 404)) refusedHint(status, hint(owner, base), hintKey, unsupportedKey);
}

export function forgetBootstrap(): void {
  try { localStorage.removeItem(hintKey); } catch { /* unavailable */ }
}

export function noteBootstrap(owner: string | null, supported: boolean): void {
  const base = process.env.NEXT_PUBLIC_API_BASE;
  if (!owner || !base) return;
  if (!supported) {
    if (canBootstrap(owner, base)) forgetBootstrap();
    return;
  }
  try {
    if (!sessionStorage.getItem(unsupportedKey)) localStorage.setItem(hintKey, hint(owner, base));
  } catch { /* unavailable */ }
}
let attempted = false;
let boot: Boot | undefined;

/** Reserve the confirm before opening IndexedDB. A warm confirm can otherwise
 * take that slot and wait for the very answer queued behind it. */
export function bootstrapLead(path: string): string {
  return path === "/bootstrap" ? "/auth/session" : path;
}

export async function bootstrapUrl(url: string, signal?: AbortSignal | null, ticket?: LaneTicket | null): Promise<string> {
  const b = boot;
  if (!b || b.controller.signal !== signal) {
    ticket?.done(false, "confirm");
    throw new DOMException("Start ended", "AbortError");
  }
  if (ticket) b.ticket = ticket;
  b.since = await mirrorCursor(b.owner, mirrorDbName(b.owner));
  if (!current(b)) throw new DOMException("Start ended", "AbortError");
  return b.since ? url + "&since=" + encodeURIComponent(b.since) : url;
}

export function starting(): boolean {
  return boot !== undefined;
}

export function dropBootstrap(reason = "closed"): void {
  const current = boot;
  boot = undefined;
  if (current && !current.received) console.warn("bootstrap", current.refusal ?? reason);
  current?.controller.abort();
  current?.sections.clear();
  if (current) current.first = undefined;
}

function current(b: Boot): boolean {
  if (boot !== b) return false;
  if (sessionMayAsk() && b.owner === b.readOwner() && b.family === readSessionFamily()
    && (!b.received || Date.now() - b.received < 10000)) return true;
  dropBootstrap(!sessionMayAsk() ? "session" : b.owner !== b.readOwner() ? "owner" :
    b.family !== readSessionFamily() ? "family" : "expired");
  return false;
}

function validPage(mirror: BootstrapMirror | undefined, since?: string): boolean {
  if (!mirror) return false;
  if (mirror.mode === "restart") return since !== undefined;
  if (mirror.mode === "snapshot") {
    const page = mirror.page;
    return !since && Number.isSafeInteger(page?.asOfSeq) && page.asOfSeq >= 0 && Array.isArray(page.changes)
      && !!page.window && (page.nextCursor === null || typeof page.nextCursor === "string");
  }
  if (mirror.mode !== "delta" || !since) return false;
  const page = mirror.page;
  return typeof page?.cursor === "string" && typeof page.hasMore === "boolean"
    && Array.isArray(page.changes?.creates) && Array.isArray(page.changes?.updates)
    && Array.isArray(page.changes?.moves) && Array.isArray(page.changes?.deletes);
}

function accept(b: Boot, data: Start, response: Response, zone: string, received: number): boolean {
  const header = response.headers.get("x-ohmail-account");
  const refuse = (reason: string) => { b.refusal = reason; return false; };
  if (data?.v !== 1) return refuse("version");
  if (typeof data.seq !== "string" || !/^(0|[1-9][0-9]{0,18})$/.test(data.seq)) return refuse("sequence");
  if (data.hello?.product !== "ohmail" || typeof data.hello.needsSetup !== "boolean"
    || data.hello.features?.bootstrap !== 1) return refuse("hello");
  if (!Array.isArray(data.failed) || !data.rev || typeof data.rev.mailboxes !== "string"
    || typeof data.rev.consent !== "string" || typeof data.rev.settings !== "string") return refuse("revision");
  if (typeof data.session?.user?.email !== "string" || typeof data.session.user.userId !== "string"
    || data.session.scope !== "full") return refuse("session");
  if (data.session.user.accountId !== b.owner) return refuse("account");
  if (b.family !== null && data.session.familyId !== b.family) return refuse("family");
  if ((header !== null || data.hello.features.accountHeader) && header !== b.owner) return refuse("header");
  if (!(data.part === "page" && data.access === undefined) && !(data.access?.metered === false
    || (data.access?.metered === true && data.access.access === "open"))) return refuse("access");
  if (!data.mail || !validPage(data.mail.mirror, b.since)) return refuse("mirror");
  const { mail } = data;
  if (mail.mailboxes !== undefined && !Array.isArray(mail.mailboxes?.items)) return refuse("mailboxes");
  if (mail.screener !== undefined && (!Array.isArray(mail.screener?.list?.items)
    || !Array.isArray(mail.screener?.unscreened?.groups) || !Array.isArray(mail.screener?.autoFiled?.items))) return refuse("screener");
  if (data.calendar !== undefined && !data.calendar?.settings) return refuse("calendar");
  if (data.consent !== undefined && !Number.isFinite(data.consent?.dormancyDays)) return refuse("consent");
  const put = (path: string, value: unknown) => {
    if (!b.spent.has(path) && value && typeof value === "object") b.sections.set(path, value);
  };
  b.pageOnly = data.part === "page";
  b.received = received;
  performance.mark?.("bootstrap-accepted");
  b.receipt = data.seq;
  if (!b.pageTaken) b.first = mail.mirror;
  b.snapshot = mail.mirror.mode === "snapshot" && mail.mirror.page.changes.length > 0;
  b.atHead = mail.mirror.mode === "snapshot" && mail.mirror.page.nextCursor === null
    && String(mail.mirror.page.asOfSeq) === data.seq;
  put("/auth/session", data.session);
  put("/hello", data.hello);
  put("/account/access", data.access);
  put("/consent", data.consent);
  put("/calendar/settings", data.calendar?.settings);
  put("/mailboxes", mail.mailboxes);
  put("/screener?limit=200&live=1", mail.screener?.list);
  put("/screener/unscreened", mail.screener?.unscreened);
  put("/screener/auto-filed", mail.screener?.autoFiled);
  put("/account/ai", mail.ai);
  put("/organizer-requests", mail.organizer);
  put("/away-responder", mail.away);
  put("/account/screening?needsAction=1", mail.screening);
  put("/messages/timeline?zone=" + encodeURIComponent(zone), mail.timeline);
  put("/consent/seed", mail.seed);
  for (const [id, profile] of Object.entries(mail.profiles ?? {})) put("/mailboxes/" + id + "/profile-import", profile);
  return true;
}

async function request(b: Boot, base: string): Promise<void> {
  const zone = Intl.DateTimeFormat().resolvedOptions().timeZone;
  const early = typeof window === "undefined" ? undefined : window.ohmailEarlyPage;
  let res: Response;
  let received: number;
  if (early) {
    delete window.ohmailEarlyPage;
    if (early.owner !== b.owner || early.family !== b.family) {
      early.controller.abort();
      b.refusal = "identity";
      return;
    }
    b.controller.signal.addEventListener("abort", () => early.controller.abort(), { once: true });
    const page = await early.promise;
    if (!page) { b.refusal = "transport"; return; }
    b.since = page.since;
    res = page.response;
    received = page.received;
  } else {
    res = await sessionFetch(base + pagePath, {
      cache: "no-store", signal: b.controller.signal,
      headers: { ...clientDeclaration(), ...ERASED_DECLARATION, "x-ohmail-reader-zone": zone },
    }, b.owner);
    received = Date.now();
  }
  if (res.status === 404 || res.status === 400) {
    bootstrapStatus(b.owner, res.status);
    b.refusal = "unsupported";
    return;
  }
  if (!current(b)) return;
  if (res.status !== 200) { b.refusal = "status"; return; }
  const data = await res.json();
  if (!current(b)) return;
  if (Date.now() - received >= 10000) { b.refusal = "expired"; return; }
  accept(b, data, res, zone, received);
}

/** One generation per document. The race also covers a stalled body or a transport ignoring abort. */
export function beginBootstrap(owner: string | null, readOwner: () => string | null): void {
  const base = process.env.NEXT_PUBLIC_API_BASE;
  if (attempted || !base || !owner || owner !== readOwner() || !sessionMayAsk()) return;
  attempted = true;
  if (!canBootstrap(owner, base)) return;
  const b: Boot = {
    owner, readOwner, family: readSessionFamily(), controller: new AbortController(),
    sections: new Map(), spent: new Set(), received: 0, ready: Promise.resolve(),
  };
  boot = b;
  performance.mark?.("bootstrap-started");
  const stop = setTimeout(() => { if (boot === b) dropBootstrap("timeout"); }, 6000);
  const done = request(b, base).catch((error: unknown) => {
    b.refusal = error instanceof SyntaxError ? "json" : error instanceof TypeError ? "network" : "transport";
  }).finally(() => {
    clearTimeout(stop);
    if (boot !== b) return;
    if (!b.received) dropBootstrap("refused");
    else setTimeout(() => { if (boot === b) dropBootstrap("expired"); }, Math.max(0, b.received + 10000 - Date.now()));
  });
  // A confirm measured around 220 ms including transport. Allow some scheduling
  // slack, then give the lane back. Only unread sections may still be supplied.
  let timer: ReturnType<typeof setTimeout>;
  const release = new Promise<void>(resolve => {
    timer = setTimeout(() => {
      b.late = true;
      console.warn("bootstrap", "budget");
      resolve();
    }, 300);
    b.controller.signal.addEventListener("abort", () => resolve(), { once: true });
  });
  b.ready = Promise.race([done, release]).finally(() => {
    clearTimeout(timer);
    b.ticket?.done(boot === b && !!b.received, "confirm");
    b.ticket = undefined;
  });
}

export async function firstRead(path: string, owner?: string): Promise<unknown> {
  const b = boot;
  if (!b || (owner && b.owner !== owner)) return;
  await b.ready;
  if (!current(b)) return;
  if (!b.received) b.spent.add(path);
  const value = b.sections.get(path);
  b.sections.delete(path);
  return value;
}

export async function firstPage(owner: string, mode: "snapshot" | "delta", since?: string, types: readonly string[] = NAMED_FEED_KINDS, limit?: number): Promise<Response | undefined> {
  const b = boot;
  if (!b || b.owner !== owner) return;
  await b.ready;
  if (!current(b)) return;
  b.pageTaken = true;
  const mirror = b.first;
  b.first = undefined;
  if (!b.received) { dropBootstrap("ordinary"); return; }
  if (!mirror || since !== b.since || (limit !== undefined && limit !== 40)
    || types.join(",") !== NAMED_FEED_KINDS.join(",")) return;
  if (mirror.mode === "restart") return new Response(null, { status: 410 });
  if (mode !== mirror.mode) return;
  b.suppliedCursor = mirror.mode === "snapshot"
    ? encodeSeqCursor(mirror.page.asOfSeq, mirror.page.storeGeneration) : mirror.page.cursor;
  return Response.json(mirror.page, { headers: { [BODY_PRELOAD_LIMIT_HEADER]: String(BODY_PRELOAD_IDS_MAX) } });
}

export function firstReceipt(owner: string | null | undefined, stored?: () => string): { seq: string; receivedAt: number } | undefined {
  const b = boot;
  if (!b || b.owner !== owner || !current(b) || !b.receipt) return;
  // Delivery to the adapter is not a commit. An ordinary drain may still be behind this head.
  if (!b.suppliedCursor || stored?.() !== b.suppliedCursor) return;
  const receipt = { seq: b.receipt, receivedAt: b.received };
  b.receipt = undefined;
  return receipt;
}

/** Record the first stored cursor after the access screen lets the engine mount. */
export function usePageMarks(engine: OhmailEngine | null): void {
  useEffect(() => {
    const b = boot;
    if (!engine || !b) return;
    performance.mark?.("bootstrap-mounted");
    const check = () => {
      if (boot !== b || !b.suppliedCursor || b.baseline !== undefined) return;
      const cursor = engine.store.getCursor();
      if (cursor === "0" || cursor === b.since) return;
      b.baseline = cursor;
      performance.mark?.("bootstrap-stored");
    };
    const stop = engine.subscribe(check);
    check();
    return stop;
  }, [engine]);
}

export function awaitingRow(): boolean {
  return !!boot && !boot.painted && !boot.late;
}

/** Yield background reads until the first list has painted. No foreground action waits. */
export function afterFirstPaint(path: string, priority?: string): Promise<void> | undefined {
  const b = boot;
  if (!b || b.painted || b.late || priority === "high" || !current(b)) return;
  const tail = b.atHead && !b.first && path.startsWith("/sync?since=") && !path.includes("peek=");
  const background = path.startsWith("/messages") || path.startsWith("/mailboxes")
    || path.startsWith("/screener") || path.startsWith("/calendar/settings") || path.startsWith("/consent")
    || path === "/account/ai" || path.startsWith("/account/screening") || path === "/organizer-requests"
    || path === "/away-responder";
  if (!tail && !background) return;
  if (b.received && !b.pageOnly && !tail && !path.startsWith("/messages")) return;
  return b.paint ??= b.ready.then(() => {
    if (boot !== b || !b.received || b.late) return;
    return new Promise<void>(resolve => {
      let frame: number | undefined;
      const done = () => {
        if (frame !== undefined) cancelAnimationFrame(frame);
        clearTimeout(timer);
        b.controller.signal.removeEventListener("abort", done);
        b.painted = true;
        resolve();
      };
      const timer = setTimeout(done, 900);
      b.controller.signal.addEventListener("abort", done, { once: true });
      if (typeof requestAnimationFrame === "function") {
        const check = () => {
          if (!b.suppliedCursor || startupMarks().listUsable === null || !document.querySelector(".oh-row[data-listing]")) {
            frame = requestAnimationFrame(check);
            return;
          }
          frame = requestAnimationFrame(() => {
            performance.mark?.("bootstrap-painted");
            frame = requestAnimationFrame(done);
          });
        };
        frame = requestAnimationFrame(check);
      }
    });
  });
}
