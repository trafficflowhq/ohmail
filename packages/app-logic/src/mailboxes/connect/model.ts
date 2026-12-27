/**
 * THE ONE CONNECT FORM, AS A MACHINE. Pure: it reaches no wire and holds no clock. {@link connectStep} takes the
 * state and one event and answers the state after it, the press to send now (if any), what the form ended with (if
 * anything) and whether the password field is to forget what it holds. What it holds and hears is `state.ts`.
 *
 * A hook keeps the state in one place, applies each event where it arrives and sends what a step hands back. It
 * never steps inside a state updater: those may run twice, and a press a step handed back would be sent twice.
 */
import {
  afterRefusal,
  offersOfProbed,
  offersOfRefusal,
  withOffers,
  withTick,
  type ConsentOffer,
} from "./consents.js";
import { GATED_IDLE, gatedStep, type GatedAnswer } from "./gate.js";
import { movedPressEnds } from "./gate-moved.js";
import { sameVanityParent } from "./hosts.js";
import { hostsFor, providerById } from "./providers.js";
import {
  gateOf,
  nothingRanSaid,
  probeReasonOf,
  probeTlsOf,
  reasonCodeOf,
  saidOf,
  signInSaid,
  type SaidContext,
} from "./refusal.js";
import { PASSWORD_FIRST, wayOf } from "./sign-in.js";
import {
  hostsNow,
  initialState,
  newServerPortFields,
  presetOf,
  storedConsents,
  type ConnectEvent,
  type ConnectFacts,
  type ConnectOutcome,
  type ConnectState,
  type Parked,
  type Stepped,
} from "./state.js";
import type { Answered, Connected, ConnectPatch, ConnectProbed, Leg, MailboxId } from "./types.js";

export * from "./state.js";

/** What the table that words a refusal needs to know of this form. */
export function contextOf(state: ConnectState, facts: ConnectFacts, afterFactor: boolean): SaidContext {
  const preset = presetOf(state.typed, facts);
  const edits = facts.purpose === "edit" || facts.purpose === "reconnect";
  return {
    purpose: facts.purpose,
    preset: preset?.id ?? null,
    manual: preset?.manual === true,
    ports: edits || (preset?.manual === true && newServerPortFields(facts.purpose)),
    // A password-first tile (Gmail) words its own App Password refusals, its sign-in standing below them.
    signInArmed:
      state.authChoice !== "provider" &&
      !(preset !== null && PASSWORD_FIRST.has(preset.id)) &&
      wayOf(preset?.id ?? null, facts.ways, facts.code, false) !== null,
    afterFactor,
    factor: facts.factor,
  };
}

const still = (state: ConnectState): Stepped => ({ state, send: null, done: null, forget: false });

/**
 * WHAT A PRESS WOULD SEND HAS CHANGED: withdraw a press waiting on a second factor and clear the result on screen.
 * An in-flight press keeps its slot until the wire answers. Its test verdict or refusal belongs to the old form.
 */
function changed(state: ConnectState): ConnectState {
  const gate = state.gate.at === "asking" ? gatedStep(state.gate, { kind: "cancelled" }).state : state.gate;
  return { ...state, gate, moved: state.gate.at === "trying", tested: null, shown: null };
}

/**
 * A server's name or port changed, or the provider: everything learned about the old server goes. A stored server the
 * form names no other for is known as it was, so its line stands again, off.
 */
const forgetServer = (state: ConnectState, facts: ConnectFacts): ConnectState => ({
  ...state,
  consents: storedConsents(state.typed, facts),
  suggestion: null,
  offerHosts: false,
});

function provider(
  state: ConnectState,
  id: string | null,
  byHand: boolean,
  facts: ConnectFacts,
): ConnectState {
  const base = forgetServer(changed({ ...state, signIns: state.signIns + 1, leaving: false }), facts);
  if (id === null)
    return {
      ...base,
      typed: { ...base.typed, provider: null, byHand: false, byPassword: false },
      authChoice: null,
    };
  const next = providerById(id);
  const previous = base.typed.provider === null ? null : providerById(base.typed.provider);
  // A named preset imposes its hosts; the manual entry keeps only what was typed on it (`hostsFor`).
  const hosts = hostsFor(next, { imapHost: base.typed.imapHost, smtpHost: base.typed.smtpHost }, previous);
  return {
    ...base,
    typed: {
      ...base.typed,
      provider: next.id,
      byHand,
      imapHost: hosts.imapHost,
      smtpHost: hosts.smtpHost,
      byPassword: false,
    },
    authChoice: null,
  };
}

/**
 * The consents after a refusal. One that offers nothing takes every tick away; what is known of the stored servers is
 * offered again, but for the server whose encryption this refusal spoke of itself: there its word is the newer one.
 */
function refusedConsents(
  state: ConnectState,
  facts: ConnectFacts,
  offers: Parameters<typeof afterRefusal>[1],
  spokeOf: Leg | null,
): ConnectState["consents"] {
  if (offers.length > 0) return afterRefusal(state.consents, offers);
  const known = storedConsents(state.typed, facts);
  return { offers: known.offers.filter((o) => o.leg !== spokeOf), ticks: [] };
}

/** The wire answered the press on its way. */
function answered(state: ConnectState, answer: Answered<unknown>, facts: ConnectFacts): Stepped {
  if (state.gate.at !== "trying") return still(state);
  const { act, afterFactor } = state.gate;
  if (answer.ok) {
    if (act.verb === "test") {
      if (state.moved) return still({ ...state, gate: GATED_IDLE, moved: false });
      const ok = answer.value as ConnectProbed;
      // The sending leg's own offer opens from the test, as it would from the connect.
      const consents = withOffers(state.consents, offersOfProbed(ok, act.sent));
      return still({
        ...state,
        gate: GATED_IDLE,
        consents,
        tested: ok,
        shown: null,
        authHint: null,
        offerHosts: false,
      });
    }
    const gate = gatedStep(state.gate, { kind: "answered", answer: { ok: true } }).state;
    // The password leaves the form the moment the server has it, and everything typed goes with the form it described.
    const cleared: ConnectState = {
      ...initialState(null, facts),
      seq: state.seq,
      signIns: state.signIns,
      gate: gate.at === "done" ? GATED_IDLE : gate,
    };
    const done: ConnectOutcome =
      act.verb === "edit"
        ? // The mailbox that was asked: an answer names none.
          {
            kind: "saved",
            mailboxId: act.subject as MailboxId,
            ...((act.body as ConnectPatch).imap?.pass ? {} : { nameOnly: true }),
          }
        : {
            kind: "connected",
            mailboxId: (answer.value as Connected).mailboxId,
            address: (answer.value as Connected).address,
            created: true,
            ...((answer.value as Connected).nameLeft
              ? { nameLeft: (answer.value as Connected).nameLeft }
              : {}),
          };
    return { state: cleared, send: null, done, forget: true };
  }
  const refusal = answer.refusal;
  const asks = gateOf(refusal);
  // With no dialog to ask, a closed window is the sign-in sentence and nothing is parked.
  const word: GatedAnswer<never> =
    asks === "factor" && facts.factor
      ? { ok: false, word: "factor" }
      : asks !== "other"
        ? { ok: false, word: "sign_in" }
        : { ok: false, word: "said", said: "" };
  // The form moved while this press was on its way: the factor is asked only for a press that equals what the form
  // would send now. Nothing ran, and the next press tries the form as it stands.
  const ended = movedPressEnds(state.gate, state.moved, word);
  if (ended !== null)
    return still({
      ...state,
      gate: ended,
      moved: false,
      shown: { said: nothingRanSaid(facts.purpose), calm: facts.purpose !== "join" },
    });
  if (state.moved && word.word === "said") return still({ ...state, gate: GATED_IDLE, moved: false });
  const gate = gatedStep<Parked, never>(state.gate, { kind: "answered", answer: word }).state;
  if (gate.at === "asking") return still({ ...state, gate, shown: null });
  const reason = probeReasonOf(refusal);
  const tls = probeTlsOf(refusal);
  const preset = presetOf(state.typed, facts);
  return still({
    ...state,
    // A refused press is over: its frozen body, and the seal in it, goes with the answer.
    gate: { at: "idle", nothingRan: gate.nothingRan },
    shown: {
      said:
        gate.at === "refused" && gate.refusal.word === "sign_in"
          ? signInSaid(facts.purpose)
          : saidOf(refusal, { ...contextOf(state, facts, afterFactor), testing: act.verb === "test" }),
      calm: false,
    },
    consents: refusedConsents(state, facts, offersOfRefusal(refusal, act.sent), tls?.transport ?? null),
    suggestion:
      tls?.kind === "hostname_mismatch" && tls.suggestedHost !== null
        ? { leg: tls.transport, host: tls.suggestedHost }
        : null,
    offerHosts: preset?.manual === true && (reason === "connect" || reason === "timeout"),
    // A phone's own mailbox is refused by native's code, which carries the hint itself: there is no server's reason.
    authHint: reason === "auth" || facts.purpose === "standalone" ? refusal.details.authHint : null,
    lastReason: reasonCodeOf(refusal),
    tested: null,
  });
}

/**
 * A SIGN-IN'S PRESS. The browser may leave for the provider on it, so the password leaves its field in this step,
 * before the shell is asked anything; and a press that is over leaves no body behind, its seal with it.
 */
function signInPressed(state: ConnectState): Stepped {
  return {
    state: {
      ...state,
      gate: state.gate.at === "refused" || state.gate.at === "done" ? GATED_IDLE : state.gate,
      signIns: state.signIns + 1,
      shown: null,
      leaving: false,
    },
    send: null,
    done: null,
    forget: true,
  };
}

/** One event, applied. */
export function connectStep(state: ConnectState, event: ConnectEvent, facts: ConnectFacts): Stepped {
  switch (event.kind) {
    case "typed": {
      const typed = { ...state.typed, [event.field]: event.value };
      const next = changed({ ...state, typed });
      // An address, a username and a name are no server's: what is known of the servers stays.
      const noServers = event.field === "address" || event.field === "user" || event.field === "displayName";
      return still(noServers ? next : forgetServer(next, facts));
    }
    case "provider":
      return still(provider(state, event.id, event.byHand, facts));
    case "password":
      return still(changed(state));
    case "byPassword":
      return still(
        changed({
          ...state,
          typed: { ...state.typed, byPassword: true },
          authChoice: "password",
          signIns: state.signIns + 1,
          leaving: false,
        }),
      );
    case "byProvider":
      return still(
        changed({
          ...state,
          authChoice: "provider",
          signIns: state.signIns + 1,
          leaving: false,
        }),
      );
    case "tick":
      return still(
        changed({
          ...state,
          consents: withTick(
            state.consents,
            event.consent,
            event.leg,
            event.on,
            hostsNow(state.typed, facts),
          ),
        }),
      );
    case "known": {
      // What is newly known is offered beside what stands, and nothing ticked is touched.
      const stands = (o: ConsentOffer): boolean =>
        state.consents.offers.some((s) => s.kind === o.kind && s.leg === o.leg);
      const known = storedConsents(state.typed, facts).offers.filter((o) => !stands(o));
      return still(known.length === 0 ? state : { ...state, consents: withOffers(state.consents, known) });
    }
    case "suggestionTaken": {
      const s = state.suggestion;
      if (s === null) return still(state);
      // The vanity pair (mail.… and smtp.… of one parent) is corrected in one press; otherwise the refused leg alone.
      const both = sameVanityParent(state.typed.imapHost, state.typed.smtpHost);
      const typed = {
        ...state.typed,
        imapHost: s.leg === "imap" || both ? s.host : state.typed.imapHost,
        smtpHost: s.leg === "smtp" || both ? s.host : state.typed.smtpHost,
      };
      // It rewrites a host, so everything learned about the old one goes: the verdict, the consents, the offers.
      return still(forgetServer(changed({ ...state, typed }), facts));
    }
    case "hostsTaken": {
      const typed = {
        ...state.typed,
        imapHost: event.imap ?? state.typed.imapHost,
        smtpHost: event.smtp ?? state.typed.smtpHost,
      };
      return still(forgetServer(changed({ ...state, typed }), facts));
    }
    case "press": {
      const stepped = gatedStep(state.gate, { kind: "try", act: event.act });
      if (stepped.run === null) return still(state);
      const seq = state.seq + 1;
      return {
        state: { ...state, gate: stepped.state, seq, moved: false, shown: null },
        send: { ...stepped.run, seq },
        done: null,
        forget: false,
      };
    }
    case "answered":
      return event.seq === state.seq ? answered(state, event.answer, facts) : still(state);
    case "guarded":
      // The caller's guard said no: nothing was sent, and the caller says why. The press is over.
      return event.seq === state.seq && state.gate.at === "trying"
        ? still({ ...state, gate: GATED_IDLE })
        : still(state);
    case "factor": {
      const stepped = gatedStep(state.gate, { kind: event.answer });
      if (stepped.run !== null) {
        const seq = state.seq + 1;
        return {
          state: { ...state, gate: stepped.state, seq, moved: false, shown: null },
          send: { ...stepped.run, seq },
          done: null,
          forget: false,
        };
      }
      // The join's wizard said it at the press, as a refusal is said; the other mounts as a settled outcome.
      const shown =
        stepped.state.nothingRan && !state.gate.nothingRan
          ? { said: nothingRanSaid(facts.purpose), calm: facts.purpose !== "join" }
          : state.shown;
      return still({ ...state, gate: stepped.state, shown });
    }
    case "said":
      return still({
        ...state,
        shown: event.shown,
        lastReason: event.reason === undefined ? state.lastReason : event.reason,
      });
    case "signIn":
      if (event.at === "pressed") return signInPressed(state);
      return still({ ...state, leaving: event.at === "leaving" });
  }
}
