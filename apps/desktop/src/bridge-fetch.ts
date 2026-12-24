import { forgetStartList } from "./start-list.js";
/**
 * THE BRIDGE: the client engine's `fetch`, pointed at the local mail engine. The window
 * renders the same client app.ohmail.app renders, and that app talks through one function —
 * `HttpAdapterOptions.fetch`. Here it opens no socket: the request goes to the shell over
 * Tauri's command channel, the shell writes it as a frame down the engine's stdin, and the
 * answer returns the same way — nothing listens on a port, in either process. A localhost
 * port would be reachable by every program on the machine and need a token the page can read;
 * the pipe is a private file descriptor, the credential is added shell-side
 * (`encode_request`), and the UNMODIFIED Cloud client authenticates with nothing.
 */

/*
 * The wire is the shell's: `engine_request(method, url, headers, body)` answers one byte
 * string — [4 bytes BE: metadata length][metadata JSON][body bytes], metadata
 * `{ status, statusText, h: [[name, value], …] }`. Bytes rather than JSON because a mail body
 * is not a JSON string: re-encoding costs a copy and a UTF-8 assumption attachments break.
 * The window still cannot address anything else: its CSP's `connect-src` names one source, the app's
 * in-process command scheme (`src/window-csp.ts`, the `src-tauri/tauri.<os>.conf.json` overlays),
 * `offline-guard.ts` replaces every leaving API, and the shell grants a named list of commands. A
 * forgotten wire is loud — `HttpAdapter` falls back to global `fetch`, which the guard replaced.
 */

import {
  CLIENT_HEADER, clientHeaderValue, HttpAdapter, OhmailEngine, retryingRead, updateAnswerOf, type UpdateAnswer, type CalendarSetupTransport,
  type WindowSearchPhases, type WindowSyncFailure,
} from "@ohmail/client-engine";
import type { CalendarWriteTransport } from "@ohmail/client-engine/calendar-writes";
import { BUILD_VERSION } from "./build-id.js";
import { DESKTOP_WINDOW } from "@ohmail/app-logic/session/store-windows";
import { WindowOutboxStore } from "./window-outbox-store.js";
import { readStoredVerdict, storeVerdict } from "@ohmail/app-logic/doors/wall-lift";
import { forgetOpenVerdict, markOpenVerdict, refusalIsStale } from "@ohmail/app-logic/session/access-window";
import { storageOwner } from "@ohmail/app-logic/storage/storage-owner";
import { SHELL_DEADLINE_MS, withDeadline } from "./shell-deadline.js";
import { hostLabelOf } from "./host-label.js";

/**
 * The shape `HttpAdapterOptions.fetch` is satisfied by.
 *
 * `init` is `unknown` rather than `RequestInit` ON PURPOSE, and it is not laziness. This file is
 * published beside two different declarations of that option — the real adapter's, which types the
 * second parameter as `RequestInit`, and the stub the preview build compiles against, which types
 * it as `unknown`. A function that accepts `unknown` satisfies both; one that accepts `RequestInit`
 * satisfies only the first, and the other tree fails to compile. The narrowing happens below,
 * where the fields are actually read.
 */
export type BridgeFetch = (url: string, init?: unknown) => Promise<Response>;

/** The commands the shell registers. Named here so a typo is one place rather than three. */
const REQUEST_COMMAND = "engine_request";
const STATUS_COMMAND = "engine_status";
const CONFIGURE_COMMAND = "engine_configure";
const LOGOUT_COMMAND = "engine_logout";
const SWITCH_COMMIT_COMMAND = "engine_switch_commit";
const SWITCH_RESTORE_COMMAND = "engine_switch_restore";
const UNLOCK_COMMAND = "engine_unlock_retry";
const START_OVER_COMMAND = "engine_start_over";
const RETRY_COMMAND = "engine_retry";

/** Who a shell command's deadline sentence names: the shell answers these itself. */
const THE_APP = "the app";

const NO_SHELL =
  "ohmail Desktop: this window is not running inside the ohmail shell, so there is no local engine " +
  "to talk to.";

/**
 * The statuses the Fetch standard forbids a body on.
 *
 * `new Response(bytes, { status: 204 })` throws — even for zero bytes, because an empty
 * `Uint8Array` is still a body. The engine answers 204 to several mutations, so without this the
 * bridge would turn every successful delete into a transport failure.
 */
const NULL_BODY_STATUSES = new Set([101, 103, 204, 205, 304]);

/**
 * WHAT THE ACCOUNT DOOR SAYS ABOUT THIS ACCOUNT — the read, and the refusal.
 *
 * The path lives here rather than beside either of its two callers because both name it and two
 * spellings of one route drift: the Subscription pane re-exports this, and the suggest transport
 * asks it to take a stale refusal down. It is already in the relay's allowlist, so nothing about
 * the route or the bridge command changes.
 */
export const ACCOUNT_ACCESS_PATH = "/account/access";

/** What the entitlements lock answers, and the one code that means this account, not this request. */
export const ACCESS_REFUSED_STATUS = 402;
export const ACCESS_REFUSED_CODE = "subscription_required";

/**
 * WHERE THE ACCOUNT STANDS WITH THE SERVICE, as the API's own gate states it.
 *
 * A MIRROR of `apps/webapp/app/api-client.ts`'s type of the same name, not an import: this build
 * aliases that module to a refusing stub, and a window cannot import the door it does not have.
 * The field list is the 402's `details`, and the two copies drift only if somebody edits one.
 */
export interface AccountLifecycle {
  state: "trialing" | "grace" | "past_due" | "active" | "closed" | "erased";
  closedReason: null | "trial_ended" | "canceled" | "unpaid" | "suspended";
  closedAt?: string | null;
  erasureAt?: string | null;
  /** Money ever landed for the account: with a closure that names no reason and no date, what tells a plan that lapsed from a trial never started. */
  formerlyPaid?: boolean;
}

/** The states this window knows. An unknown one is dropped — see {@link lifecycleOf}. */
const LIFECYCLE_STATES = [
  "trialing", "grace", "past_due", "active", "closed", "erased",
] as const;

const CLOSED_REASONS = ["trial_ended", "canceled", "unpaid", "suspended"] as const;

const isoOrNull = (v: unknown): string | null =>
  (typeof v === "string" && v.length > 0 ? v : null);

/**
 * Narrow a lifecycle block, or answer `undefined` — which is both "an older server said nothing"
 * and "this build does not know that word". Both land in the same place: the screen says the
 * undated thing it has always said rather than a date it made up.
 */
export function lifecycleOf(value: unknown): AccountLifecycle | undefined {
  if (value === null || typeof value !== "object") return undefined;
  const raw = value as Record<string, unknown>;
  const state = raw.state;
  if (typeof state !== "string") return undefined;
  if (!(LIFECYCLE_STATES as readonly string[]).includes(state)) return undefined;
  const reason = raw.closedReason;
  return {
    state: state as AccountLifecycle["state"],
    closedReason:
      typeof reason === "string" && (CLOSED_REASONS as readonly string[]).includes(reason)
        ? (reason as AccountLifecycle["closedReason"])
        : null,
    closedAt: isoOrNull(raw.closedAt),
    erasureAt: isoOrNull(raw.erasureAt),
    formerlyPaid: raw.formerlyPaid === true,
  };
}

/** Why access was refused, and where the customer can put it right. The API's words, narrowed. */
export interface AccessRefusedFacts {
  reason: "payment_required" | "suspended";
  manageUrl?: string;
  /** What happened and when. Absent from a server that predates the wall — see {@link lifecycleOf}. */
  lifecycle?: AccountLifecycle;
}

type AccessRefusedSink = (facts: AccessRefusedFacts) => void;
let accessRefusedSink: AccessRefusedSink | null = null;

/**
 * An answer of the account's own read, seen on its way to the caller: stored for the next first
 * paint, and an open one opens the window in which a stale 402 is not believed.
 */
function noticeAccessAnswer(status: number, body: Uint8Array): void {
  if (status !== 200) return;
  let answer: { metered?: unknown; access?: unknown } | null;
  try {
    answer = JSON.parse(new TextDecoder().decode(body)) as { metered?: unknown; access?: unknown } | null;
  } catch {
    return;
  }
  if (answer === null || answer.metered !== true) return;
  if (answer.access === "open") {
    // An open answer over a stored `closed` is the reopening (the web client's rule).
    markOpenVerdict(storageOwner(), Date.now(), readStoredVerdict(storageOwner()) === "closed");
    storeVerdict(storageOwner(), "open");
  } else if (answer.access === "refused") {
    forgetOpenVerdict();
    storeVerdict(storageOwner(), "closed");
    forgetStartList();
  }
}

/**
 * THE ACCESS REFUSAL, RAISED ONCE FOR THE WHOLE WINDOW — the browser tab's rule, on this door.
 *
 * Every hosted door may answer `402 subscription_required`, so handling it where it lands means
 * meeting the refusal one failed write at a time, each pane saying its own thing. The gate
 * subscribes instead and swaps the surface for one screen. LAST WRITER WINS: there is one gate
 * per window, and two subscribers would be two surfaces disagreeing about one account. A
 * notifier, not a throw — the `Response` is returned unchanged, so nothing that already handles
 * a refusal changes behaviour.
 */
export function onAccessRefused(sink: AccessRefusedSink): () => void {
  accessRefusedSink = sink;
  return () => { if (accessRefusedSink === sink) accessRefusedSink = null; };
}

/**
 * Narrow the envelope's `details` and tell the gate. An unrecognised reason is `payment_required`
 * — the arm whose remedy is a link the customer can act on, rather than one reading as our fault.
 * The body is decoded ONLY on the refusal status, so no ordinary answer pays for this.
 */
function noticeAccessRefusal(status: number, body: Uint8Array): void {
  const sink = accessRefusedSink;
  if (sink === null || status !== ACCESS_REFUSED_STATUS) return;
  let env: { code?: unknown; details?: unknown } | undefined;
  try {
    env = (JSON.parse(new TextDecoder().decode(body)) as { error?: typeof env })?.error;
  } catch {
    return; /* Not JSON. A 402 this client cannot read is not one it may act on. */
  }
  if (env?.code !== ACCESS_REFUSED_CODE) return;
  // The one staleness decision, shared with the drain loop (`shell/access-window.ts`).
  if (refusalIsStale(storageOwner())) return;
  storeVerdict(storageOwner(), "closed");
  forgetStartList();
  const d = (env.details ?? {}) as { reason?: unknown; manageUrl?: unknown; lifecycle?: unknown };
  const url = typeof d.manageUrl === "string" && d.manageUrl.length > 0 ? d.manageUrl : undefined;
  const lifecycle = lifecycleOf(d.lifecycle);
  try {
    sink({
      reason: d.reason === "suspended" ? "suspended" : "payment_required",
      ...(url ? { manageUrl: url } : {}),
      ...(lifecycle ? { lifecycle } : {}),
    });
  } catch { /* A sink that throws must not replace the refusal with its own failure. */ }
}

/** What the window heard at its door: a server's update answer, or any ordinary answer (`"answered"`). */
export type UpdateHearing = UpdateAnswer | "answered";
type UpdateAnswerSink = (heard: UpdateHearing) => void;
let updateAnswerSink: UpdateAnswerSink | null = null;

/**
 * A SERVER SAID THIS APP IS TOO OLD, OR THAT IT IS BEING UPDATED — raised once for the whole window,
 * the access refusal's way (`onAccessRefused`): the gate subscribes and tells the one update line.
 * LAST WRITER WINS, a notifier and not a throw — the `Response` is returned unchanged, so the act
 * that was under way meets the engine's own rule (a queued act stays queued). A 2xx is told as
 * `"answered"`, which lifts a "being updated" line and nothing else.
 */
export function onUpdateAnswer(sink: UpdateAnswerSink): () => void {
  updateAnswerSink = sink;
  return () => { if (updateAnswerSink === sink) updateAnswerSink = null; };
}

/**
 * Tell the sink what this answer was. The body is decoded ONLY on the two statuses that can carry
 * the answers, and the verdict is status and code together: an edge's own 503 is not one.
 */
function noticeUpdateAnswer(status: number, body: Uint8Array): void {
  const sink = updateAnswerSink;
  if (sink === null) return;
  try {
    if (status >= 200 && status < 300) {
      sink("answered");
      return;
    }
    if (status !== 426 && status !== 503) return;
    const env = (JSON.parse(new TextDecoder().decode(body)) as { error?: { code?: unknown } } | null)?.error;
    const answer = updateAnswerOf(status, env?.code);
    if (answer !== null) sink(answer);
  } catch {
    /* Not JSON, or a sink that threw: neither may replace the answer with its own failure. */
  }
}

interface TauriInternals {
  invoke(command: string, payload?: Record<string, unknown>, options?: unknown): Promise<unknown>;
}

/**
 * Tauri's own command channel.
 *
 * Reached through the global the runtime injects rather than through `@tauri-apps/api`, which is a
 * wrapper around this exact property — one dependency, in the bundle and in the published manifest,
 * for a line that would read the same either way. `withGlobalTauri` is false in this app, so the
 * friendlier `window.__TAURI__` does not exist; this one always does, because the runtime's own
 * bootstrap defines it before any bundle script runs.
 */
function shell(): TauriInternals {
  const host = globalThis as { __TAURI_INTERNALS__?: Partial<TauriInternals> };
  const internals = host.__TAURI_INTERNALS__;
  if (typeof internals?.invoke !== "function") throw new Error(NO_SHELL);
  return internals as TauriInternals;
}

/**
 * Call one of the shell's own commands by name.
 *
 * This module owns `shell()` and the one sentence for "there is no shell", so a caller that needs
 * a command rather than a request asks here instead of composing a third answer to the same
 * question. It names no command: the caller does, and `build.rs` decides which exist.
 */
export async function invokeShell(
  command: string,
  payload?: Record<string, unknown>,
): Promise<unknown> {
  return withDeadline(THE_APP, () => shell().invoke(command, payload));
}

/** Whether this page is running inside the shell at all. */
export function bridgeAvailable(): boolean {
  const host = globalThis as { __TAURI_INTERNALS__?: Partial<TauriInternals> };
  return typeof host.__TAURI_INTERNALS__?.invoke === "function";
}

/**
 * HOW RAW ANSWERS CROSSED THE COMMAND CHANNEL THIS SESSION — the window's transport self-check.
 * `bridgeTransport` is the last answer's container, recorded from the first one at boot; `json` is
 * the count of answers that took the slow fallback, and 0 is the healthy reading.
 */
export interface BridgeTransportReading {
  bridgeTransport: "ipc" | "json" | null;
  answers: number;
  json: number;
}

const transport: BridgeTransportReading = { bridgeTransport: null, answers: 0, json: 0 };

export function bridgeTransportReading(): BridgeTransportReading {
  return { ...transport };
}

const JSON_FALLBACK_WARNING =
  "ohmail Desktop: a raw answer crossed the command channel as a JSON array — the window's policy " +
  "refused the in-process scheme, so each answer now costs the renderer tens of times its bytes. " +
  "See apps/desktop/src/window-csp.ts.";

const isArrayBuffer = (value: unknown): value is ArrayBuffer =>
  value instanceof ArrayBuffer || Object.prototype.toString.call(value) === "[object ArrayBuffer]";

/** Whatever the command channel handed back, as bytes. */
function asBytes(answer: unknown): Uint8Array {
  if (isArrayBuffer(answer) || ArrayBuffer.isView(answer)) {
    transport.answers += 1;
    transport.bridgeTransport = "ipc";
    return isArrayBuffer(answer)
      ? new Uint8Array(answer)
      : new Uint8Array(answer.buffer, answer.byteOffset, answer.byteLength);
  }
  /* THE SLOW BRANCH, KEPT AND MADE LOUD. Under a policy that refuses the in-process scheme the
     runtime falls back to its message channel for the rest of the page, and a raw answer arrives as
     a JSON array of byte values. The bytes are the same, so it still works; it is counted, warned
     once, and read back by the self-check, so a build that lost its scheme cannot look healthy. */
  if (Array.isArray(answer)) {
    transport.answers += 1;
    transport.json += 1;
    transport.bridgeTransport = "json";
    if (transport.json === 1) console.warn(JSON_FALLBACK_WARNING);
    return Uint8Array.from(answer as number[]);
  }
  throw new Error(
    `ohmail Desktop: the shell answered ${REQUEST_COMMAND} with something that is not bytes.`,
  );
}

/**
 * A request body, in the field the command takes it in (`engine.rs` `window_request_body`). The
 * command channel is JSON: an ordinary body crosses as an array of byte values, and from
 * {@link LARGE_BODY_FROM_BYTES} on as its own text, or as base64 when it is bytes — the array
 * costs several bytes of renderer memory per byte sent, which is most of a large attachment's.
 */
function bodyField(body: unknown): { body: number[] } | { bodyText: string } | { body64: string } {
  if (body === undefined || body === null || body === "") return { body: [] };
  if (typeof body === "string") {
    return body.length >= LARGE_BODY_FROM_BYTES ? { bodyText: body } : { body: Array.from(new TextEncoder().encode(body)) };
  }
  const bytes = body instanceof ArrayBuffer ? new Uint8Array(body)
    : ArrayBuffer.isView(body) ? new Uint8Array(body.buffer, body.byteOffset, body.byteLength)
    : null;
  if (bytes) return bytes.byteLength >= LARGE_BODY_FROM_BYTES ? { body64: base64Of(bytes) } : { body: Array.from(bytes) };
  /* Deliberately a refusal rather than a `String(body)`. A `FormData` or a `ReadableStream`
     stringified into a request body is a corrupt request that reaches the engine and is answered
     with a puzzling 4xx; refusing here names the caller instead. Nothing in the client sends
     either — every body it composes is `JSON.stringify`'d first. */
  throw new Error("ohmail Desktop: the local engine bridge takes a string or bytes as a body.");
}

/** Request headers, in the pairs the command takes, from any of the three shapes `fetch` allows. */
function headerPairs(headers: unknown): [string, string][] {
  if (!headers) return [];
  if (typeof (headers as Headers).forEach === "function" && !Array.isArray(headers)) {
    const out: [string, string][] = [];
    (headers as Headers).forEach((value, name) => out.push([name, value]));
    return out;
  }
  if (Array.isArray(headers)) {
    return (headers as [string, string][]).map(([name, value]) => [String(name), String(value)]);
  }
  return Object.entries(headers as Record<string, string>).map(([name, value]) => [
    name,
    String(value),
  ]);
}

/** Response headers, skipping any pair the platform will not accept rather than losing the lot. */
function toHeaders(pairs: unknown): Headers {
  const headers = new Headers();
  if (!Array.isArray(pairs)) return headers;
  for (const pair of pairs as unknown[]) {
    if (!Array.isArray(pair) || pair.length < 2) continue;
    try {
      headers.append(String(pair[0]), String(pair[1]));
    } catch {
      /* A malformed header name must not sink an otherwise good answer. */
    }
  }
  return headers;
}

/**
 * THIS WINDOW NAMES ITSELF ON EVERY REQUEST (`x-ohmail-client`), here because every request the
 * window makes, the engine's and each wire's, leaves by {@link bridgeFetch}. A pair a caller set
 * under that name is replaced, never doubled. A request the engine relays to a hosted account
 * goes on under the engine's own name.
 */
const CLIENT_PAIR: [string, string] = [CLIENT_HEADER, clientHeaderValue("desktop-window", BUILD_VERSION)];
const named = (pairs: [string, string][]): [string, string][] =>
  [...pairs.filter(([name]) => name.toLowerCase() !== CLIENT_HEADER), CLIENT_PAIR];

interface Meta {
  status?: number;
  statusText?: string;
  h?: unknown;
}

/** Take the shell's answer apart: the length-prefixed metadata, then the body. */
function toResponse(bytes: Uint8Array, url: string): Response {
  if (bytes.byteLength < 4) {
    throw new Error("ohmail Desktop: the shell's answer was too short to be one.");
  }
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const metaLength = view.getUint32(0, false);
  if (4 + metaLength > bytes.byteLength) {
    throw new Error("ohmail Desktop: the shell's answer declared more metadata than it carried.");
  }
  const meta = JSON.parse(
    new TextDecoder().decode(bytes.subarray(4, 4 + metaLength)),
  ) as Meta;

  const status = typeof meta.status === "number" ? meta.status : 0;
  /* Out of range for `new Response`, which accepts 200..599. A status this shell could not produce
     means the frame stream disagreed with itself, and a transport error is the honest shape for
     that — `HttpAdapter` turns a thrown fetch into a retryable failure, where a fabricated 500
     would look like the engine's own answer. */
  if (status < 200 || status > 599) {
    throw new Error(`ohmail Desktop: the local engine answered with status ${status}.`);
  }

  /* A view, not a copy: this is the whole mail body or attachment, and duplicating every one of
     them on its way through the bridge would double the peak memory of opening a message. The
     assertion is a type-level one only — a `Uint8Array` has always been a valid `BodyInit`, but
     recent DOM libraries parameterise the typed arrays by their backing buffer and accept only the
     `ArrayBuffer` instantiation, while a view taken from an existing buffer is typed against
     `ArrayBufferLike`. */
  const payload = bytes.subarray(4 + metaLength);
  /* The one place the window can see a refusal of the ACCOUNT rather than of the request. Read
     from the bytes before they become a body: a `Response` body may be consumed once, and the
     caller owns that read. */
  noticeAccessRefusal(status, payload);
  noticeUpdateAnswer(status, payload);
  if (url === ACCOUNT_ACCESS_PATH) noticeAccessAnswer(status, payload);

  const body = payload as unknown as BodyInit;
  return new Response(NULL_BODY_STATUSES.has(status) ? null : body, {
    status,
    statusText: typeof meta.statusText === "string" ? meta.statusText : "",
    headers: toHeaders(meta.h),
  });
}

/** From this size a body crosses as text or base64 rather than an array of byte values. */
export const LARGE_BODY_FROM_BYTES = 64 * 1024;

/**
 * Standard base64, encoded slice by slice — a multiple of three bytes, so the pieces join into one
 * valid string — and never as one binary string of the whole body, which would be a second copy of it.
 */
function base64Of(bytes: Uint8Array): string {
  const SLICE = 3 * 0x2000;
  const parts: string[] = [];
  for (let i = 0; i < bytes.length; i += SLICE) {
    parts.push(btoa(String.fromCharCode(...bytes.subarray(i, i + SLICE))));
  }
  return parts.join("");
}

interface BridgeInit {
  method?: string;
  headers?: unknown;
  body?: unknown;
  signal?: AbortSignal;
  /** This call's own deadline (`local-server-deadline.ts`); absent is the one minute. */
  deadlineMs?: number;
  expectedCalendarSession?: number;
}

/**
 * THE TRANSPORT DEADLINE — one bound, every caller, generous on purpose. The engine bounds
 * its own slow work (an IMAP dial that stalls answers 504 from inside it), so a bridge answer
 * slower than this means a wedged-but-alive engine — and before the bound, every press awaiting
 * one stayed pending for ever with no sentence (35+ call sites in `Desktop*.tsx`). The engine's
 * liveness monitor covers the crash; this covers the process that lives and never answers. The
 * rejection is NAMED and its message is the sentence a press site's catch renders.
 */
export const BRIDGE_DEADLINE_MS = SHELL_DEADLINE_MS;

/**
 * One request to the local engine, and the answer as a `Response`. ABORT IS HONOURED FOR THE
 * CALLER AND NOT FOR THE ENGINE: the client bounds exactly one call with an `AbortSignal` —
 * the attachment list — and races the abort against the answer, so an aborted request has to
 * REJECT here or that race never settles. It does. What it cannot do is cancel the work: the
 * frame protocol carries no cancellation, so the engine finishes and the shell drops the
 * answer — one wasted read on a GET, and saying so beats implying a cancellation that does
 * not happen. The deadline above rides the same race (`shell-deadline.ts`, the one helper every
 * shell call here goes through), so a late loser rejecting is never an unhandled rejection.
 */
async function requestOverBridge(url: string, init?: unknown, calendarSession?: number): Promise<Response> {
  const options = (init ?? {}) as BridgeInit;
  const method = (options.method ?? "GET").toUpperCase();
  const expectedCalendarSession = calendarSession ?? options.expectedCalendarSession;
  const bytes = await withDeadline(
    "the local engine",
    () => shell().invoke(REQUEST_COMMAND, {
      method,
      url,
      headers: named(headerPairs(options.headers)),
      ...bodyField(options.body),
      ...(expectedCalendarSession === undefined ? {} : { expectedCalendarSession }),
    }),
    {
      ...(options.signal ? { signal: options.signal } : {}),
      /* Only when present: `withDeadline` refuses `{ ms: undefined }` by name, so forwarding an
         absent field would refuse every call that names none. */
      ...(options.deadlineMs !== undefined ? { ms: options.deadlineMs }
        : url.startsWith(STAGED_UPLOAD_PATH_PREFIX) ? { ms: STAGED_UPLOAD_DEADLINE_MS }
        : method === "POST" && INLINE_SEND_PATH.test(url) ? { ms: STAGED_UPLOAD_DEADLINE_MS }
        : method === "GET" && ATTACHMENT_BYTES_PATH.test(url) ? { ms: ATTACHMENT_BYTES_DEADLINE_MS } : {}),
    },
  );
  return toResponse(asBytes(bytes), url);
}

export const bridgeFetch: BridgeFetch = requestOverBridge;

/**
 * {@link bridgeFetch} FOR THE WINDOW'S OWN POLLS — the same request, asked again when the engine
 * answers `503` and names a `Retry-After`.
 *
 * The shell refuses a bridge request while 32 are already waiting, and a bare single-shot poll
 * reads one refusal as its whole answer: the roster reads render "can't check" for a machine that
 * would have answered a moment later. GET only — the wrapper throws on anything else.
 */
export const retryingBridgeFetch: BridgeFetch = retryingRead(bridgeFetch);

/** Which door this install came in by. `null` means none has been chosen yet. */
export type EngineMode = "local" | "cloud";

/**
 * WHAT IS ON THE FAR SIDE OF A CLOUD DOOR, as the engine spells it on the wire. Three things,
 * one `mode: "cloud"` until a desktop could be the far side: `managed` (a hosted ohmail
 * account, api.ohmail.app), `selfhost` (a server the person runs — already a distinct door in
 * `self-host.ts`), and `desktop-host` (ohmail on another computer of the person's own, over
 * their network or Tailscale: no account, no ledger, no second factor, no subscription, no
 * browser tab to send anybody to). The union is OPEN on the read side: `flavorOf` refuses a
 * non-member rather than passing it through, so a fourth flavor from a newer engine lands in
 * `"unknown"` and every surface keeps its engine-said-nothing behaviour.
 */
export type DoorFlavorWire = "managed" | "selfhost" | "desktop-host";

/** What the shell says about the engine. A tagged object; `state` is always there. */
export interface EngineStatus {
  windowSessionEnded?: true;
  startupListKey?: string;
  noticeDocument?: number;
  noticeSession?: number;
  outboxDocument?: number;
  /** The native shell's version of the installed standalone door. */
  localDoorVersion?: number;
  state:
    | "absent"
    | "not_configured"
    | "no_key"
    | "starting"
    | "serving"
    | "restarting"
    | "stopped"
    | "failed";
  /**
   * The configured door, or `null` when there is none.
   *
   * ALWAYS PRESENT, and null rather than missing on a fresh install — a surface that read an absent
   * field as "still loading" would spin for ever in exactly the state that most needs to reach the
   * door picker.
   */
  mode?: EngineMode | null;
  /**
   * WHICH KIND OF CLOUD DOOR — what tells a hosted account, a self-run server and another
   * computer apart. `mode` answers "local or not", and every sentence the window writes about
   * a cloud door — "The organizing happens on our servers", the Subscription and Security
   * panes, the price quote — is true of exactly one of the three; on a paired desktop four
   * panes would be about an account that does not exist. ABSENT IS NOT `"managed"` and not
   * `"desktop-host"`: it is an engine that predates the field. The window reads this through
   * `flavorOf` in `doors.ts`, which names absent `"unknown"`; the changed surfaces test
   * POSITIVELY for `"desktop-host"`, and no engine old enough to omit the field has a paired door.
   */
  flavor?: DoorFlavorWire | null;
  /** The mailbox this install is for, as a person would recognise it. */
  address?: string;
  /**
   * THE ENGINE RUNNING NOW IS THE PENDING DOOR'S — the first-run browser approval, booted with no
   * address. With an `address` beside it, that engine's claim has written the door and the window
   * owes the relaunch behind it (`relaunchAdoptedDoor`). Absent on every other engine.
   */
  identityPending?: boolean;
  /**
   * THE ENGINE RUNNING NOW IS THE FIRST LOCAL DOOR'S, BEFORE ITS PASSWORD IS SAVED — nothing is on
   * disk, so `mode` is null and the chooser stays. Its own name, never `identityPending`: that one
   * beside an address is the cue to relaunch behind an adopted door, which no local door may give.
   */
  doorPending?: boolean;
  /**
   * A PAIRING STARTED FROM A DOOR HAS NOT BEEN ANSWERED: the shell still keeps the door it replaced,
   * on disk, until the pairing is committed or that door is put back. Absent otherwise.
   */
  switchPending?: boolean;
  /**
   * AN UNDONE PAIRING LEFT THIS INSTALL LISTED ON THAT COMPUTER — its address, for the run. Set by
   * the shell's undo when a session sealed there was discarded, or when the window was told the
   * other computer did not take it back. Absent otherwise.
   */
  pairingLeftAt?: string;
  mailboxId?: string;
  accountId?: string;
  userId?: string;
  /** The ENGINE's own stdio address, the same on every door — never the door's host. */
  baseUrl?: string;
  /**
   * WHERE THE DOOR POINTS, from the shell's configuration: the hosted API, a server the person
   * runs, or on a paired door the other computer — the one fact a paired sentence names.
   */
  cloudUrl?: string;
  /** On a paired door, the key the other computer is known by. Absent where its certificate is. */
  hostPin?: string;
  /**
   * Whether the engine holds the credential it needs: the mailbox password on the LOCAL door,
   * the hosted session on the CLOUD door (`absent` there means "signed out"; sign-in is
   * `POST /cloud/signin` over the bridge — the password and code never pass the shell).
   * `foreign-host` is the BOOT CONTRACT: a stored password proved against a different server
   * than the engine is configured for, withheld from both transports
   * (`apps/sidecar/src/credential-host.ts`). A state about the CONFIGURATION — folding it
   * into `unreadable` sends somebody to re-enter a password when what moved is the server —
   * and it takes PRECEDENCE over `unreadable` (servers are compared before decrypting).
   */
  credentialState?: "ready" | "absent" | "unreadable" | "unknown" | "foreign-host";
  /**
   * What a still-starting engine last said it was doing — `starting`/`restarting` only, and only
   * once the engine has said anything. An identifier the boot surface maps to a sentence
   * (`BootStatus.tsx`), never prose to render as-is; absent on engines built before it existed,
   * which is why every consumer needs a wording for "no phase yet".
   */
  bootPhase?: string;
  /**
   * How far a countable boot phase has got — the schema upgrade's `applied` of `pending`, as the
   * engine announced it. Absent on every other phase, on an engine built before it existed, and
   * on a shell that could not read the numbers; the boot line then says what it always said.
   */
  bootApplied?: number;
  bootPending?: number;
  reason?: string;
  missing?: string[];
  lookedFor?: string;
  /**
   * THE ONE PATH the operator's certificate authority is read from (`config.rs`'s
   * `operator_ca_file`), which the self-hosted door names. Absent where the shell has no data
   * folder, and then the door says "this app's data folder" rather than a guessed path.
   */
  operatorCaFile?: string;
}

/** The local door: the user's own mail server, opened from this machine. */
export interface LocalDoorConfig {
  mode: "local";
  imap: { host: string; user: string; port?: number; secure?: boolean };
  smtp?: { host: string; port?: number; secure?: boolean };
  /** The address the mailbox is known by, when it differs from the IMAP login. */
  address?: string;
  /**
   * THE FIRST LOCAL DOOR BEFORE ITS PASSWORD IS SAVED — the local twin of
   * {@link PendingCloudDoorConfig}'s `identityPending`. The shell runs the engine from these
   * settings and writes nothing; the door's own next configure (this flag absent) writes the file,
   * so a refused seal, a quit or a crash leaves no door. The exact `true`, on an install with none.
   */
  pending?: true;
}

/** The cloud door: a hosted ohmail account, mirrored. */
export interface CloudDoorConfig {
  mode: "cloud";
  /**
   * The hosted service's base address.
   *
   * A VALUE, never a default written here. This file names no host — that is asserted over its
   * source, because a URL in it would be the first thing in either artifact capable of naming one,
   * and the whole claim about the preview build is that nothing in it can.
   */
  cloudUrl: string;
  address: string;
}

/**
 * The paired door: ohmail on another computer of the person's own, over their network or
 * Tailscale — its OWN config, not a flag on the hosted one: `hostPin` is a key this install
 * will accept and nothing else (a self-signed leaf on a DHCP address no authority vouches
 * for), and `address` is genuinely ABSENT, not empty — a pairing link names a computer, and
 * which mailbox this install reads is the host's answer to the redeem; optional on the shared
 * shape would be optional for the hosted door too, where an absent address is a mirror of
 * nobody's. The pairing TOKEN is never here — a credential is never a shell-command argument;
 * it goes to the engine at `POST /cloud/pair-redeem`, and the shell keeps only origin, pin, account.
 */
export type HostDoorConfig = HostDoorIdentity & {
  mode: "cloud";
  /** `desktop-host`, and the field that keeps this door's sentences off the hosted door. */
  flavor: "desktop-host";
  /** The host's own origin, verbatim from the pairing link. Never widened with a path. */
  cloudUrl: string;
};

/**
 * How that computer is known, one way or the other and never neither.
 *
 * `hostPin` is base64url `SHA-256(SubjectPublicKeyInfo)` of the host's key, from the pairing link's
 * `k1` fragment. Never a fingerprint this window computed: the pin is a fact the person carried
 * across from the other computer, and inventing one here would authenticate whatever answered.
 *
 * `certificateOnly` is an origin whose certificate a public authority vouches for (a Tailscale
 * MagicDNS name), and whose link carries no pin.
 */
export type HostDoorIdentity = { hostPin: string } | { certificateOnly: true };

/**
 * What `engineConfigure` takes — SETTINGS ONLY.
 *
 * There is deliberately no password field and no token field on either door, and the shell refuses
 * a payload carrying one rather than storing it. The mailbox password goes to the engine through
 * `PATCH /mailboxes/:id` and the hosted sign-in through `POST /cloud/signin`, both over
 * {@link bridgeFetch} — so a credential is never an argument to a shell command, never held in the
 * shell's memory, and never written to the shell's settings file. The engine seals it under this
 * install's key, which is the one thing the shell does hold.
 */
/**
 * The hosted door before its account is known — the first-run browser approval. No address: the
 * engine is told "identity pending" and its first claim writes the door with the account it read.
 * The shell refuses it on an install that already has a door.
 */
export interface PendingCloudDoorConfig {
  mode: "cloud";
  cloudUrl: string;
  identityPending: true;
}

export type EngineConfig = LocalDoorConfig | CloudDoorConfig | HostDoorConfig | PendingCloudDoorConfig;

/**
 * ONE DOOR GESTURE AT A TIME — the window's half of the sign-out fence.
 *
 * `Shell::logout` reads the door configuration ONCE and acts on that snapshot. A door switch
 * landing inside that window replaces the engine underneath it, so the clear reaches the NEW
 * door and the old door's sealed password stays on disk under a sign-out the person was told
 * had happened. Both gestures are invoked from this module and nowhere else, which is what
 * makes a latch here a fence: while one is out the other is refused, with a sentence.
 */
let doorGesture: "none" | "signing out" | "changing the door" = "none";

/**
 * Run a door gesture alone, or refuse and name the one already out. THE LATCH FOLLOWS THE SHELL,
 * NOT THE DEADLINE: a gesture the window gave up on is still running in the shell, and a second
 * one started then would meet the snapshot this latch exists to protect.
 */
async function alone<T>(
  gesture: "signing out" | "changing the door", run: () => Promise<T>,
): Promise<T> {
  if (doorGesture !== "none") {
    throw new Error(
      `ohmail Desktop: ${doorGesture} is not finished yet, so ${gesture} was not started. ` +
      "Wait for it to finish and try again.",
    );
  }
  doorGesture = gesture;
  let work: Promise<T>;
  try {
    work = run();
  } catch (err) {
    doorGesture = "none";
    throw err;
  }
  const release = (): void => { doorGesture = "none"; };
  work.then(release, release);
  return withDeadline(THE_APP, () => work);
}

/** Ask the shell what the engine is doing. Carries no credential — see the Rust `status_json`. */
export async function engineStatus(): Promise<EngineStatus> {
  return (await withDeadline(THE_APP, () => shell().invoke(STATUS_COMMAND))) as EngineStatus;
}

/**
 * Choose a door, or change the one already chosen, and restart the engine behind it.
 *
 * Answers the status AFTER the change. A caller that re-read `engineStatus()` instead would race
 * the swap and could be told about the engine that was being replaced.
 *
 * The two doors keep separate mirrors, and switching FREEZES the one being left rather than
 * deleting it: coming back does not cost a full re-sync, and no mail is lost either way — the
 * master is the user's own server or the hosted account, never this machine.
 */
export async function engineConfigure(
  config: EngineConfig,
  /**
   * A PAIRING'S SWITCH: the shell keeps the door this replaces until {@link engineSwitchCommit} or
   * {@link engineSwitchRestore} settles it. Sent only when asked, as the exact `true`.
   */
  opts: { provisional?: boolean } = {},
): Promise<EngineStatus> {
  const payload = opts.provisional === true ? { config, provisional: true } : { config };
  return alone(
    "changing the door",
    () => {
      forgetStartList();
      return shell().invoke(CONFIGURE_COMMAND, payload) as Promise<EngineStatus>;
    },
  );
}

/** The other computer accepted: keep the pairing's door and retire the one it replaced. */
export async function engineSwitchCommit(): Promise<EngineStatus> {
  return alone(
    "changing the door",
    () => shell().invoke(SWITCH_COMMIT_COMMAND) as Promise<EngineStatus>,
  );
}

/**
 * The pairing did not finish: the shell puts back the door it replaced and starts its engine.
 * Changes nothing when no switch is provisional, so any way out of the pairing card may ask.
 * `leftAt` names the other computer that did not take this install's session back.
 */
export async function engineSwitchRestore(leftAt: string | null = null): Promise<EngineStatus> {
  const payload = leftAt === null ? undefined : { leftAt };
  return alone(
    "changing the door",
    () => shell().invoke(SWITCH_RESTORE_COMMAND, payload) as Promise<EngineStatus>,
  );
}

/**
 * The failure card's one recovery press: remove a data-directory lock nothing holds any more, and
 * start the engine again. The shell resolves the lock's path from its own plan — the window names
 * no file — refuses unless it has given up on its own engine, keeps a lock whose process is still
 * running, and removes only a lock it read unchanged twice. Answers the status AFTER the restart
 * has begun; a refusal is read by {@link unlockRefusal}.
 */
export async function engineUnlockRetry(): Promise<EngineStatus> {
  return (await withDeadline(THE_APP, () => shell().invoke(UNLOCK_COMMAND))) as EngineStatus;
}

/** Why an unlock press was refused, as the card words it. Only `held` may name another copy. */
export type UnlockRefusal = "held" | "noEngine" | "noAnswer" | "other";

/** The words the shell leads two refusals with: `UNLOCK_HELD` and `UNLOCK_NO_ENGINE` in `engine.rs`. */
export const UNLOCK_HELD = "held: ";
export const UNLOCK_NO_ENGINE = "no-engine: ";

/**
 * The class of a refused unlock press: the lock's process still running, no engine to start (an
 * inert plan), a call the deadline gave up on, or anything else, which the card words generically.
 */
export function unlockRefusal(err: unknown): UnlockRefusal {
  if (err instanceof Error && err.name === "BridgeDeadlineError") return "noAnswer";
  const said = typeof err === "string" ? err : err instanceof Error ? err.message : "";
  if (said.startsWith(UNLOCK_HELD)) return "held";
  if (said.startsWith(UNLOCK_NO_ENGINE)) return "noEngine";
  return "other";
}

/**
 * The failure card's press for a store the engine could not open: the shell moves the store
 * aside (kept) and starts the engine, which makes a new one. Pressed, never aimed — the shell
 * resolves the directory and refuses unless it has already given up on the engine.
 */
export async function engineStartOver(): Promise<EngineStatus> {
  return (await withDeadline(THE_APP, () => shell().invoke(START_OVER_COMMAND))) as EngineStatus;
}

/**
 * The failed-engine card's press for every other class: start an engine the shell has given up
 * on again, removing nothing — the lock and the store keep their own presses, because removing
 * either is a judgement the person makes on its own card. Refused unless the shell has given up.
 */
export async function engineRetry(): Promise<EngineStatus> {
  return (await withDeadline(THE_APP, () => shell().invoke(RETRY_COMMAND))) as EngineStatus;
}

/**
 * How long the window waits for the engine's `DELETE /cloud/session` — a sign-out, or an undone
 * pairing — which spends at most the engine's one deadline (`SIGN_OUT_AT_HOST_MS`, pinned below
 * this by `pairing-undo-deadline.test.ts`) before it answers.
 */
export const AT_HOST_WAIT_MS = 8_000;

/** The door a sign-out was pressed on, as the window read it at the press. */
export interface SignOutPress {
  status: EngineStatus;
  /**
   * The window's reading of the hosted session (`doors.ts` `HostedSession`, spelled here because this
   * module may import nothing that reaches the build-time platform flag). An unread session may still be live.
   */
  session: "live" | "out" | "unknown";
}

/** What a sign-out left: the shell's status, and the press's door when its server did not confirm. */
export interface SignedOut {
  status: EngineStatus;
  /** Null when the server ended the session or nothing was held. Held by the window, never written. */
  stillListedFrom: EngineStatus | null;
  /** The window's changes still waiting on this computer for that account, and whose; null for none. */
  waiting: { count: number; who: string } | null;
}

/** Whose changes wait: the paired computer on a paired door, else the account's own address. */
export function waitingFor(door: EngineStatus): string | null {
  return door.flavor === "desktop-host" ? hostLabelOf(door.cloudUrl) : door.address ?? hostLabelOf(door.cloudUrl);
}

/**
 * Sign out of this install: end the hosted session, clear the sealed credential, stop the engine
 * and forget the door. A press on a Cloud door holding a session asks the engine first, because the
 * shell's own request drops its answer about the server; that answer, or none, never refuses the
 * press. A pending switch is left to the shell's refusal. What stays: the mirror (frozen, see
 * {@link engineConfigure}), this install's key for the next account's credential, and the window's
 * changes still waiting for this account, which the answer counts (`waiting`).
 */
export async function engineLogout(press: SignOutPress | null = null, expectedLocalDoor?: number): Promise<SignedOut> {
  return alone("signing out", async () => {
    forgetStartList();
    let stillListedFrom: EngineStatus | null = null;
    let waiting: SignedOut["waiting"] = null;
    if (press !== null && endsAtServer(press)) {
      stillListedFrom = press.status;
      try {
        const res = await bridgeFetch("/cloud/session", {
          method: "DELETE",
          signal: AbortSignal.timeout(AT_HOST_WAIT_MS),
        });
        const said = (await res.json().catch(() => null)) as { revokedAtHost?: unknown; queued?: unknown } | null;
        if (res.ok && said !== null && said.revokedAtHost !== false) stillListedFrom = null;
        const who = waitingFor(press.status);
        if (res.ok && typeof said?.queued === "number" && said.queued > 0 && who !== null) {
          waiting = { count: said.queued, who };
        }
      } catch {
        /* Not asked in time: said as not confirmed. The shell's sign-out below runs either way. */
      }
    }
    const status = (expectedLocalDoor === undefined
      ? await shell().invoke(LOGOUT_COMMAND)
      : await shell().invoke(LOGOUT_COMMAND, { expectedLocalDoor })) as EngineStatus;
    return { status, stillListedFrom, waiting };
  });
}

/** A Cloud door holding a session, with no switch or pending door the shell would refuse over. */
function endsAtServer(press: SignOutPress): boolean {
  const door = press.status;
  return door.mode === "cloud" && press.session !== "out"
    && door.switchPending !== true && door.identityPending !== true;
}

/**
 * The client engine's adapter, wired to the bridge. `baseUrl` is empty, so every path stays
 * root-relative (`/sync`, `/messages/…`) — what the shell's request encoder expects, and what
 * keeps the engine's own base URL a fact the page does not need to know (nothing here reads
 * `EngineStatus.baseUrl`). The class is the REAL one: in the preview build `vite.config.ts`
 * aliases the module to a stub whose constructor throws, and nothing in the preview calls
 * this — a preview reaching for the Cloud protocol fails loudly instead of opening a socket.
 */
export function createEngineAdapter(options: EngineAdapterOptions = {}): HttpAdapter {
  const stage = options.stageAttachments === true;
  return new HttpAdapter({
    baseUrl: "", fetch: bridgeFetch,
    syncFailureSink: reportWindowSyncFailure, searchPhasesSink: reportWindowSearchPhases,
    sendEchoLater: true,
    copyEchoLater: true,
    // /hello reaches the server that sends: the local engine, or Cloud through the relay.
    forwardPartsCheck: true,
    // Send later with files where /hello says the door keeps them: the local engine, or a server naming its days.
    scheduleFilesCheck: true,
    ...(stage ? { stageAttachments: true } : {}),
  });
}

/** The reminder view reads settings under the native session it was opened with. */
export function readDesktopCalendarSettings(session: number) {
  return new HttpAdapter({
    baseUrl: "",
    fetch: (url, init) => bridgeFetch(url, { ...init, expectedCalendarSession: session }),
  }).calendarSettings();
}

/** Calendar setup uses the same native session binding as the calendar's event writes. */
export function desktopCalendarSetup(session: number): CalendarSetupTransport {
  const adapter = new HttpAdapter({
    baseUrl: "",
    fetch: (url, init) => requestOverBridge(url, init, session),
  });
  return { ...adapter.calendarSetupTransport(), saveCalendarSettings: (body) => adapter.patchCalendarSettings(body) };
}

/** Bind the shared calendar write client to the native account session that opened it. */
export function desktopCalendarWrites(session: number, onWritten: () => void): CalendarWriteTransport {
  return new HttpAdapter({
    baseUrl: "",
    fetch: async (url, init) => {
      const answer = await requestOverBridge(url, init, session);
      if (answer.ok) onWritten();
      return answer;
    },
  });
}

/** How this window's engine is wired for the door it serves. */
export interface EngineAdapterOptions {
  /**
   * The HOSTED door only (`stagesAttachments` in `desktop-send-surface.ts`): a send too large for
   * one request mints an upload ticket per file, and the local engine — which keeps the signed
   * grant and hands this window a root-relative upload path — PUTs the bytes to storage.
   */
  stageAttachments?: boolean;
}

/**
 * WHERE THE LOCAL ENGINE TAKES A STAGED FILE'S BYTES — the path the engine writes into the
 * ticket it relays (`apps/sidecar/src/cloud-staged-upload.ts`, the same literal, pinned by test).
 */
export const STAGED_UPLOAD_PATH_PREFIX = "/cloud/staged-upload/";

/**
 * One file's upload is a whole file over the person's uplink, so a request to
 * {@link STAGED_UPLOAD_PATH_PREFIX} gets the engine's own upload bound and a margin rather than the
 * minute every other request has. Decided in {@link bridgeFetch}, by the path the engine minted.
 */
export const STAGED_UPLOAD_DEADLINE_MS = 5 * 60_000 + 15_000;

/**
 * A send, and Send later with its files, which carry the attachments inline on every door but the
 * hosted one: the upload bound too.
 */
const INLINE_SEND_PATH = /^\/drafts\/[^/?#]+\/(?:send|schedule-with-files)(?:[?#]|$)/;

/** One attachment's bytes, `GET /attachments/<id>`: what a PDF's preview reads, as a browser does. */
const ATTACHMENT_BYTES_PATH = /^\/attachments\/[^/?#]+$/;

/**
 * A whole file over the person's mail link, so the bytes route gets the engine's own bound on that
 * read (one IMAP read, 180 s) and a minute for the slot, the dial and the login before it, rather
 * than the minute: a large PDF on a slow link saved, through the shell with no window deadline, and
 * its preview gave up at 60 s. Decided in {@link bridgeFetch}; every other request keeps the minute.
 */
export const ATTACHMENT_BYTES_DEADLINE_MS = 3 * 60_000 + 60_000;

/** The local engine's door for one Search's timings — see {@link reportWindowSearchPhases}. */
export const WINDOW_SEARCH_PHASES_PATH = "/local/window/search-phases";

/** One Search's timings to the engine's log (`window_search_phases`); a refusal is dropped. */
export async function reportWindowSearchPhases(record: WindowSearchPhases): Promise<void> {
  await bridgeFetch(WINDOW_SEARCH_PHASES_PATH, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(record),
  });
}

/** The local engine's door for a window's failed pull — see {@link reportWindowSyncFailure}. */
export const WINDOW_SYNC_FAILED_PATH = "/local/window/sync-failed";

/**
 * Carry the window's own pull failure to the engine, whose log is the one a support read or a
 * guest cell can see. The record is closed and content-free (`@ohmail/client-engine`'s
 * `WindowSyncFailure`); the shell adds the launch bearer as it does for every bridge request.
 * A refused or failed report is dropped here: the retry is the scheduler's, the log a courtesy.
 */
export async function reportWindowSyncFailure(record: WindowSyncFailure): Promise<void> {
  await bridgeFetch(WINDOW_SYNC_FAILED_PATH, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(record),
  });
}

/**
 * The client engine this window runs on — the same `OhmailEngine` the hosted client builds, over
 * the bridge, not a socket. `DESKTOP_WINDOW`, never the `full` default that kept every message and
 * body in the renderer (a core and ~1.5 GB on a large mailbox): the engine's on-disk store holds
 * the whole mailbox (`OhmailEngine.listOlder`, local `/search`). The mirror is rebuilt each launch
 * from a same-machine pipe; only the outbox goes to disk (`window-outbox-store.ts`), so a change
 * made while the server is out of reach is replayed at the next launch. The bootstrap takes
 * `GET /sync/snapshot`, answered from the database the deltas come from, so its `asOfSeq` cursor
 * matches the next `/sync` and a cold start paints newest-first.
 */
export function createLocalEngine(
  scope: string, options: EngineAdapterOptions = {}, window?: "primary" | "companion", document?: number,
): OhmailEngine {
  const ask = (action: "claim" | "release" | "owners", name?: string) =>
    invokeShell("window_outbox_lock", { scope, action, name, document });
  const owners = async () => new Set(await ask("owners") as string[]);
  const lock = async <T>(name: string, run: () => Promise<T>): Promise<T> => {
    await ask("claim", name);
    try {
      return await run();
    } finally {
      await ask("release", name).catch(() => { /* the shell also releases locks when the document ends */ });
    }
  };
  /**
   * `eagerBodies: true` — the desktop window opts in to the eager recent-window hydration
   * (ruling 2026-08-21). The bodies live in the sidecar's store on this same machine, so the
   * pass costs local IPC rather than network; what it buys is that every recent message's body
   * is already in the window's in-memory mirror before anyone opens it — the same "open is
   * instant" the hosted client gets, without even a loopback round trip at the moment of intent.
   */
  return new OhmailEngine({
    adapter: createEngineAdapter(options),
    ...(window && { locks: {
      request: (name, _options, run) => lock(name, () => run({ name })),
      query: async () => ({ held: [...await owners()].map((name) => ({ name })) }),
    } }),
    store: new WindowOutboxStore({
      scope, write: bridgeFetch, read: retryingBridgeFetch, restore: window !== "companion",
      ...(window && { shared: { lock: (run) => lock("write", run), owners } }),
    }),
    storePolicy: DESKTOP_WINDOW,
    eagerBodies: true,
    // Paired to an account, the sidecar's hop to it drops an idle connection after 4 s: the first
    // key of a search warms it while the debounce runs.
    warmSearch: true,
    // A changed question's queued count is dropped by the engine (`search-lanes.ts`), not waited out.
    searchSupersede: true,
    // A server without the Cancel route (the hosted one, in Cloud mode), said once per send.
    onWithdrawUnsupported: () => console.warn("ohmail: send_withdraw_unsupported — this server has no Cancel route"),
    // Embedded pictures by their object URL: the mail frame loads them by reference, where a
    // `data:` copy cost the renderer about 1 GB opening twelve pictures of 16 MiB.
    inlineImageUrls: "object",
  });
}

/**
 * Connect the bridge at boot: ask the shell what the engine is doing, and build the adapter.
 *
 * Both halves are the check. The status call proves the window can reach the shell at all; building
 * the adapter proves this build compiled the real client rather than the preview's stub, because
 * the stub's constructor throws.
 */
export async function connectLocalEngine(): Promise<EngineStatus> {
  const status = await engineStatus();
  createEngineAdapter();
  return status;
}
