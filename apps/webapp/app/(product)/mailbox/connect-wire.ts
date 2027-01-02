"use client";

/**
 * THE WEB'S CONNECT WIRE: the one connect form's calls over the server client. It never rejects: a call answers,
 * and what the server refused is read field by field (`refusalOf`), never handed on whole. It is the one place on
 * the web where a sealed password is opened, as the request's body is written.
 *
 * The provider's sign-in is this file's whole: which ceremonies the server runs, the start, whose ceremony it is,
 * where it lands and what came back. The form says what it was opened for and never names a landing; {@link
 * LANDING_OF} maps it, from a closed table. Cloud-only, like the rest of this folder: it needs `app/api-client`.
 */
import { NO_DETAILS, refusalOf } from "@ohmail/app-logic/mailboxes/connect/refusal";
import { echoes, reveal, type Secret } from "@ohmail/app-logic/mailboxes/connect/secret";
import { mailboxIdOfAnswer } from "@ohmail/app-logic/mailboxes/connect/subject";
import {
  GOOGLE_FAILURES, SIGN_IN_FAILURES, SIGN_IN_REFUSALS, type Answered, type ConnectInput, type ConnectPurposeKind, type Refusal,
  type SignInFailureReason, type SignInProvider, type SignInRefusalReason, type SignInReturn,
} from "@ohmail/app-logic/mailboxes/connect/types";
import { NONE, type ConnectWire, type None, type ProviderSignInWire, type Signal } from "@ohmail/app/host";
import { ApiError, OFFLINE_CODE, mailboxes as mailboxApi, messageOf, type MailboxDTO } from "../../api-client";
import { pauseBeforeAsking } from "../../load-again";
import { SELF_HOST_BUILD } from "../../hello";
import { SessionBusyError } from "../../session-refresh";
import { readMicrosoftApproval, readMicrosoftDoor } from "./microsoft-door";
import {
  oauthOutcome, rememberOAuthLanding, rememberOAuthOwner, standAtMailbox, subscribeOAuthOutcome, takeJoinOAuthOutcome,
  type JoinOAuthOutcome, type OAuthLanding, type OAuthOutcome,
} from "./oauth-return";

/**
 * WHERE A SIGN-IN LANDS, by what the form was opened for. The join returns to the join; everything else to
 * Settings → Mailboxes. The landing `first-run` stays in the return's closed set and stays unstarted, as it was.
 */
export const LANDING_OF: Readonly<Record<ConnectPurposeKind, OAuthLanding>> = Object.freeze({
  join: "join", firstRun: "settings", add: "settings", edit: "settings", reconnect: "settings",
  // A phone's own mailbox is opened on the phone, never here: its row is the shut default.
  standalone: "settings",
});

/** What each landing asks the server to return to. Never read from the address, a parameter or a field. */
export const RETURN_TO: Readonly<Record<OAuthLanding, string>> = Object.freeze({ settings: "/", join: "/join", "first-run": "/" });

/** The one origin a start may leave for, per provider: the provider's own. */
export const PROVIDER_ORIGIN: Readonly<Record<SignInProvider, string>> = Object.freeze({
  microsoft: "https://login.microsoftonline.com",
  google: "https://accounts.google.com",
});

const GATES: ReadonlySet<string> = new Set(["open", "paid_plan", "admin_required", "full"]);

/**
 * Is Google's mailbox sign-in armed here, and who may start a new one? Fails closed, as the Microsoft door: only an
 * explicit yes opens it. A gate this client does not know reads as `full`: shown to nobody new.
 */
async function readGoogleDoor(): Promise<{ redirect: boolean; gate: "open" | "paid_plan" | "admin_required" | "full" }> {
  try {
    const answer = await mailboxApi.googleAvailability();
    const gate = answer.gate === undefined ? "open" : GATES.has(answer.gate) ? answer.gate : "full";
    return { redirect: answer.available === true, gate };
  } catch {
    return { redirect: false, gate: "full" };
  }
}

const NO_ANSWER: Refusal = Object.freeze({ status: 0, code: null, message: "", details: NO_DETAILS });
const WORD = /^[a-z0-9_]{1,48}$/;
const SENTENCE_MAX = 600;

/**
 * What a call threw, as a refusal. A server's answer is read field by field. This client's own refusals (it could
 * not reach the server; this browser now holds another account; another tab holds the session's lock) carry no
 * status and are its own sentences, said as every surface says them. Anything else is no answer, and its text is
 * never taken. `pass`: the password the call carried; a server's sentence that repeats it is not taken, asked whole.
 */
function refusalOfThrown(thrown: unknown, pass?: Secret): Refusal {
  if (thrown instanceof ApiError && thrown.status === 0)
    return { status: 0, code: WORD.test(thrown.code) ? thrown.code : null, message: thrown.message.slice(0, SENTENCE_MAX), details: NO_DETAILS };
  if (thrown instanceof SessionBusyError)
    return { status: 0, code: thrown.code, message: messageOf(thrown).slice(0, SENTENCE_MAX), details: NO_DETAILS };
  return refusalOf(thrown, pass === undefined ? undefined : (text) => echoes(pass, text));
}

async function answered<T>(call: () => Promise<T>, pass?: Secret): Promise<Answered<T>> {
  try {
    return { ok: true, value: await call() };
  } catch (thrown) {
    return { ok: false, refusal: refusalOfThrown(thrown, pass) };
  }
}
const refused: Answered<never> = Object.freeze({ ok: false, refusal: NO_ANSWER });

/** Does any text this value holds, at any depth, repeat what was sent? Asked of each text itself, never of its JSON. */
function holds(value: unknown, repeats: (text: string) => boolean): boolean {
  if (typeof value === "string") return repeats(value);
  return typeof value === "object" && value !== null && Object.values(value).some((inner) => holds(inner, repeats));
}

/**
 * WHAT A LISTENER IS HANDED OF A REFUSED CONNECT: the server's answer as the client read it. Where its sentence or its
 * details repeat the password that was sent, its status and code alone; and of a fault that is no server's answer,
 * nothing: neither may carry what was typed to a page.
 */
function heardOf(thrown: unknown, pass: Secret): unknown {
  if (!(thrown instanceof ApiError)) return null;
  const repeats = (text: string): boolean => echoes(pass, text);
  return repeats(thrown.message) || holds(thrown.details, repeats) ? new ApiError(thrown.status, thrown.code, "") : thrown;
}

/** A listener's own fault is never the connect's answer. */
function told(tell: () => void): void {
  try {
    tell();
  } catch {
    /* the form is answered as the server answered */
  }
}

/** A server of a body with its seal opened, each key where the form put it. */
function opened<S extends { readonly pass?: ConnectInput["imap"]["pass"] }>(server: S): Omit<S, "pass"> & { pass?: string } {
  return server.pass === undefined ? (server as Omit<S, "pass">) : { ...server, pass: reveal(server.pass) };
}

/** Is this where the provider itself signs people in? https, no user part, exactly its origin. */
function isProviders(address: string, provider: SignInProvider): boolean {
  try {
    const url = new URL(address);
    return url.protocol === "https:" && url.username === "" && url.password === "" && url.origin === PROVIDER_ORIGIN[provider];
  } catch {
    return false;
  }
}

const refusalReason = (raw: string): SignInRefusalReason =>
  (SIGN_IN_REFUSALS as readonly string[]).includes(raw) ? (raw as SignInRefusalReason) : "consent_failed";
const failureReason = (raw: string | null): SignInFailureReason | null =>
  raw !== null && ([...SIGN_IN_FAILURES, ...GOOGLE_FAILURES] as readonly string[]).includes(raw) ? (raw as SignInFailureReason) : null;

/** What the page's own return store holds, as the form reads it: reasons narrowed, nothing raw. */
function ofPage(outcome: OAuthOutcome | null): SignInReturn | null {
  if (outcome === null) return null;
  if (outcome.kind === "running") return { kind: "running" };
  const whose = outcome.mailbox === undefined ? {} : { mailbox: outcome.mailbox };
  if (outcome.kind === "connected") return { kind: "connected", created: outcome.created, address: outcome.address, ...whose };
  const google = { ...(outcome.provider === "google" ? { provider: "google" as const } : {}), ...whose };
  if (outcome.kind === "refused") return { kind: "refused", reason: refusalReason(outcome.reason), ...google };
  return {
    kind: "failed", reason: failureReason(outcome.reason ?? null), message: outcome.message.slice(0, SENTENCE_MAX), ...google,
    ...(outcome.calm === true ? { calm: true as const } : {}),
  };
}

/** What the join was handed back: its kind and reason, never an address. A join's sign-in connects a first mailbox. */
function ofJoin(outcome: JoinOAuthOutcome | null): SignInReturn | null {
  if (outcome === null) return null;
  if (outcome.kind === "connected") return { kind: "connected", created: true, address: null };
  const google = outcome.provider === "google" ? { provider: "google" as const } : {};
  if (outcome.kind === "refused") return { kind: "refused", reason: refusalReason(outcome.reason), ...google };
  return { kind: "failed", reason: failureReason(outcome.reason), message: outcome.message?.slice(0, SENTENCE_MAX) ?? null, ...google };
}

/**
 * WHAT A SIGN-IN STARTED EARLIER CAME BACK WITH. On the page it is the return's own store, read as it stands. On
 * the join it is what the return handed back to `/join`, taken once at the first read and then gone from the tab.
 * A read answers the same value until the store changes.
 */
function returnedOf(where: "join" | "page"): Signal<SignInReturn | null> {
  if (where === "join") {
    let taken: { readonly value: SignInReturn | null } | null = null;
    return {
      subscribe: () => () => undefined,
      read: () => (taken ??= { value: ofJoin(takeJoinOAuthOutcome()) }).value,
    };
  }
  let last: OAuthOutcome | null | undefined;
  let value: SignInReturn | null = null;
  return {
    subscribe: subscribeOAuthOutcome,
    read: () => {
      const now = oauthOutcome();
      if (now !== last) {
        last = now;
        value = ofPage(now);
      }
      return value;
    },
  };
}

function signInOf(o: WebConnectWire): ProviderSignInWire {
  return {
    /* Fails closed: an unread or unreadable answer is a shut door, and only an explicit yes opens one. */
    ways: async () => {
      const [door, google] = await Promise.all([readMicrosoftDoor(), readGoogleDoor()]);
      return {
        microsoft: { redirect: door.available === true, device: door.device === true },
        google: { redirect: google.redirect, device: false, gate: google.gate },
      };
    },
    /**
     * One call, then a top-level navigation. Before leaving, whose ceremony this is and where it lands are written
     * down, keyed by the state the server issued; a press retired while the server answered writes nothing and
     * leaves nowhere. It leaves only for the provider's own origin.
     */
    start: ({ provider, purpose, mailboxId, stillWanted }) =>
      answered(async () => {
        const landing = LANDING_OF[purpose];
        const begin = provider === "google" ? mailboxApi.googleStart : mailboxApi.oauthStart;
        const { authorizeUrl, state } = await begin({ ...(mailboxId ? { mailboxId } : {}), returnTo: RETURN_TO[landing] })
          .catch((thrown: unknown) => {
            // The start carries no password: the server's refusal is handed on as it was read.
            told(() => o.heard?.refused(thrown instanceof ApiError ? thrown : null, { resent: false }));
            throw thrown;
          });
        if (!stillWanted()) return "retired" as const;
        if (typeof authorizeUrl !== "string" || typeof state !== "string" || !isProviders(authorizeUrl, provider)) throw NO_ANSWER;
        rememberOAuthOwner(state, o.owner());
        rememberOAuthLanding(landing, state, mailboxId);
        if (mailboxId !== undefined && landing === "settings") standAtMailbox(mailboxId);
        (o.leave ?? ((url: string) => window.location.assign(url)))(authorizeUrl);
        return "leaving" as const;
      }),
    returned: returnedOf(o.returned),
    microsoftApproval: () => readMicrosoftApproval(o.owner() ?? undefined),
    code: o.device ?? NONE,
  };
}

export interface WebConnectWire {
  /** The account a ceremony started here is for, written down before the browser leaves. */
  readonly owner: () => string | null;
  /** Where this wire's form stands: on the join, whose return was handed back to it, or on the app's page. */
  readonly returned: "join" | "page";
  readonly device?: ProviderSignInWire["code"];
  /** How the browser leaves for the provider; the window's own navigation unless said. */
  readonly leave?: (url: string) => void;
  /**
   * FOR A PAGE OF THIS SHELL WITH A CEREMONY OF ITS OWN (the join's wizard): what a connect answered, as the server
   * gave it. The created row, before the form hears of it; and the server's refusal of a connect, or of a provider's
   * sign-in at its start, as this client read it (`null` for a fault that is no server's answer), with whether this
   * same press had been sent before (the form sends a press again once, after the second factor). The form is
   * answered as ever, and nothing of the request is handed on: a refusal that repeats the password is handed as its
   * status and code alone.
   */
  readonly heard?: {
    connected(row: MailboxDTO): void;
    refused(thrown: unknown, press: { readonly resent: boolean }): void;
  };
}

function connectBody(input: ConnectInput): Parameters<typeof mailboxApi.create>[0] {
  return {
    provider: input.provider,
    address: input.address,
    ...(input.displayName !== undefined ? { displayName: input.displayName } : {}),
    imap: { ...opened(input.imap), user: input.imap.user ?? input.address } as Parameters<typeof mailboxApi.create>[0]["imap"],
    ...(input.smtp ? { smtp: opened(input.smtp) } : {}),
  };
}

const pendingConnect = (err: unknown) => err instanceof ApiError && err.code === "idempotency_in_progress";
const unreadConnect = (err: unknown) => err === NO_ANSWER || (err instanceof ApiError &&
  ((err.status === 0 && err.code === OFFLINE_CODE) || (err.status >= 500 && !err.wire.coded)));

async function createWithKey(body: ReturnType<typeof connectBody>, owner: string | null, key: string): Promise<MailboxDTO> {
  for (let retries = 0; ; retries++) {
    try {
      const row = await mailboxApi.create(body, {
        expectedOwner: owner ?? undefined, signal: AbortSignal.timeout(120_000), idempotencyKey: key,
      });
      if (mailboxIdOfAnswer(row?.id) === null) throw NO_ANSWER;
      return row;
    } catch (err) {
      const pending = pendingConnect(err);
      if (retries >= 3 || (!pending && !unreadConnect(err))) throw err;
      await pauseBeforeAsking(pending ? 2_000 : retries * 250);
    }
  }
}

/** This wire tests: its `probe` is a call, and its type says so. */
export function webConnectWire(o: WebConnectWire): ConnectWire & { probe: Exclude<ConnectWire["probe"], None> } {
  /* The presses a connect was refused for, by the body itself: the form re-sends that same value, never a copy. */
  const refusedOnce = new WeakSet<object>();
  // Keep only the latest press and its sealed inputs, in this form's wire.
  let press: { owner: string | null; input: ConnectInput; key: string } | null = null;
  return {
    probe: (input) =>
      answered(async () => {
        const smtp = input.smtp;
        /* What the connect dials, the outgoing server without its password: the service tries the incoming one. */
        const r = await mailboxApi.probe({
          address: input.address,
          imap: opened(input.imap) as Parameters<typeof mailboxApi.probe>[0]["imap"],
          smtp: {
            host: smtp?.host ?? "",
            ...(smtp?.port === undefined ? {} : { port: smtp.port }),
            ...(smtp?.secure === undefined ? {} : { secure: smtp.secure }),
            ...(smtp?.user === undefined ? {} : { user: smtp.user }),
            ...(smtp?.allowInsecure === true ? { allowInsecure: true } : {}),
          },
        });
        return { host: r.host, user: r.user, folders: r.folders, ...(r.sending ? { sending: r.sending } : {}) };
      }, input.imap.pass),
    /* Both modes are the one route on this door: a hosted account has no install to reconfigure. */
    connect: (input, _mode) =>
      answered(async () => {
        const owner = o.owner();
        const body = connectBody(input);
        if (press === null || press.owner !== owner || JSON.stringify(connectBody(press.input)) !== JSON.stringify(body)) {
          press = { owner, input, key: crypto.randomUUID() };
        }
        const sending = press;
        const dto = await createWithKey(body, owner, sending.key).catch((thrown: unknown) => {
          if (press === sending && !unreadConnect(thrown)) press = null;
          if (pendingConnect(thrown)) throw NO_ANSWER;
          if (thrown === NO_ANSWER) throw thrown;
          const resent = refusedOnce.has(input);
          refusedOnce.add(input);
          told(() => o.heard?.refused(heardOf(thrown, input.imap.pass), { resent }));
          throw thrown;
        });
        if (press === sending) press = null;
        const mailboxId = mailboxIdOfAnswer((dto as { id?: unknown } | null)?.id);
        if (mailboxId === null) throw NO_ANSWER;
        /* A server from before the name's field reads "none" as "nobody asked" and may store one: taken off again. The
           mailbox is connected either way, so a refusal here is no refusal of the connect: the form is told the name
           that stands, says it and tries again. */
        const nameLeft =
          input.displayName === null && dto.displayName
            ? await mailboxApi.update(mailboxId, { displayName: null }).then(() => null, () => dto.displayName)
            : null;
        told(() => o.heard?.connected(dto));
        const address = (dto as { address?: unknown }).address;
        return { mailboxId, address: typeof address === "string" ? address : null, ...(nameLeft ? { nameLeft } : {}) };
      }, input.imap.pass),
    edit: async (mailboxId, patch) => {
      // An id that percent-encoding would change reaches no path.
      if (mailboxIdOfAnswer(mailboxId) === null) return refused;
      return answered(async () => {
        await mailboxApi.update(mailboxId, {
          ...(patch.displayName !== undefined ? { displayName: patch.displayName } : {}),
          ...(patch.imap ? { imap: opened(patch.imap) } : {}),
          ...(patch.smtp ? { smtp: opened(patch.smtp) } : {}),
        } as Parameters<typeof mailboxApi.update>[1]);
        return null;
      }, patch.imap?.pass);
    },
    discover: SELF_HOST_BUILD ? NONE : (domain, signal) => mailboxApi.discover({ domain }, signal).catch(() => null),
    signIn: signInOf(o),
    localServerWait: false,
  };
}
