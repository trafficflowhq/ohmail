/**
 * THE STANDALONE DOOR'S FIRST-RUN HOST — every call the setup flow makes, over the local pipe.
 * `useCloudFirstRun` is the twin: the shared stage (`app/shell/FirstRun.tsx`) asks for one
 * object (`FirstRunHost`), so the whole door difference lives here, bound to `bridgeFetch`.
 * `organize`, `forgetMailbox` and `probe` leave the shared table for `/local/…` routes: the
 * shared ones are `stepUp: true` and this door's second-factor stamp is written once at boot —
 * they refuse from five minutes after launch; the per-launch bearer is the authority instead. `connect` is the SHELL'S DOOR, not `POST /mailboxes`: a create here
 * reconfigures the install. `OnboardingAi` keeps four states — a recordable "no" keeps
 * `onboardingPath` from walking a decliner onto the provider form.
 */

import { useCallback, useMemo, useState } from "react";
import type { ReactNode } from "react";

import type {
  FirstRunDecisionCount, FirstRunHost, FirstRunMailboxInput, FirstRunOrganizeIntent, FirstRunOrganizeOutcome,
  FirstRunProbeOk,
} from "@ohmail/app-logic/doors/first-run-host";
import type { OnboardingAi } from "@ohmail/app-logic/doors/onboarding";
import { refusedByLocalServer } from "@ohmail/app-logic/doors/local-server-host";
import { durableSet, type DurableWrite } from "@ohmail/client-engine/durable";
import { bridgeFetch, type EngineStatus } from "./bridge-fetch.js";
import { CONSENT_SETTINGS_PATH } from "./local-consent.js";
import { LOCAL_SERVER_CALL_DEADLINE_MS } from "./local-server-deadline.js";
import type { LocalAiStatus } from "./local-ai.js";
import {
  enterLocalDoor, firstRunDoorFor, localProblem, standingEngine, type LocalDoorFields,
} from "./doors.js";

/**
 * WHERE THIS DOOR SERVES THE PROBE — `/local/…`, a fix rather than tidying. The shared
 * `POST /mailboxes/probe` is `stepUp: true` (its body carries a mailbox password), and on this
 * door the launch session's second-factor stamp is written ONCE at boot, so that flag refuses
 * from five minutes after launch. It was satisfiable only by accident while the connect form
 * was withheld once a mailbox existed; Settings → Add mailbox ends the accident — measured
 * against a real sidecar, the shared route answered `403 step_up_required` at 330 s. The local
 * route runs the SAME `MailboxService.probeConnection` with the same prober and folder count;
 * what differs is the authority: the per-launch bearer, like the other five members here.
 */
export const PROBE_PATH = "/local/mailboxes/probe";

/** The standalone consent route, for the mailbox this run is about. See the header's point 1. */
export function organizePath(mailboxId: string): string {
  return `/local/mailboxes/${mailboxId}/organize`;
}

/** The local removal route. See the header's point 2. */
export function localMailboxPath(mailboxId: string): string {
  return `/local/mailboxes/${mailboxId}`;
}

/** Where this door adds a FURTHER mailbox — see {@link addMailboxBody} and the header's point 3. */
export const LOCAL_MAILBOXES_PATH = "/local/mailboxes";

/**
 * THE CREATE BODY FOR A FURTHER MAILBOX, in the shared service's own vocabulary.
 * `MailboxService.create` serves this route, so the body is `CreateMailboxBody`: provider,
 * address, a transport block per transport, both blocks carrying the password — the service
 * probes each block it is given and stores what answered. The SMTP block must travel: the send
 * adapter reads the mailbox's own `smtp` credential row, and a mailbox created without one
 * would send through the FIRST mailbox's server carrying the SECOND mailbox's password.
 * `port`/`secure` pass through as typed, ABSENT included: the probe walks the standard ladder
 * and stores what it proved. The USERNAME defaults to the address — one rule, three call sites.
 */
export function addMailboxBody(input: FirstRunMailboxInput): Record<string, unknown> {
  const user = (input.imap.user ?? "").trim() || input.address.trim();
  return {
    provider: input.provider,
    address: input.address.trim(),
    ...(input.displayName !== undefined ? { displayName: input.displayName } : {}),
    imap: {
      host: input.imap.host,
      ...(input.imap.port === undefined ? {} : { port: input.imap.port }),
      ...(input.imap.secure === undefined ? {} : { secure: input.imap.secure }),
      user,
      pass: input.imap.pass,
      ...(input.imap.allowInsecure === true ? { allowInsecure: true } : {}),
      ...(input.imap.trustCertificate ? { trustCertificate: input.imap.trustCertificate } : {}),
      /* SENDING IS SETTLED BY A SUCCESSFUL CREATE. The engine's add route retries without the
         submission block when that dial is refused, writing the probe's reason into this key —
         so the create that DOES prove it has to say so positively, or a mailbox re-added after a
         blocked port would carry the old refusal. Absent where no outgoing server is named:
         nothing was tried, so there is nothing to settle. */
      ...(input.smtp?.host ? { smtpUnsettled: "" } : {}),
    },
    ...(input.smtp?.host
      ? {
          smtp: {
            host: input.smtp.host,
            ...(input.smtp.port === undefined ? {} : { port: input.smtp.port }),
            ...(input.smtp.secure === undefined ? {} : { secure: input.smtp.secure }),
            user: (input.smtp.user ?? "").trim() || user,
            pass: input.smtp.pass ?? input.imap.pass,
            ...(input.smtp.allowInsecure === true ? { allowInsecure: true } : {}),
            ...(input.smtp.trustCertificate ? { trustCertificate: input.smtp.trustCertificate } : {}),
          },
        }
      : {}),
  };
}

/**
 * WHERE THIS INSTALL'S ANSWER TO THE AI QUESTION IS KEPT.
 *
 * The window's own storage rather than the engine's store, and that is the honest home for it:
 * the engine records what MODEL is configured (`ai-provider.ts`), which is a different fact. "I
 * was asked and I said no" is not a model setting — writing it as one would mean inventing a
 * provider state that means "declined", and every reader of `/local/ai` would then have to know
 * about a state that is about a dialog rather than about a model.
 */
const AI_ANSWER_KEY = "ohmail.first-run.ai";

/** What the person answered, or `null` when nobody has been asked on this install. */
function readAiAnswer(): boolean | null {
  try {
    const raw = globalThis.localStorage?.getItem(AI_ANSWER_KEY);
    return raw === "yes" ? true : raw === "no" ? false : null;
  } catch {
    /* A window with storage denied answers "nobody has been asked", which is the safe
       direction — the flow asks again rather than silently skipping somebody. */
    return null;
  }
}

function writeAiAnswer(answer: boolean): DurableWrite {
  // Through the door, so a window with storage denied SAYS so: the run in front of us still
  // walks correctly — the state below is React's and does not depend on the write — and only a
  // LATER resume re-asks, which is the trade the notice now names instead of swallowing.
  return durableSet(AI_ANSWER_KEY, answer ? "yes" : "no", "first-run.ai");
}

/**
 * THE FOUR-STATE POSTURE, from what the engine reports plus what this install was told.
 *
 * The engine's answer WINS wherever it has one, because a configured provider is evidence that
 * outranks a remembered click: somebody who answered "no" a year ago and has since set up a model
 * in Settings is `on`, not `off`, and the flow must not offer to configure a model that is
 * already running.
 */
export function localAiPosture(ai: LocalAiStatus | null, answered: boolean | null): OnboardingAi {
  if (ai && ai.provider !== null) return ai.available ? "on" : "on-unconfigured";
  if (answered === true) return "on-unconfigured";
  if (answered === false) return "off";
  return "unset";
}

/** The probe taxonomy the connect form renders. One vocabulary, shared with the other door. */
const PROBE_REASONS = new Set([
  "auth", "connect", "tls", "timeout", "storage", "sync", "unknown",
]);

/**
 * A REFUSAL FROM THE ENGINE, with its code and details intact.
 *
 * `probeReasonOf` in the browser reads `ApiError`, which lives in `app/api-client` — the module
 * this build aliases to a thrower. So the classification has to be done against a shape this
 * window can construct, and the shape is the SAME error envelope the engine writes
 * (`packages/api/src/responses.ts#errorResponse`): `{ error: { code, message, details? } }`.
 */
export class LocalWireError extends Error {
  readonly code: string | null;
  readonly details: unknown;
  constructor(message: string, code: string | null, details: unknown) {
    super(message);
    this.name = "LocalWireError";
    this.code = code;
    this.details = details;
  }
}

interface WireEnvelope {
  error?: { code?: unknown; message?: unknown; details?: unknown };
}

/** The engine's own sentence for a refusal, or the status line when it composed none. */
async function refusal(res: Response): Promise<LocalWireError> {
  let envelope: WireEnvelope = {};
  try {
    envelope = (await res.json()) as WireEnvelope;
  } catch {
    /* Not JSON, or an empty body. The status is all there is. */
  }
  const said = envelope.error?.message;
  const code = envelope.error?.code;
  return new LocalWireError(
    typeof said === "string" && said ? said : `the mail engine answered ${res.status}`,
    typeof code === "string" ? code : null,
    envelope.error?.details ?? null,
  );
}

async function jsonOf<T>(res: Response): Promise<T> {
  if (!res.ok) throw await refusal(res);
  return (await res.json()) as T;
}

/** No body to read, and a 204 is the ordinary answer. */
async function okOf(res: Response): Promise<void> {
  if (!res.ok) throw await refusal(res);
}

const JSON_HEADERS = { "content-type": "application/json" };

/**
 * WHICH MEMBER OF THE PROBE TAXONOMY THIS ERROR IS — `probeReasonOf`'s rule, against the envelope
 * this door can see. `null` falls back to the server's own sentence, which is always true even
 * when this build has no copy for it.
 */
export function localProbeReason(err: unknown): string | null {
  if (!(err instanceof LocalWireError) || err.code !== "mailbox_probe_failed") return null;
  const reason = (err.details as { reason?: unknown } | null | undefined)?.reason;
  return typeof reason === "string" && PROBE_REASONS.has(reason) ? reason : null;
}

/** The server's own sentence for an error, for the fallback the line above describes. */
export function localProbeMessage(err: unknown): string | null {
  return err instanceof LocalWireError ? err.message : null;
}

/**
 * THE PLAINTEXT OFFER in the engine's refusal — `plaintextOfferOf`'s rule, against this door's
 * envelope: ONE reader for the first-run door, the stage and Settings, over anything carrying the
 * engine's `{ code, details }` (a `LocalWireError`, a door result's `engineRefusal`). The seed is offered
 * the line like any other door since it dials its credential row's consent (`seedDial`). A second
 * argument is the door's name and decides nothing; the Settings pane still passes one.
 */
export function localPlaintextOffer(err: unknown, _door?: "seed" | "add"): "imap" | "smtp" | null {
  const e = err as { code?: unknown; details?: unknown } | null | undefined;
  if (typeof e !== "object" || e === null || e.code !== "mailbox_probe_failed") return null;
  const d = e.details as { transport?: unknown; tls?: { kind?: unknown; plaintext?: unknown } } | null | undefined;
  if (d?.tls?.kind !== "tls_unavailable" || d.tls.plaintext !== "offered") return null;
  return d.transport === "smtp" ? "smtp" : "imap";
}

/**
 * THE FLOW'S MAILBOX SHAPE AS THE SHELL'S DOOR WANTS IT.
 *
 * `enterLocalDoor` derives `secure` from the PORT (`implicitTls`) rather than taking the form's
 * flag, and that narrowing is kept rather than worked around: it is the behaviour every mailbox
 * this door has ever connected was connected with, and one connect path with one rule beats two
 * paths that can disagree about what "993" means.
 */
function doorFields(input: FirstRunMailboxInput): LocalDoorFields {
  return {
    providerId: input.provider,
    address: input.address,
    /* Empty means "the login is the address", which is what `enterLocalDoor` does with it — the
       same default `createBody` applies on the other door, so both land on the same string. */
    user: input.imap.user ?? "",
    imapHost: input.imap.host,
    imapPort: input.imap.port === undefined ? "" : String(input.imap.port),
    smtpHost: input.smtp?.host ?? "",
    smtpPort: input.smtp?.port === undefined ? "" : String(input.smtp.port),
    password: input.imap.pass,
    ...(input.displayName !== undefined ? { displayName: input.displayName } : {}),
  };
}

/** The fallbacks `enterLocalDoor` reaches for when a field was left blank. */
function doorPreset(input: FirstRunMailboxInput): {
  imap: { host: string; port: number }; smtp: { host: string; port: number };
} {
  return {
    imap: { host: input.imap.host, port: input.imap.port ?? 993 },
    smtp: { host: input.smtp?.host ?? "", port: input.smtp?.port ?? 465 },
  };
}

export interface LocalFirstRunOptions {
  /** What the shell says about the engine. The door rule is `firstRunDoorFor`, not this object. */
  status: EngineStatus | null;
  /** What this install has for a model — the gate already reads it; one read, one truth. */
  ai: LocalAiStatus | null;
  /** `apps/desktop/src/AiProviderForm.tsx`, the SAME form Settings → AI mounts. */
  providerForm: ReactNode;
  /** The devices surface, where this install may pair. */
  pairNode?: ReactNode;
}

/**
 * THE STANDALONE DOOR'S HOST, or `undefined` where the stage must not exist.
 *
 * `undefined` is `AppShell`'s structural withholding: with no host the overlay is not rendered at
 * all and `#/first-run` draws nothing, which is the correct answer on the hosted door (that
 * install's setup is the account's, in a browser or in the flow the account already ran) and on a
 * window with no door chosen yet (where the DoorChooser is the screen, not this).
 */
export function useLocalFirstRun(opts: LocalFirstRunOptions): FirstRunHost | undefined {
  const { status, ai, providerForm, pairNode } = opts;
  const local = firstRunDoorFor(status) === "local";

  /**
   * The remembered answer, read ONCE into state rather than on every render.
   *
   * A render-time `localStorage` read would make the posture a value React cannot see change, so
   * `setAiEnabled`'s write would not re-render the stage and the person would press "No" and stay
   * on the question. The write below sets both.
   */
  const [answered, setAnswered] = useState<boolean | null>(() => readAiAnswer());

  const probe = useCallback(async (input: FirstRunMailboxInput): Promise<FirstRunProbeOk> => {
    /**
     * TEST THIS CONNECTION — the engine's own dial, `POST /local/mailboxes/probe`. It could
     * stay on the shared route only while the mailbox step withheld its form once
     * `facts.mailbox` was non-null — the just-booted engine was the one state where
     * `stepUp: true` was satisfiable on this door. Settings → Add mailbox makes the form
     * reachable at ANY point in a launch, so the premise is gone and the route moved with it
     * ({@link PROBE_PATH} has the measurement). Sent as typed, including an ABSENT username:
     * the service defaults that to the address, and `doorFields` applies the identical default
     * on the connect that follows, so the test and the connect dial the same identity.
     */
    /* THE OUTGOING BLOCK RIDES WITH IT, because the connect dials that server too and refuses
       the whole mailbox when it says no. Without the password: one form, one identity, and the
       service falls back to the incoming one — a second copy of a secret buys nothing here. An
       absent block is a form with nothing typed on the outgoing side, which is an answer. */
    // The form fills a blank login with the address. The engine already defaults it on both legs.
    const { user, ...imap } = input.imap;
    const defaultLogin = !user || user === input.address;
    return jsonOf<FirstRunProbeOk>(
      await bridgeFetch(PROBE_PATH, {
        method: "POST",
        headers: JSON_HEADERS,
        deadlineMs: LOCAL_SERVER_CALL_DEADLINE_MS,
        body: JSON.stringify({
          address: input.address,
          imap: defaultLogin ? imap : input.imap,
          ...(input.smtp
            ? {
                smtp: {
                  host: input.smtp.host,
                  ...(input.smtp.port === undefined ? {} : { port: input.smtp.port }),
                  ...(input.smtp.secure === undefined ? {} : { secure: input.smtp.secure }),
                  ...(input.smtp.user === undefined || (defaultLogin && input.smtp.user === input.address)
                    ? {} : { user: input.smtp.user }),
                  ...(input.smtp.allowInsecure === true ? { allowInsecure: true } : {}),
                  ...(input.smtp.trustCertificate ? { trustCertificate: input.smtp.trustCertificate } : {}),
                },
              }
            : {}),
        }),
      }),
    );
  }, []);

  const connect = useCallback(async (
    input: FirstRunMailboxInput, mode: "seed" | "add",
  ): Promise<{ id: string }> => {
    /* ── A FURTHER MAILBOX IS A REQUEST, AND IT MUST NOT TOUCH THE INSTALL ──────────────────
     * `POST /local/mailboxes` writes the row and its credential through the SAME
     * `MailboxService.create` the hosted door uses, probes injected, then attaches a runtime so
     * the mailbox is running by the time this returns. IT NEVER CALLS `engine_configure`: that
     * rewrites the shell's settings file — which names ONE mailbox, the seed — re-pointing the
     * install at the mailbox being added; and the first-connect order after a configure would
     * seal the typed password onto the install's ORIGINAL row: mailbox #1 would acquire mailbox
     * #2's password. The 409 (`same_login`) travels as an ordinary refusal; the stage renders
     * the server's own sentence. */
    if (mode === "add") {
      const dto = await jsonOf<{ id?: string }>(
        await bridgeFetch(LOCAL_MAILBOXES_PATH, {
          method: "POST",
          headers: JSON_HEADERS,
          deadlineMs: LOCAL_SERVER_CALL_DEADLINE_MS,
          body: JSON.stringify(addMailboxBody(input)),
        }),
      );
      /* A 201 THAT NAMED NO MAILBOX HAS NOT ADDED ONE. Saying so beats returning an empty id
         that the consent call two screens later would then address. */
      if (!dto.id) {
        throw new LocalWireError(
          "The mailbox was added and this install has not been told its name yet. "
            + "Reopen ohmail and setup will continue where it left off.",
          null, null,
        );
      }
      return { id: dto.id };
    }
    /**
     * THE SEED — on this door `engine_configure` plus a sealed password, never
     * `POST /mailboxes`. The shared create writes a row into the engine's database but NOT the
     * shell's settings file, and the settings file is what the engine composes its IMAP dial
     * from at every launch — an API-created mailbox would be a row nothing ever connects to;
     * its password would also have to travel to a `stepUp: true` route, which on this door
     * refuses after five minutes. `enterLocalDoor` is the door's real connect, the one
     * `DoorChooser` presses: configure, settle, seal through `PATCH /mailboxes/:id`, then
     * replace the engine — restarted just before sealing, so the launch session it seals
     * with is seconds old, immune to the step-up trap. */
    const problem = localProblem(doorFields(input));
    if (problem) throw new LocalWireError(problem, null, null);
    /* THE LINES THE STAGE TICKED travel as the door's consent, and the refusal comes back with its
       code and details, so the stage's own reader opens the Add form's line here too. */
    const result = await enterLocalDoor(
      doorFields(input), doorPreset(input), await standingEngine(),
      {
        imap: input.imap.allowInsecure === true, smtp: input.smtp?.allowInsecure === true,
        trust: {
          ...(input.imap.trustCertificate ? { imap: input.imap.trustCertificate } : {}),
          ...(input.smtp?.trustCertificate ? { smtp: input.smtp.trustCertificate } : {}),
        },
      },
    );
    if (result.problem !== null) {
      throw new LocalWireError(result.problem, result.engineRefusal?.code ?? null, result.engineRefusal?.details ?? null);
    }
    const id = result.status?.mailboxId;
    /* A door that reported no problem and no mailbox has not connected one. Saying so beats
       returning an empty id that the consent call would then address. */
    if (!id) {
      throw new LocalWireError(
        "The mailbox was configured and this install has not been told its name yet. "
          + "Reopen ohmail and setup will continue where it left off.",
        null, null,
      );
    }
    return { id };
  }, []);

  const organize = useCallback(async (
    mailboxId: string,
    body: {
      imap?: { pass: string }; screening?: { dormancyDays?: number; scope?: "window" | "all_time" };
      intent?: FirstRunOrganizeIntent; screenBacklog?: true;
    },
    signal?: AbortSignal,
  ): Promise<FirstRunOrganizeOutcome> => {
    /**
     * AGREE AND START ORGANIZING — consent, baseline, window and scope in one transaction.
     *
     * `body.imap` IS DELIBERATELY DROPPED. The other door sends a password here because its
     * step-up wants one; this route's authority is the per-launch bearer the shell adds, and the
     * handler reads no credential from the body. Forwarding it would put a mailbox password on a
     * wire for a handler that ignores it, which is the kind of thing that is harmless right up
     * until somebody logs a request body.
     */
    /* THE OUTCOME IS READ, not discarded. Every reply here is a 200 — `authorized` is the first
       consent, `already_organizing` is a re-run of setup on a mailbox this install already
       organizes (the stamp is refused and the window IS written), and `removed`/`no_mailbox` are
       a mailbox that is not there, which stores nothing. The stage advances on the first two and
       must not on the last two. See {@link FirstRunOrganizeOutcome}. */
    /* THE DOOR MAY LOOK AT THE MAIL SERVER FIRST, for as long as the peek read's own minute: the
       bridge's one minute would end the press on the same tick the door's answer is sent. */
    const res = await bridgeFetch(organizePath(mailboxId), {
      method: "POST",
      headers: JSON_HEADERS,
      /* The stage's own bound cancels the press; past it the stage never reads this answer. */
      ...(signal ? { signal } : {}),
      deadlineMs: LOCAL_SERVER_CALL_DEADLINE_MS,
      body: JSON.stringify({
        ...(body.screening ? { screening: body.screening } : {}),
        ...(body.intent ? { intent: body.intent } : {}),
        ...(body.screenBacklog ? { screenBacklog: true } : {}),
      }),
    });
    /* 409 is the door's refusal over a live holder this press did not ask to displace; 503 a look
       that did not land. Neither wrote anything. */
    if (res.status === 409) return "held";
    if (res.status === 503) return "unchecked";
    const r = await jsonOf<{ outcome?: string }>(res);
    return r.outcome === "authorized" || r.outcome === "already_organizing" ? "stored" : "gone";
  }, []);

  /* What agreeing will screen: the shared route, which `localRoutes` mounts with the Screener table. */
  const countDecision = useCallback(async (
    mailboxId: string, screening: { dormancyDays?: number; scope?: "window" | "all_time" },
  ): Promise<FirstRunDecisionCount> => {
    const q = new URLSearchParams({ mailboxId });
    if (screening.dormancyDays !== undefined) q.set("dormancyDays", String(screening.dormancyDays));
    if (screening.scope !== undefined) q.set("scope", screening.scope);
    return jsonOf<FirstRunDecisionCount>(await bridgeFetch(`/screener/unscreened/count?${q.toString()}`, { method: "GET" }));
  }, []);

  /* This mailbox's waiting senders, the decide step's lead: the shared route as well. */
  const countWaiting = useCallback(async (mailboxId: string): Promise<{ senders: number }> => {
    const q = new URLSearchParams({ mailboxId });
    return jsonOf<{ senders: number }>(await bridgeFetch(`/screener/waiting/count?${q.toString()}`, { method: "GET" }));
  }, []);

  const complete = useCallback(async () => {
    /* LEAVE THE FLOW. `consentRoutes` are mounted on `localRoutes` (mail 0083), so this is the
       same `PATCH /consent/settings` a browser tab sends, answered out of this machine's own
       `account_settings`. It takes only `true`; nothing un-completes onboarding. */
    await jsonOf<{ onboardingCompletedAt?: string }>(
      await bridgeFetch(CONSENT_SETTINGS_PATH, {
        method: "PATCH",
        headers: JSON_HEADERS,
        body: JSON.stringify({ onboardingCompleted: true }),
      }),
    );
  }, []);

  const setAiEnabled = useCallback(async (enabled: boolean) => {
    /* No round trip: there is nothing on the engine that stores this answer, and inventing one
       would be a provider state that means "declined". See {@link AI_ANSWER_KEY}. The state is
       set from the ARGUMENT rather than from an echo for the same reason — there is no server
       here to clamp it, so there is nothing for an echo to disagree with. */
    writeAiAnswer(enabled);
    setAnswered(enabled);
  }, []);

  const forgetMailbox = useCallback(async (mailboxId: string) => {
    await okOf(await bridgeFetch(localMailboxPath(mailboxId), { method: "DELETE" }));
  }, []);

  const posture = localAiPosture(ai, answered);

  return useMemo(() => {
    if (!local) return undefined;
    return {
      door: "local",
      ai: posture,
      probe,
      connect,
      organize,
      countDecision,
      countWaiting,
      complete,
      setAiEnabled,
      forgetMailbox,
      probeReason: localProbeReason,
      probeLocalServer: refusedByLocalServer,
      // This engine gives a server on this computer the sync dial's wait (`localServerDial`).
      localServerWait: true,
      probeMessage: localProbeMessage,
      plaintextOffer: localPlaintextOffer,
      providerForm,
      ...(pairNode ? { pairNode } : {}),
    } satisfies FirstRunHost;
  }, [
    complete, connect, countDecision, countWaiting, forgetMailbox, local, organize, pairNode, posture, probe,
    providerForm, setAiEnabled,
  ]);
}
