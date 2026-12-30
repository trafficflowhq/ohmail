/**
 * THE SHELL'S HTTP DOOR: the one way a request the page names reaches a server, and every check
 * on the way, in this order. Nothing is sent unless every check passed, and nothing the page sends
 * can name a host: native composes the base, stamps the bearer last, and reads the answer back
 * through an allow-list.
 *
 *  1. Scope. The request's scope must be the live session's; a request queued under another
 *     profile is refused, so a send queued under A is never stamped with B's bearer.
 *  2. Not ready, no dial: the launch and the session's account binding must stand.
 *  3. The path in its one spelling (no `//`, no trailing `/`, no `/api` the base already names),
 *     through the relay's own allow-list (`relay-routes.ts`, held equal to it), minus the routes
 *     only native may call. Deny by default.
 *  4. Headers in by allow-list; `authorization`, `cookie` and every other credential are dropped.
 *  5. Bounds: a body and a number in flight, refused past them.
 *  6. The same live session must still hold an account binding. Reject foreign account answers.
 *     Headers out by allow-list.
 *
 * One path is this door's own: a large file of a letter, whose upload native carries (`staged-uploads.ts`). It passes
 * the same checks and only a Cloud mail session has it.
 */
import { pairLink, type ShellSession } from "../net/pairing";
import type { Body, Headers, PairGrant, PhoneAccountRequest, Refused, Requests } from "./bridge-kinds";
import { RELAY_ROUTES } from "./relay-routes";
import { StagedUploads, stagedTicketOf, type PlainFetch } from "./staged-uploads";

type HttpAsk = Requests["http"]["ask"];
type HttpAnswer = Requests["http"]["answer"];

/**
 * The routes only the native side calls: the session's end, the pairing ceremony, the wake registration, and the two
 * second-factor steps that answer session tokens in their body to a session that is still enrolling. The page's
 * session is a pairing's full one and never enrolling, but a route that hands out session tokens has no place at the
 * page's door in any state. The billing mints hand a one-use sign-in link straight to the system browser.
 */
export const NATIVE_ONLY = [
  "POST /auth/logout", "GET /pair", "POST /pair", "DELETE /pair/:id",
  "GET /push/vapid-key", "POST /push/subscriptions", "DELETE /push/subscriptions/:id",
  "POST /auth/2fa/totp/activate", "POST /auth/2fa/webauthn/register/verify",
  "POST /account/manage-link", "POST /account/manage-link/change",
] as const;

/** Keep the engine's existing retry code for the two feed reads. */
const DRAIN_PATHS = new Set(["/sync", "/sync/snapshot", "/calendar/sync", "/calendar/sync/snapshot"]);

/** Calendar and shared account doors used by the calendar page. */
const CALENDAR_PAGE_ROUTES = [
  "GET /calendar/sync", "GET /calendar/sync/snapshot", "GET /calendar/settings", "PATCH /calendar/settings",
  "GET /calendar/setup", "POST /calendar/connections", "DELETE /calendar/connections/:id",
  "POST /calendar/connections/:id/check", "POST /calendar/connections/:id/sign-in", "PATCH /calendar/calendars/:id",
  "POST /calendar/writes", "POST /calendar/writes/:id/retry", "DELETE /calendar/writes/:id",
  "POST /calendar/proposals", "POST /calendar/places/suggest", "POST /calendar/oauth/google/start", "POST /calendar/oauth/google/complete",
  "POST /calendar/oauth/microsoft/start", "POST /calendar/oauth/microsoft/complete",
  "GET /auth/session", "POST /auth/step-up/totp", "POST /auth/step-up/recovery-code",
  "GET /devices", "DELETE /devices/:id", "POST /devices/revoke-web-sessions",
] as const;

/** Header names the page may set. `x-ohmail-*` too, but never the two native stamps. */
const HEADERS_IN = new Set(["content-type", "accept", "idempotency-key", "if-none-match", "if-match"]);
const NATIVE_STAMPS = new Set(["x-ohmail-client", "x-ohmail-accepts"]);
const HEADERS_OUT = new Set(["content-type", "retry-after", "x-sync-seq", "x-ohmail-account", "content-disposition"]);

/** The route that mints an upload ticket for one large file of a letter. */
const STAGING_MINT = "/attachments/staging";

/** The largest body either way, and the most requests in flight at once. */
export const BODY_MAX = 32 * 1024 * 1024;
export const IN_FLIGHT_MAX = 16;

export interface HttpDoorDeps {
  readonly calendarOnly?: boolean;
  /** The live shell session and its scope, or null while none is entered. */
  readonly live: () => { readonly session: ShellSession; readonly scope: string } | null;
  /** The launch order (pins, install generation, owed wipes) has finished. */
  readonly ready: () => boolean;
  /** The transport of a file's upload to a named address: it adds nothing and refuses a redirect. Absent, no uploads. */
  readonly upload?: PlainFetch;
  /** Counts, by what was refused: numbers only. */
  readonly count?: (what: string) => void;
}

/**
 * A parameter's value is one segment and only one: never a step (`.`, `..`) and never a spelling a URL parser or
 * the server would decode into a step or a separator, so a listed pattern cannot reach a path the list does not hold.
 */
const paramSegment = (seg: string | undefined): boolean =>
  seg !== undefined && seg !== "" && seg !== "." && seg !== ".." && !seg.includes("\\") && !/%(2e|2f|5c)/i.test(seg);

function matches(spec: string, method: string, path: string): boolean {
  const [m, pattern] = spec.split(" ") as [string, string];
  if (m !== method) return false;
  const want = pattern.split("/");
  const got = path.split("/");
  return want.length === got.length && want.every((seg, i) => (seg.startsWith(":") ? paramSegment(got[i]) : seg === got[i]));
}

const answerOf = (status: number, code: string): HttpAnswer => ({
  status,
  headers: [["content-type", "application/json"]],
  body: { as: "text", text: JSON.stringify({ error: { code } }) },
});

const ACCOUNT_NATIVE_ROUTES = [
  "GET /pair", "POST /pair", "DELETE /pair/:id", "POST /auth/2fa/totp/activate",
] as const;
const ACCOUNT_REFUSALS = new Set(["step_up_required", "account_locked", "sign_in_slowed", "credential_refused"]);

type AccountResult = Requests["phone.account"]["answer"] | { refused: Refused };
type PairListRow = { id: string; grant: PairGrant; label: string; createdAt: string; expiresAt: string; status: string };

function pairRow(value: unknown): value is PairListRow {
  if (typeof value !== "object" || value === null) return false;
  const row = value as Partial<PairListRow>;
  return typeof row.id === "string" && (row.grant === "device-pair" || row.grant === "invite") &&
    typeof row.label === "string" && typeof row.createdAt === "string" && typeof row.expiresAt === "string" &&
    typeof row.status === "string";
}

function jsonResult(value: object): AccountResult {
  return { result: { status: 200, headers: [["content-type", "application/json"]], body: { as: "text", text: JSON.stringify(value) } } };
}

function jsonOf(answer: HttpAnswer): Record<string, unknown> | null {
  if (answer.body?.as !== "text") return null;
  try {
    const data: unknown = JSON.parse(answer.body.text);
    return typeof data === "object" && data !== null ? data as Record<string, unknown> : null;
  } catch {
    return null;
  }
}

function bodyOf(b: Body | null): string | Uint8Array | undefined {
  if (b === null) return undefined;
  if (b.as === "text") return b.text;
  // A loop, not `Uint8Array.from`: a photo is fifteen million letters, and one call for each holds the app up.
  const text = atob(b.b64);
  const bytes = new Uint8Array(text.length);
  for (let i = 0; i < text.length; i += 1) bytes[i] = text.charCodeAt(i);
  return bytes;
}

const TEXTUAL = /^(text\/|application\/(json|problem\+json|x-www-form-urlencoded|javascript)|message\/)/i;
const JSON_TYPE = /^application\/(?:json|[^;\s]+\+json)(?:\s*;|$)/i;

async function answerBody(res: Response, opaque?: (bytes: Uint8Array) => void): Promise<Body | null> {
  const type = res.headers.get("content-type") ?? "";
  const bytes = new Uint8Array(await res.arrayBuffer());
  if (bytes.length > BODY_MAX) throw new RangeError("answer too large");
  if (opaque !== undefined) {
    // A file's own bytes, never read as text: hand the buffer over as the server sent it.
    opaque(bytes);
    return null;
  }
  if (bytes.length === 0) return null;
  if (TEXTUAL.test(type) || JSON_TYPE.test(type)) return { as: "text", text: new TextDecoder().decode(bytes) };
  let bin = "";
  for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return { as: "b64", b64: btoa(bin) };
}

/** Split a `Content-Disposition` at the semicolons that sit outside double quotes; a name may itself hold a semicolon. */
function dispositionParts(disposition: string): string[] {
  const parts: string[] = [];
  let part = "";
  let quoted = false;
  for (let i = 0; i < disposition.length; i += 1) {
    const ch = disposition[i];
    if (quoted) {
      // Inside a quoted section a backslash escapes the next character, so it never ends the section.
      if (ch === "\\" && i + 1 < disposition.length) {
        part += ch + disposition[i + 1];
        i += 1;
      } else {
        if (ch === '"') quoted = false;
        part += ch;
      }
    } else if (ch === '"') {
      quoted = true;
      part += ch;
    } else if (ch === ";") {
      parts.push(part);
      part = "";
    } else {
      part += ch;
    }
  }
  parts.push(part);
  return parts;
}

/** The words inside a quoted parameter value, with escapes resolved; null when the value is not quoted. */
function unquote(value: string): string | null {
  if (value.length < 2 || value[0] !== '"' || value[value.length - 1] !== '"') return null;
  let out = "";
  for (let i = 1; i < value.length - 1; i += 1) {
    const ch = value[i];
    if (ch === "\\" && i + 1 < value.length - 1) {
      out += value[i + 1];
      i += 1;
    } else {
      out += ch;
    }
  }
  return out;
}

/** The name a `Content-Disposition` gives a file: the first decodable `filename*`, else the quoted `filename`; null without one. */
function nameIn(disposition: string | undefined): string | null {
  if (disposition === undefined) return null;
  let extended: string | null = null;
  let quoted: string | null = null;
  for (const raw of dispositionParts(disposition)) {
    const part = raw.trim();
    const eq = part.indexOf("=");
    if (eq === -1) continue;
    const name = part.slice(0, eq).trim().toLowerCase();
    const value = part.slice(eq + 1).trim();
    if (name === "filename*" && extended === null) {
      const m = /^UTF-8''(.*)$/i.exec(value);
      if (m !== null) {
        try {
          extended = decodeURIComponent(m[1]);
        } catch {
          /* A malformed escape: the plain spelling, if any. */
        }
      }
    } else if (name === "filename" && quoted === null) {
      quoted = unquote(value);
    }
  }
  return extended ?? quoted;
}

function namesAnotherAccount(text: string, account: string): boolean {
  let parsed: unknown;
  try { parsed = JSON.parse(text); } catch { return false; }
  const pending = [parsed];
  while (pending.length > 0) {
    const entry = pending.pop();
    if (entry === null || typeof entry !== "object") continue;
    for (const [key, value] of Object.entries(entry)) {
      if (key === "accountId" && typeof value === "string" && value !== account) return true;
      if (value !== null && typeof value === "object") pending.push(value);
    }
  }
  return false;
}

export class HttpDoor {
  private inFlight = 0;
  /** The uploads of the session that stands: another session begins with none. */
  private uploads: { readonly session: ShellSession; readonly staged: StagedUploads } | null = null;

  constructor(private readonly deps: HttpDoorDeps) {}

  /** Large files leave the phone for the Cloud alone, for its mail page alone. */
  private uploadsOf(session: ShellSession): StagedUploads | null {
    if (this.deps.upload === undefined || this.deps.calendarOnly || session.standalone || session.profile.flavor !== "managed") return null;
    if (this.uploads?.session !== session) this.uploads = { session, staged: new StagedUploads(this.deps.upload) };
    return this.uploads.staged;
  }

  /** Account management exposes only pairing metadata, a new one-use link, or a status. */
  async account(ask: Exclude<PhoneAccountRequest, { do: "deletePage" | "settingsPage" }>, signal: AbortSignal): Promise<AccountResult> {
    const live = this.deps.live();
    if (signal.aborted || live === null || live.scope !== ask.scope) return { refused: "foreignScope" };
    const { session } = live;
    const { profile } = session;
    if (this.deps.calendarOnly || session.standalone || (profile.flavor !== "managed" && profile.flavor !== "selfhost")) {
      return { result: answerOf(403, "not_relayed") };
    }
    if ("grant" in ask && ask.grant === "invite" && profile.flavor !== "selfhost") {
      return { result: answerOf(403, "not_relayed") };
    }
    const call = (path: string, method: HttpAsk["method"], body?: object) =>
      this.relay({ scope: ask.scope, path, method, headers: body ? [["content-type", "application/json"]] : [],
        body: body ? { as: "text", text: JSON.stringify(body) } : null }, signal, session);
    const failure = (result: HttpAnswer): AccountResult => {
      const data = jsonOf(result)?.error as { code?: unknown } | undefined;
      return { result: answerOf(result.status, typeof data?.code === "string" && ACCOUNT_REFUSALS.has(data.code) ? data.code : "refused") };
    };
    const done: AccountResult = { result: { status: 204, headers: [], body: null } };

    if (ask.do === "activate") {
      if (!/^\d{6}$/.test(ask.code)) return { result: answerOf(400, "malformed") };
      const result = await call("/auth/2fa/totp/activate", "POST", { code: ask.code });
      if ("refused" in result) return result;
      return result.status >= 200 && result.status < 300 ? done : failure(result);
    }
    if (ask.do === "mint") {
      const result = await call("/pair", "POST", { grant: ask.grant, ...(ask.name ? { label: ask.name } : {}) });
      if ("refused" in result) return result;
      if (result.status >= 300) return failure(result);
      const data = jsonOf(result);
      if (!data || typeof data.id !== "string" || typeof data.label !== "string" ||
        typeof data.expiresAt !== "string" || data.grant !== ask.grant ||
        typeof data.token !== "string" || !/^[A-Za-z0-9_-]{1,512}$/.test(data.token)) {
        return { result: answerOf(502, "unreadable") };
      }
      const link = ask.grant === "invite"
        ? new URL(`/join/invite#${data.token}`, profile.origin).href
        : pairLink(profile.origin, data.token, profile.pin ?? null);
      return jsonResult({ id: data.id, label: data.label, expiresAt: data.expiresAt, link });
    }

    const result = await call("/pair", "GET");
    if ("refused" in result) return result;
    if (result.status >= 300) return failure(result);
    const data = jsonOf(result);
    if (!Array.isArray(data?.items)) return { result: answerOf(502, "unreadable") };
    const items = data.items.filter(pairRow).filter((row) => row.grant === "device-pair" || profile.flavor === "selfhost");
    if (ask.do === "revoke") {
      if (!/^[A-Za-z0-9_-]{1,128}$/.test(ask.pairId)) return { result: answerOf(400, "malformed") };
      if (!items.some((row) => row.grant === ask.grant && row.id === ask.pairId && row.status === "live")) return done;
      const removed = await call(`/pair/${ask.pairId}`, "DELETE");
      if ("refused" in removed) return removed;
      return removed.status < 300 || removed.status === 404 ? done : failure(removed);
    }
    return jsonResult({ items: items.map(({ id, grant, label, status, createdAt, expiresAt }) =>
      ({ id, grant, label, status, createdAt, expiresAt })) });
  }

  /** One request the page asked for. `signal` is the page's cancel. Resolves with what the page reads. */
  async request(ask: HttpAsk, signal: AbortSignal): Promise<HttpAnswer | { refused: "foreignScope" | "tooMany" | "tooLarge" }> {
    return this.relay(ask, signal);
  }

  /**
   * A letter's file for native's own use (saving it where the person picks): `GET /attachments/:id` under the live
   * scope, the account binding and the route list, its bytes handed back exactly as the server sent them. Never read as
   * text and never read for an account's name: a file's contents are the sender's, whatever type they are said to be.
   */
  async file(
    scope: string, attachmentId: string, signal: AbortSignal,
  ): Promise<
    | { readonly refused: string }
    | {
      readonly status: number; readonly type: string | null; readonly name: string | null; readonly bytes: Uint8Array;
      /** When the server wants the next ask, in its own header's words. */
      readonly retryAfter?: string | undefined;
    }
  > {
    let bytes: Uint8Array = new Uint8Array(0);
    const got = await this.relay({
      scope, method: "GET", path: `/attachments/${encodeURIComponent(attachmentId)}`, headers: [], body: null,
    }, signal, undefined, (value) => { bytes = value; });
    if ("refused" in got) return { refused: got.refused };
    const header = (wanted: string): string | undefined => got.headers.find(([name]) => name === wanted)?.[1];
    return {
      status: got.status, type: header("content-type") ?? null, name: nameIn(header("content-disposition")),
      retryAfter: header("retry-after"), bytes,
    };
  }

  /**
   * Whether the page of `scope` stands over the live session with its account bound: the question every request here
   * asks, for what native keeps of an answer (`file-hold.ts`) and gives out later.
   */
  async stands(scope: string): Promise<boolean> {
    const live = this.deps.live();
    if (live === null || live.scope !== scope || !this.deps.ready()) return false;
    const account = await this.accountOf(live.session);
    return account !== null && this.holds(live, account);
  }

  /** The session's bound account, a check that runs or is owed waited for; null where it is not this pairing's. */
  private async accountOf(session: ShellSession): Promise<string | null> {
    const account = session.boundAccount() ?? await session.rebind?.() ?? null;
    return account === session.profile.accountId ? account : null;
  }

  private holds(live: { readonly session: ShellSession; readonly scope: string }, account: string): boolean {
    const now = this.deps.live();
    return now?.session === live.session && now.scope === live.scope && live.session.boundAccount() === account;
  }

  private async relay(
    ask: HttpAsk, signal: AbortSignal, accountSession?: ShellSession, opaque?: (bytes: Uint8Array) => void,
  ): ReturnType<HttpDoor["request"]> {
    const count = this.deps.count ?? (() => {});
    const live = this.deps.live();
    if (live === null || ask.scope !== live.scope || (accountSession && live.session !== accountSession)) {
      count("foreignScope");
      return { refused: "foreignScope" };
    }
    if (!this.deps.ready()) return answerOf(503, "not_ready");
    const [path, query = ""] = splitQuery(ask.path);
    const method = ask.method;
    const uploads = accountSession ? null : this.uploadsOf(live.session);
    const mints = method === "POST" && path === STAGING_MINT;
    const ticket = uploads === null || query !== "" ? null : stagedTicketOf(method, path);
    if (!oneSpelling(path) || (ticket === null && !RELAY_ROUTES.some((spec) => matches(spec, method, path)))
      || (mints && uploads === null)
      || (this.deps.calendarOnly && !accountSession && !CALENDAR_PAGE_ROUTES.some((spec) => matches(spec, method, path)))
      || (NATIVE_ONLY.some((spec) => matches(spec, method, path)) &&
        (!accountSession || !ACCOUNT_NATIVE_ROUTES.some((spec) => matches(spec, method, path))))) {
      count("notRelayed");
      return answerOf(403, "not_relayed");
    }
    // The account is checked before the page reads under it, at the start and after a renewal: a read or a change that
    // meets that check waits for it.
    const account = await this.accountOf(live.session);
    if (account === null) {
      return answerOf(503, DRAIN_PATHS.has(path) ? "sync_held_pre_identity" : "account_held_pre_identity");
    }
    const stillHere = () => !signal.aborted && this.holds(live, account);
    if (!stillHere()) return { refused: "foreignScope" };
    const sent = bodyOf(ask.body);
    if (sent !== undefined && (typeof sent === "string" ? sent.length : sent.byteLength) > BODY_MAX) {
      return { refused: "tooLarge" };
    }
    if (this.inFlight >= IN_FLIGHT_MAX) return { refused: "tooMany" };
    const headers: Record<string, string> = {};
    for (const [name, value] of ask.headers) {
      const n = name.toLowerCase();
      if (HEADERS_IN.has(n) || (n.startsWith("x-ohmail-") && !NATIVE_STAMPS.has(n))) headers[n] = value;
    }
    if (this.deps.calendarOnly) headers["x-ohmail-calendar-only"] = "1";
    this.inFlight += 1;
    try {
      if (uploads !== null && ticket !== null) {
        const put = await uploads.put(ticket, sent as BodyInit | undefined, signal);
        return stillHere() ? put : { refused: "foreignScope" };
      }
      const send = () => live.session.send(`${path}${query}`, {
        method, headers, body: sent as BodyInit | undefined, signal, credentials: "omit",
      } as RequestInit);
      let res = await send();
      // The credential was renewed under this read: once the renewal's account is confirmed, the read is asked again.
      if (!stillHere() && method === "GET" && !signal.aborted && this.deps.live()?.session === live.session &&
        await live.session.rebind?.() === account) {
        res = await send();
      }
      if (!stillHere()) return { refused: "foreignScope" };
      const named = res.headers.get("x-ohmail-account");
      if (named !== null && named !== account) {
        live.session.leave();
        return answerOf(403, "account_mismatch");
      }
      const body = await answerBody(res, opaque);
      if (!stillHere()) return { refused: "foreignScope" };
      if (!opaque && body?.as === "text" && JSON_TYPE.test(res.headers.get("content-type") ?? "") &&
          namesAnotherAccount(body.text, account)) {
        live.session.leave();
        return answerOf(403, "account_mismatch");
      }
      const out: [string, string][] = [];
      res.headers.forEach((value, name) => {
        if (HEADERS_OUT.has(name.toLowerCase())) out.push([name.toLowerCase(), value]);
      });
      if (mints && uploads !== null && res.ok) {
        return { status: res.status, headers: out as Headers, body: { as: "text", text: uploads.keep(body?.as === "text" ? body.text : "") } };
      }
      return { status: res.status, headers: out as Headers, body };
    } catch (fault) {
      if (!stillHere()) return { refused: "foreignScope" };
      throw fault;
    } finally {
      this.inFlight -= 1;
    }
  }
}

/** The path as the routes spell it: no empty segment, no trailing slash, no `/api` the base names. */
function oneSpelling(path: string): boolean {
  if (path === "/") return true;
  if (path.includes("//") || path.endsWith("/")) return false;
  return path !== "/api" && !path.startsWith("/api/");
}

function splitQuery(path: string): [string, string] {
  const at = path.search(/[?#]/);
  if (at < 0) return [path, ""];
  const q = path.slice(at).split("#", 1)[0]!;
  return [path.slice(0, at), q];
}
