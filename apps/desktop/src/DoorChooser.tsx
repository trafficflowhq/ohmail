/**
 * THE FIRST SCREEN A FRESH INSTALL SHOWS — which mailbox is this? A REACT SCREEN, NOT A
 * NATIVE ONE: the shell owns the process, the keystore and the settings file, and no user
 * interface beyond the menu bar, so onboarding is the same React app the mail is — no second
 * look-and-feel to keep in step. HONEST ABOUT FAILING: a rejected password renders beside the
 * fields in the mail server's or the engine's own words, and nothing falls back to sample
 * mail. The copy is `desktopDoor` in `messages/{en,de}.json`, read through `DOOR_COPY`
 * (`door-copy.ts`) — the window's own namespace, never carried by the served host client; the
 * provider table is the shared one, so the sentences that matter are written down once.
 */

import { useEffect, useId, useMemo, useRef, useState } from "react";
import { Button, ChoiceTiles, EndDot, Field, FieldPair, FieldStack, Icon, Page, Sentence } from "@ohmail/ui/base";
import { ColdMark, DoorStage } from "@ohmail/app/doors/stage";
import type { HostLanguage } from "@ohmail/app/host";
import { useWebDoorDevice } from "../../webapp/app/(product)/door-device";
import "./setup.css";
import { useAppLocale } from "./DesktopLocale.js";
import { useText } from "@ohmail/app/text";
/* `shortPin` moved to core when the phone grew the third end of the key comparison; this file
   still both USES it (the client door) and re-exports it (DesktopDevices imports it from here). */
import { shortPin, updateAnswerOf } from "@ohmail/client-engine";

import { ProviderHelpLinks, ProviderNote } from "../../webapp/app/shell/ProviderPicker";
import { PlaintextConsent, plaintextClaims, sameServerHost } from "../../webapp/app/shell/PlaintextConsent";
import {
  CertificateTrust, certificateOfferOf, trustClaims, type TrustOffer,
} from "../../webapp/app/shell/CertificateTrust";
import { useAddressFirst } from "../../webapp/app/shell/address-first";
import { authHintPreset, authHintWantsLinks, hostsFor, providerById, providerLabel, PROVIDERS, PROTON, type AuthHint } from "@ohmail/app-logic/mailboxes/moved";
import { refusalAuthHint } from "@ohmail/app-logic/doors/local-server-host";
import {
  EMPTY_LOCAL,
  NO_CONSENT,
  PAIRED_DOOR_AVAILABLE,
  MIRROR_OWNER_MISMATCH,
  beginBrowserApproval,
  beginBrowserSignIn,
  enterCloudDoor,
  enterCloudDoorWithCode,
  enterLocalDoor,
  hostLinkProblem,
  pairAgainWithHost,
  pairThroughDoor,
  pendingApprovalId,
  pollBrowserApproval,
  proveHostLink,
  readApprovalVerdict,
  relaunchAdoptedDoor,
  signInToCloud,
  signInToCloudWithCode,
  standingEngine,
  stopBrowserApproval,
  type ApprovalWait,
  type DoorConsent,
  type DoorResult,
  type HostLinkRefusal,
  type HostLinkStep,
  type HostRefusal,
  type HostSuggestion,
  type LocalDoorFields,
} from "./doors.js";
import {
  OPERATOR_CA_FILE,
  configureSelfHostDoor,
  selfHostBase,
  signInToSelfHost,
} from "./self-host.js";
import { DOOR_COPY, machineWord } from "./door-copy.js";
import { signInLead, type SignInCause } from "./cloud-session.js";
import { DoorProblem, DoorRefusal, HostedDoorProblem } from "./DoorProblem.js";
import { updateAnswerSentence } from "../../webapp/app/shell/update-answer";
import { linksOutToBilling } from "./distribution.js";
import { localPlaintextOffer } from "./local-first-run.js";
import { offLinkCode, onLinkCode, openApprovalPage, openServerPasswordReset, openWeb } from "./native.js";


/**
 * Which card is on screen. `doors` is where a fresh install starts.
 *
 * `server` is the self-hosted arm, and it is a step of its own rather than a flag on `cloud`
 * because it asks a question `cloud` does not: which server. Everything after that question is the
 * same engine, the same sign-in and the same mirror — see `self-host.ts`.
 */
type Step = "doors" | "takeover" | "local" | "host" | "server" | "cloud";

/** Focus the first field in `root`, else its first button: a card that stands for the window takes the keyboard. */
export function focusFirstControl(root: HTMLElement | null): void {
  const field = root?.querySelector<HTMLElement>("input:not([type=hidden]):not([disabled]), select, textarea");
  (field ?? root?.querySelector<HTMLElement>("button:not([disabled]), a[href]"))?.focus();
}

export function DoorChooser({
  onEntered,
  /** Where the chooser opens. The Settings pane sends somebody straight to one door. */
  start = "doors",
  /**
   * THE MAILBOXES THE OTHER COMPUTER HELD, for the takeover's first step. Three states, three
   * sentences — the whole reason this is not `string[]`: `undefined` is "still reading",
   * `null` is "the read failed", and an array is the answer (the empty array means that
   * computer was organizing nothing). `null` may NEVER be rendered as an empty list: the read
   * happens against a mirror the next step discards, so a failure and a host that held
   * nothing look identical afterwards — "there is nothing to take over" about a machine
   * organizing three mailboxes is failure-looks-healthy. The gate captures it BEFORE the
   * door moves; see `DesktopGate`.
   */
  roster,
  /** What to call the computer being left. Null falls back to sentences that name no machine. */
  host,
  /**
   * WHETHER THE CLOUD FORM CHOOSES A DOOR OR ONLY SIGNS IN AGAIN.
   *
   * Not the same act, and the difference is a restarted engine. Choosing the door writes the
   * settings and replaces the engine behind them; signing in again on a door that is already
   * chosen is one request over the bridge, with the mirror left exactly as it is. The Settings
   * pane's "Sign in" is the second, and doing it as the first would take somebody's mail away
   * for the length of a restart to change nothing.
   */
  cloudAction = "configure",
  /** Why the sign-in is asked for, when the engine knows — the dialog's first sentence says it. */
  signInCause = null,
  /** The id the sign-in's first sentence carries, for the dialog that is described by it. */
  causeId,
  /** Offered only when there is already a door to go back to. */
  onCancel,
  /**
   * THIS INSTALL HAS NO DOOR YET, so the Cloud door is entered with no address: "Sign in with
   * browser" boots the hosted door identity-pending and the claim names the account. Only the
   * first-run chooser passes it — the shell refuses a pending door over a chosen one.
   */
  addressless = false,
  /**
   * Told when a claim was adopted (true) and the engine is being relaunched behind its door, and
   * when that relaunch refused (false). The gate keeps THIS chooser on screen meanwhile.
   */
  onAdoption,
  /**
   * Told when Pair is pressed on the pairing card. The gate keeps THIS chooser on screen from then
   * until a door it opens is entered: the pairing writes its door before the other computer
   * answers, and nothing the gate reads in between may take the card away.
   */
  onPairing,
  /**
   * THE ONE PATH the shell reads the operator's certificate authority from — `engine_status`'s
   * `operatorCaFile`, handed down by the gate that already holds the status, so the chooser asks
   * the shell nothing of its own. Null names the data folder instead of a guessed path.
   */
  operatorCaFile = null,
  /** One line from the gate, on the doors and the Cloud sign-in: what a sign-out left behind, or nothing. */
  notice = null,
  /** The own-server door this install is already configured for: its sign-in opens with the address step done. */
  server = null,
  /** The computer this install knows by its key, by name: a link without one says what is given up. */
  pairedByKey = null,
  /** Sign out of the pairing this install has. The refusal that asks for it offers it. */
  onSignOut,
}: {
  onEntered: (result: DoorResult) => void;
  start?: Step;
  cloudAction?: "configure" | "signIn";
  signInCause?: SignInCause;
  causeId?: string;
  roster?: { address: string; id: string }[] | null | undefined;
  host?: string | null;
  onCancel?: () => void;
  addressless?: boolean;
  onAdoption?: (holding: boolean) => void;
  onPairing?: () => void;
  operatorCaFile?: string | null;
  notice?: string | null;
  server?: { base: string; address: string } | null;
  pairedByKey?: string | null;
  onSignOut?: () => Promise<void>;
}) {
  const device = useWebDoorDevice();
  const controls = useAppLocale();
  const settings = useText("settings");
  const language: HostLanguage | null = controls === null ? null : {
    locale: controls.locale,
    setLocale: controls.setLocale,
    adoptLocale: controls.adoptLocale,
    busy: controls.busy,
    languageAria: settings("languageAria"), languageFailed: settings("languageFailed"),
  };
  const [step, setStep] = useState<Step>(start);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  /**
   * THE ADDRESS A BROWSER HANDOFF WAS STARTED FOR, or null when none has been. It selects
   * which sign-in a code goes to: `enterCloudDoorWithCode` begins with `engine_configure`,
   * which REPLACES the engine — and the verifier lives in that process's memory, so
   * reconfiguring after the commitment is published throws it away and the account answers a
   * good code with its expired-code sentence. Once a handoff has started, the deep link AND a
   * retyped code take the sign-in that does not touch the engine's lifetime. It holds the
   * ADDRESS rather than a flag: editing the field after the browser was sent off must not
   * quietly sign in against a mailbox this install is not mirroring.
   */
  const [handedOff, setHandedOff] = useState<string | null>(null);

  /**
   * THE ENGINE REFUSED A SIGN-IN BECAUSE THIS INSTALL MIRRORS A DIFFERENT ACCOUNT — a
   * remembered fact that selects which sign-in the NEXT submit takes. The one-request sign-in
   * deliberately never touches the engine's lifetime, so it can never be the one that
   * switches accounts: the engine will not activate a session over another account's
   * database, and cannot discard one already open. The door CONFIGURE can — it replaces the
   * engine, and the replacement discards a foreign mirror — so this flips the form onto that
   * path. A BOOLEAN, not an address: the field is the true thing when switching. Never
   * cleared — a wasted configure costs a restart; clearing too eagerly strands a person.
   */
  const [mustSwitch, setMustSwitch] = useState(false);

  /**
   * THE SELF-HOSTED SERVER THIS INSTALL HAS BEEN POINTED AT AND PROVED, or null. It selects
   * what the next submit IS: null means the card is still asking for an address (its submit
   * configures and probes); set means the engine is configured for that base and serving,
   * and the submit is a sign-in — the identical request the hosted door makes. It holds the
   * BASE rather than a flag: what was proved is the thing to report and to sign in against,
   * and a boolean would let a later edit change which server the sentence describes. The
   * field is read-only from the moment this is set, so the two can never disagree.
   */
  const [reachedServer, setReachedServer] = useState<string | null>(server?.base ?? null);

  /**
   * THE PAIRING LINK THIS INSTALL HAS PROVED, or null while the card is still asking for one.
   *
   * `reachedServer`'s shape and for its reason: it selects what the next submit IS. Null means
   * the field is live and the submit PROVES; set means the engine has said what is at that origin
   * and the submit REDEEMS. Holding the parsed LINK rather than a flag is what keeps the two from
   * disagreeing — the fingerprint on screen, the origin in the sentence and the token that will be
   * spent are all read out of this one value, so a later edit of the field cannot change which
   * computer the card was describing. The field is read-only from the moment this is set.
   */
  const [provedLink, setProvedLink] = useState<(HostLinkStep & { base: string }) | null>(null);

  /**
   * THE ONE REFUSAL WITH A WAY OUT — remembered so the card can offer the verb, cleared the
   * moment anything else happens. `pair_account_mismatch` means the computer at that address
   * was reinstalled: a different account behind a familiar name, invisible to the engine's
   * existing comparisons. The plain redeem is a dead end, and the only way through discards
   * the mail this machine holds for the other account. A REMEMBERED REFUSAL, NOT AN
   * INFERENCE: Start over appears as a control and the person presses it; a new link, Back
   * or a successful pairing clears it, so the verb can never outlive the refusal that
   * justified it and be pressed against a different computer.
   */
  const [mismatch, setMismatch] = useState(false);
  /** The last Pair was answered with a refusal: the card offers Try again and Choose another way. */
  const [pairRefused, setPairRefused] = useState(false);
  /** …and it was refused because the link would give up the key: signing out is the way on. */
  const [keyMissing, setKeyMissing] = useState(false);
  /** The last Pair paired: the card says "Pairing…" until the gate puts the mail up. */
  const [pairDone, setPairDone] = useState(false);

  /**
   * A HOST THE LAST REFUSAL NAMED, remembered so the card can offer it as a press.
   *
   * `mismatch`'s shape and for its reason: it is a REMEMBERED refusal rather than an inference, so
   * the offer cannot outlive the answer that justified it. Cleared wherever `problem` is — every
   * attempt, every Back — because a host offered beside a different refusal would fill a field
   * with an answer to a question nobody asked.
   */
  const [suggestion, setSuggestion] = useState<HostSuggestion | null>(null);
  /**
   * THE PLAINTEXT LINES THE LAST REFUSAL OFFERED — the Add form's consent, per transport, read off
   * the engine's refusal by the one classifier (`localPlaintextOffer`). `suggestion`'s shape and
   * for its reason: a remembered refusal, cleared wherever `problem` is, so a line never outlives
   * the answer that offered it. The card holds the ticks and retires both on a server change.
   */
  const [plainOffer, setPlainOffer] = useState<DoorConsent>(NO_CONSENT);
  /** The certificates a refusal offered to trust, per transport — a server on this computer's own. */
  const [trustOffer, setTrustOffer] = useState<TrustOffer>({});
  /** Why Google refused the last press, with the sentence it came with: the links ride that sentence. */
  const [authHelp, setAuthHelp] = useState<{ problem: string; hint: AuthHint } | null>(null);

  /* One attempt at a time, and the result travels up whole. A door attempt restarts the engine
     and can take tens of seconds on a first run, so a second press while the first is in flight
     would reconfigure underneath it — the shell would stop an engine that was still starting. */
  const attempt = async (run: () => Promise<DoorResult>): Promise<void> => {
    if (busy) return;
    setBusy(true);
    setProblem(null);
    setSuggestion(null);
    try {
      const result = await run();
      setProblem(result.problem);
      setSuggestion(result.suggestion ?? null);
      /* THE LINES ACCUMULATE, press over press, until a server field changes: the outgoing server
         is asked only once the incoming one has signed in, and its line must not take the first's. */
      const offered = result.engineRefusal ? localPlaintextOffer(result.engineRefusal) : null;
      if (offered !== null) setPlainOffer((o) => ({ ...o, [offered]: true }));
      const certificate = result.engineRefusal ? certificateOfferOf(result.engineRefusal) : null;
      if (certificate !== null) setTrustOffer((o) => ({ ...o, [certificate.transport]: certificate.sha256 }));
      const hint = result.engineRefusal ? refusalAuthHint(result.engineRefusal) : null;
      setAuthHelp(hint !== null && result.problem ? { problem: result.problem, hint } : null);
      if (result.switchAccount) setMustSwitch(true);
      if (!result.problem) onEntered(result);
    } finally {
      setBusy(false);
    }
  };

  /**
   * START THE BROWSER HANDOFF — configure the door, mint the commitment, open the page, in
   * that order: the engine must exist before it can invent a verifier, and the verifier must
   * exist before the page opens, or the page mints a code nothing on this machine can spend.
   * `beginBrowserSignIn` owns the ordering; this owns what the person sees. A refusal from
   * the shell is reported WITH the address, because somebody who cannot be sent to the page
   * can still walk to it — and the retype field is still on screen underneath.
   */
  const startHandoff = async (address: string): Promise<void> => {
    if (busy) return;
    setBusy(true);
    setProblem(null);
    setSuggestion(null);
    try {
      /* `configured` is false once a switch has been demanded, and that is not a detail. Leaving it
         true would mint a commitment inside an engine still pointed at the OTHER account, and the
         claim that followed would be refused all over again — a loop with no way out of it. Passing
         false reconfigures the door first, which discards the foreign mirror, so the code is claimed
         against a mirror that already belongs to the account being signed in to. */
      const started = await beginBrowserSignIn(address, cloudAction === "signIn" && !mustSwitch);
      if (!started.challenge) {
        setProblem(started.problem ?? DOOR_COPY.browserSignInFailed);
        return;
      }
      /* SET BEFORE THE BROWSER IS OPENED, and it stays set even if opening fails: by this point the
         engine HAS been configured and IS holding a verifier, so a code submitted afterwards must
         not go down a path that would restart it. */
      setHandedOff(address.trim());
      try {
        await openWeb("link-desktop", started.challenge);
      } catch {
        setProblem(DOOR_COPY.noBrowser(machineWord()));
      }
    } finally {
      setBusy(false);
    }
  };

  /**
   * The guard covers browser launch, polling, and cancellation. The wait carries the
   * last poll's reason when the server is busy or unreachable. A generation stops stale
   * loops and browser launches from updating a chooser after it leaves the flow.
   */
  const [approvalWait, setApprovalWait] = useState<ApprovalWait | null>(null);
  /** False once the hosted service answered that it has no approval door: the code path shows. */
  const [approvalOffered, setApprovalOffered] = useState(true);
  /** A pending door's claim was adopted and the engine is being relaunched: "Signing in…". */
  const [adopting, setAdopting] = useState(false);
  /** The first-run door with no address — until a refusal asks for one (`mustSwitch`). */
  const noAddress = addressless && cloudAction === "configure" && !mustSwitch;
  const approvalRun = useRef(0);
  const approvalHeld = useRef(false);
  const [approvalActive, setApprovalActive] = useState(false);
  const holdApproval = (active: boolean): void => {
    approvalHeld.current = active;
    setApprovalActive(active);
  };
  const unmounted = useRef(false);
  const stopAsked = useRef(false);
  useEffect(() => {
    unmounted.current = false;
    return () => { unmounted.current = true; approvalRun.current += 1; };
  }, []);

  /* THE THREE PRESSES THAT END A WAIT — Back, Cancel, "Type a code instead" — and only they: the
     engine forgets the request too, so a reopened window does not resume it. An unmount or a
     re-route only stops this window's loop; the engine keeps the wait for the next chooser. */
  const stopApproval = (): void => {
    if (!approvalHeld.current) return;
    const run = ++approvalRun.current;
    stopAsked.current = true;
    setApprovalWait(null);
    void stopBrowserApproval().finally(() => {
      if (run === approvalRun.current) holdApproval(false);
    });
  };

  /**
   * THE ADOPTED CLAIM'S LAST STEP: relaunch the engine behind the door the claim wrote. NOT TIED TO
   * A RUN — the claim is spent and the door is on disk, so this goes through even if the screen
   * goes away; the gate holds this chooser, saying "Signing in…", until the mail can mount.
   */
  const finishAdoption = async (address: string): Promise<void> => {
    setAdopting(true);
    setProblem(null);
    onAdoption?.(true);
    const done = await relaunchAdoptedDoor(address);
    if (done.problem) {
      setAdopting(false);
      onAdoption?.(false);
      setProblem(done.problem);
      return;
    }
    onEntered(done);
  };

  const reopen = (): void => {
    const run = approvalRun.current;
    setProblem(null);
    void pendingApprovalId().then((id) => {
      if (approvalRun.current === run && approvalHeld.current) return openApprovalPage(id);
    }).catch(() => {
      if (approvalRun.current === run && approvalHeld.current) setProblem(DOOR_COPY.cloudApprovalNoBrowser);
    });
  };

  /**
   * ASK, OPEN, WAIT. The engine makes the request (the door configured first on a fresh install,
   * for `startHandoff`'s reason); the page opens by the request id; the loop polls at the server's
   * cadence until the claim answers, and stops at the request's own lifetime.
   */
  const startApproval = async (address: string): Promise<void> => {
    if (busy || adopting || approvalHeld.current) return;
    const run = ++approvalRun.current;
    stopAsked.current = false;
    holdApproval(true);
    setBusy(true);
    setProblem(null);
    setSuggestion(null);
    try {
      const begun = await beginBrowserApproval(address, cloudAction === "signIn" && !mustSwitch, noAddress)
        .finally(() => { if (!unmounted.current) setBusy(false); });
      if (run !== approvalRun.current) {
        /* A re-route leaves the request for the chooser taking over. A stopping
           press queues cancellation instead, so it must not open the page. */
        if (begun.approvalId && unmounted.current && !stopAsked.current) {
          void openApprovalPage(begun.approvalId).catch(() => undefined);
        }
        return;
      }
      if (begun.adoptedAddress) {
        await finishAdoption(begun.adoptedAddress);
        return;
      }
      // A code typed afterwards must keep using the engine holding this request.
      if ((begun.approvalId || begun.resume) && address.trim()) setHandedOff(address.trim());
      if (begun.resume) {
        setApprovalWait({ note: begun.resume.note, reopen });
        await awaitApproval(run, begun.resume.expiresAt);
        return;
      }
      if (!begun.approvalId) {
        if (begun.notOffered) setApprovalOffered(false);
        setProblem(begun.retrySoon ? DOOR_COPY.cloudApproveTryAgain : (begun.problem ?? DOOR_COPY.browserSignInFailed));
        return;
      }
      const ends = Date.now() + begun.expiresIn * 1000;
      setApprovalWait({ note: null, reopen, ...(begun.deviceCode ? { deviceCode: begun.deviceCode } : {}) });
      try {
        await openApprovalPage(begun.approvalId);
      } catch {
        if (run === approvalRun.current) setProblem(DOOR_COPY.cloudApprovalNoBrowser);
      }
      if (run !== approvalRun.current) return;
      await awaitApproval(run, ends);
    } finally {
      if (run === approvalRun.current) holdApproval(false);
    }
  };

  /**
   * THE WAIT, for the press and for a chooser that finds one: poll at the server's cadence until the
   * claim answers, and stop at the request's own lifetime. One loop, so a resumed wait ends, signs
   * in and adopts exactly as the one the press started.
   */
  const awaitApproval = async (run: number, ends: number): Promise<void> => {
    let wait = 2_000;
    let queuedCode: string | undefined;
    const enterCode = (code: string) => {
      if (run !== approvalRun.current || queuedCode) return;
      queuedCode = code;
      setApprovalWait({ note: null, reopen });
    };
    while (run === approvalRun.current) {
      await new Promise<void>((resolve) => { setTimeout(resolve, wait); });
      if (run !== approvalRun.current) return;
      if (Date.now() >= ends) {
        setApprovalWait(null);
        setProblem(DOOR_COPY.cloudApproveExpired);
        return;
      }
      const sent = queuedCode;
      queuedCode = undefined;
      const step = await pollBrowserApproval(sent);
      if (run !== approvalRun.current) return;
      if (step.kind === "pending") {
        wait = step.retryAfterMs;
        if (queuedCode) continue;
        if (sent && !step.browserCodeRequired) {
          queuedCode = sent;
          setApprovalWait({ note: step.note, reopen });
          continue;
        }
        if (step.browserCodeRequired) {
          setApprovalWait({ note: null, reopen, enterCode, incorrect: !!sent });
        } else setApprovalWait((previous) => ({ ...previous, note: step.note }));
        continue;
      }
      setApprovalWait(null);
      if (step.kind === "signed-in") {
        onEntered(step.result);
        return;
      }
      if (step.kind === "adopted") {
        await finishAdoption(step.address);
        return;
      }
      setProblem(approvalRefusal(step.code, step.result.problem));
      if (step.result.switchAccount) setMustSwitch(true);
      return;
    }
  };

  /* THE WAIT THIS CHOOSER DID NOT START. A closed, reloaded or re-routed window left a request the
     engine still holds (`/health`'s `approval`); a Cloud chooser resumes it on the ENGINE's expiry,
     and says an ended one once, then ends it there so it is not said again. */
  const cloudDoor = start === "cloud" || addressless;
  useEffect(() => {
    if (!cloudDoor) return;
    const run = ++approvalRun.current;
    holdApproval(true);
    void (async () => {
      try {
        const verdict = await readApprovalVerdict();
        if (run !== approvalRun.current || verdict === null) return;
        setStep("cloud");
        if (verdict.state === "ended") {
          setProblem(approvalRefusal(verdict.code, null) ?? DOOR_COPY.browserSignInFailed);
          await stopBrowserApproval();
          return;
        }
        setApprovalWait({ note: verdict.note, reopen });
        await awaitApproval(run, verdict.expiresAt);
      } finally {
        if (run === approvalRun.current) holdApproval(false);
      }
    })();
    // eslint-disable-next-line react-hooks/exhaustive-deps -- once, at mount: the verdict is the engine's.
  }, []);

  return (
    <DoorStage device={device} language={language}>
      <div className="desktop-setup">
        {step === "doors" ? (
          <Doors onPick={setStep} onCancel={onCancel} notice={notice} />
        ) : step === "server" ? (
          <ServerDoor
            busy={busy}
            problem={problem}
            suggestion={suggestion}
            reached={reachedServer}
            notice={notice}
            initialAddress={server?.address ?? ""}
            signInCause={signInCause}
            caFile={operatorCaFile}
            onBack={() => {
              setProblem(null);
              setSuggestion(null);
              setReachedServer(null);
              setStep("doors");
            }}
            onCancel={onCancel}
            /* THE ADDRESS STEP. Not routed through `attempt`, because it does not end in a
               `DoorResult` and must not call `onEntered`: proving a server is reachable is not
               being signed in to it, and a window that closed the door here would leave somebody
               looking at a mail client with no session and nothing explaining why. */
            onProve={(typedOrigin, address) => {
              if (busy) return;
              /* ── A PAIRING LINK PASTED INTO THE SERVER FIELD GOES TO THE DOOR THAT WANTS
                 IT. Both doors ask for "an address", and the link came from the other
                 computer's Devices pane — the ordinary mistake. Left alone it is answered by
                 THIS door's refusals, which are about self-hosting (the worst tells somebody
                 to install a root certificate). Routed BEFORE any dial — `hostLinkProblem`
                 parses, opens nothing — so a link recognised here costs zero fetches and the
                 previous door's mirror is untouched. ONLY A PINNED LINK IS TAKEN: an unpinned
                 `#<token>` on a real hostname is genuinely ambiguous (that is also a
                 self-hosted origin's shape), so it is left to this door; `k1.` is unambiguous. */
              const pasted = hostLinkProblem(typedOrigin);
              if (pasted.link !== null && pasted.link.pin !== null) {
                setSuggestion(null);
                setProvedLink(null);
                setMismatch(false);
                /* THE SECOND WAY IN, and the one somebody actually arrives by. It gets the
                   same answer as the tile, whichever field the link was pasted into — which
                   since 0.19.2 is the pane, because the door completes. The refusal below is
                   what the two ways in share if it ever cannot: one answer, not two. */
                if (!PAIRED_DOOR_AVAILABLE) {
                  setProblem(DOOR_COPY.doorHostUnavailable);
                  return;
                }
                setProblem(null);
                setStep("host");
                return;
              }
              setBusy(true);
              setProblem(null);
              setSuggestion(null);
              void configureSelfHostDoor(typedOrigin, address)
                .then((step) => {
                  if (step.problem !== null) {
                    setProblem(step.problem);
                    setSuggestion(step.suggestion ?? null);
                    return;
                  }
                  /* The NORMALIZED base, never the raw typing. It is what the engine was actually
                     configured with, and it is what the card then shows — so "Reached …" names the
                     thing that answered rather than the characters somebody entered. */
                  setReachedServer(selfHostBase(typedOrigin));
                })
                .finally(() => setBusy(false));
            }}
            onSubmit={(address, password, totp) =>
              attempt(() => signInToSelfHost(address, password, totp))
            }
          />
        ) : step === "takeover" ? (
          <TakeoverCard
            roster={roster}
            host={host ?? null}
            onContinue={() => setStep("local")}
            onCancel={onCancel}
          />
        ) : step === "host" ? (
          <HostDoor
            busy={busy || pairDone}
            problem={problem}
            proved={provedLink}
            refused={pairRefused}
            onBack={() => {
              setProblem(null);
              setProvedLink(null);
              setMismatch(false);
              setPairRefused(false);
              setKeyMissing(false);
              setStep("doors");
            }}
            /* TRY AGAIN IS THE CARD'S FIRST STEP, with the link still in the field: the same link
               can be checked again once that computer answers, or a new one pasted. Pressing Pair
               again blind would spend a second attempt on a code the refusal may have said is dead. */
            onRetry={() => {
              setProblem(null);
              setProvedLink(null);
              setMismatch(false);
              setPairRefused(false);
              setKeyMissing(false);
            }}
            onCancel={onCancel}
            /* THE LINK STEP. Not routed through `attempt`, for `ServerDoor.onProve`'s reason: it
               does not end in a `DoorResult` and must not call `onEntered`. Proving that a
               computer is there is not being paired with it, and a window that closed the door
               here would leave somebody looking at a mail client with no session behind it. */
            onProve={(text) => {
              if (busy) return;
              const step = hostLinkProblem(text);
              /* THE WINDOW'S OWN THREE REFUSALS FIRST, and they cost no connection at all: a
                 malformed link, a cleartext origin and an unpinned address are facts about the
                 link, and dialling to learn them would mean opening the connection this app has
                 already decided not to use. */
              if (step.refusal !== null || step.link === null) {
                setProblem(
                  step.refusal === null
                    ? DOOR_COPY.hostLinkShape
                    : sentenceForKind(step.refusal, step.host ?? "") ?? DOOR_COPY.hostLinkShape,
                );
                return;
              }
              const link = step.link;
              const label = step.host ?? link.origin;
              setBusy(true);
              setProblem(null);
              /* A NEW LINK RETIRES THE VERB. Start over discards mail, and a control justified by
                 one refusal must never survive into a check against a different computer. */
              setMismatch(false);
              setPairRefused(false);
              setKeyMissing(false);
              void proveHostLink(link)
                .then((proof) => {
                  if (proof.refusal !== null) {
                    setProblem(refusalSentence(proof.refusal, label));
                    return;
                  }
                  /* THE BASE THE ENGINE MEASURED travels with the proved link, so the configure
                     below uses the shape that actually answered rather than recomposing one. */
                  setProvedLink({ ...step, base: proof.base ?? link.origin });
                })
                .finally(() => setBusy(false));
            }}
            mismatch={mismatch}
            pairedByKey={pairedByKey}
            onSignOut={keyMissing && onSignOut ? () => {
              setBusy(true);
              void onSignOut()
                .catch(() => setProblem(DOOR_COPY.installSignOutFailed))
                .finally(() => setBusy(false));
            } : undefined}
            onSubmit={(startOver) => {
              const proved = provedLink;
              if (!proved?.link) return;
              const link = proved.link;
              const label = proved.host ?? link.origin;
              void attempt(async () => {
                /* HELD FROM HERE until the pairing answers — see `onPairing`. */
                onPairing?.();
                setPairRefused(false);
                setKeyMissing(false);
                /* PAIR AGAIN IS NOT CHOOSING THE DOOR AGAIN. The door is already chosen and the
                   mirror is still here; reconfiguring would replace the engine and give
                   `enforceMirrorOwner` grounds to discard the copy the pane promises is kept.
                   The same distinction `cloudAction` draws for the hosted door.

                   A START OVER always takes the in-place path, whichever door this card was
                   opened from: it is repairing a mismatch against a computer this install is
                   already configured for, and reconfiguring would replace the engine underneath
                   the very redeem that is staging the discard.

                   A link of ANOTHER computer does choose the door again: `pairAgainWithHost`
                   compares it with the one this install opens. */
                const result = startOver || cloudAction === "signIn"
                  ? await pairAgainWithHost(link, proved.base, startOver)
                  : await pairThroughDoor(link, proved.base, await standingEngine());

                /* THE PAIRING WORKED AND THE APP MUST BE REOPENED. Not a refusal and not an
                   ordinary success: a session exists and may not be used until the next launch
                   has performed the staged discard. `onEntered` still runs — the gate re-reads
                   `/health`, sees `restartRequired`, and draws the relaunch card. */
                if (result.restartRequired) {
                  setMismatch(false);
                  setPairDone(true);
                  return { status: result.status, problem: null };
                }

                /* THE REDEEM'S REFUSAL BECOMES A SENTENCE HERE, for the reason the map above
                   gives: `doors.ts` may not read this window's catalogue, so it hands back the
                   kind and the card is what has the words. */
                if (result.refusal === null && result.problem === null) {
                  setMismatch(false);
                  setPairDone(true);
                  return result;
                }
                setPairRefused(true);
                if (result.refusal === null) return result;
                /* …and the ONE refusal that has a way out arms the verb. Remembered rather than
                   acted on: the discard is the person's press, never this window's inference. */
                setMismatch(result.refusal.kind === "pair_account_mismatch" && result.restored !== true);
                setKeyMissing(result.refusal.kind === "key_missing");
                return { ...result, problem: refusalSentence(result.refusal, label) };
              });
            }}
          />
        ) : step === "local" ? (
          <LocalDoor
            busy={busy}
            problem={problem}
            suggestion={suggestion}
            authLinks={authHelp !== null && authHelp.problem === problem && authHintWantsLinks(authHelp.hint)}
            offer={plainOffer}
            trustOffer={trustOffer}
            onRetireOffer={() => { setPlainOffer(NO_CONSENT); setTrustOffer({}); }}
            onBack={() => { setProblem(null); setSuggestion(null); setPlainOffer(NO_CONSENT); setTrustOffer({}); setStep("doors"); }}
            onCancel={onCancel}
            onSubmit={(fields, consent) =>
              attempt(async () =>
                /* THE STANDING ENGINE IS READ HERE, AT THE SUBMIT, AND THE ORDER OF THE DOOR
                   DEPENDS ON IT. Reconfiguring an install that already holds a sealed password
                   has to prove the NEW password before the shell is asked to commit the new
                   settings — otherwise the replacement engine dials the new server with the old
                   secret, and a refusal leaves the settings and the credential naming different
                   hosts. `enterLocalDoor` cannot read this for itself: its own first act on the
                   first-connect arm replaces the engine, which destroys the fact. Read at the
                   submit rather than captured at render, because this form is opened over a
                   running install from Settings and may sit on screen for minutes. */
                enterLocalDoor(fields, providerById(fields.providerId), await standingEngine(), consent),
              )
            }
          />
        ) : (
          <CloudDoor
            busy={busy}
            problem={problem}
            notice={notice}
            onBack={() => { stopApproval(); setProblem(null); setStep("doors"); }}
            onCancel={onCancel ? () => { stopApproval(); onCancel(); } : undefined}
            signInOnly={cloudAction === "signIn"}
            signInCause={signInCause}
            causeId={causeId}
            needsAddress={!(cloudAction === "signIn" && !mustSwitch)}
            addressless={noAddress}
            adopting={adopting}
            approvalActive={approvalActive}
            approvalWait={approvalWait}
            approvalOffered={approvalOffered}
            onApprove={(address) => void startApproval(address)}
            onStopApproval={stopApproval}
            onSubmit={(address, password, totp) =>
              attempt(() =>
                cloudAction === "signIn" && !mustSwitch
                  ? signInToCloud(address, password, totp)
                  : enterCloudDoor(address, password, totp),
              )
            }
            onSubmitCode={(address, code) =>
              attempt(() =>
                /* `handedOff` still wins: a handoff started under `mustSwitch` has ALREADY taken
                   the configure path (see `startHandoff`), so reconfiguring again here would
                   discard the verifier the code it is about to send is bound to. The switch only
                   redirects a code that arrives with no handoff behind it — a retype from a
                   browser — which is the case that has had no configure yet. */
                handedOff !== null || (cloudAction === "signIn" && !mustSwitch)
                  ? signInToCloudWithCode(handedOff ?? address, code)
                  : enterCloudDoorWithCode(address, code),
              )
            }
            onOpenBrowser={(address) => void startHandoff(address)}
          />
        )}
      </div>
    </DoorStage>
  );
}

/**
 * THE CLAIM'S REFUSALS IN THIS WINDOW'S OWN WORDS, by the engine's code — both catalogues carry
 * each one. A code with no sentence here keeps the engine's, which is still a sentence.
 */
function approvalRefusal(code: string | null, fallback: string | null): string | null {
  switch (code) {
    case "approval_denied": return DOOR_COPY.cloudApproveDenied;
    case "approval_used": return DOOR_COPY.cloudApproveUsed;
    case "approval_expired": return DOOR_COPY.cloudApproveExpired;
    case MIRROR_OWNER_MISMATCH: return DOOR_COPY.cloudApproveOwned(machineWord());
    case "door_changed": return DOOR_COPY.cloudApproveDoorChanged(machineWord());
    case "door_not_saved": return DOOR_COPY.cloudApproveNotSaved(machineWord());
    default: return fallback;
  }
}

function Details({ children, label }: { children: React.ReactNode; label?: string }) {
  const mailboxes = useText("mailboxes");
  const [open, setOpen] = useState(false);
  const id = useId();
  return (
    <div className="setup-details" onKeyDown={(event) => {
      if (open && event.key === "Escape") {
        event.stopPropagation();
        setOpen(false);
        event.currentTarget.querySelector("button")?.focus();
      }
    }}>
      <Button kind="quiet" size="s" mark={open ? "down" : "fwd"} expanded={open} controls={id} onPress={() => setOpen(!open)}>
        {label ?? mailboxes("details")}
      </Button>
      <div id={id} hidden={!open}>{children}</div>
    </div>
  );
}

function Back({
  onBack,
  disabled,
  label = DOOR_COPY.back,
}: {
  onBack: () => void;
  disabled: boolean;
  label?: string;
}) {
  return (
    <Button icon="back" kind="quiet" disabled={disabled} onPress={onBack}>
      {label}
    </Button>
  );
}

/** Nearest first. The buttons open their steps directly, with no separate selection to confirm. */
function Doors(
  { onPick, onCancel, notice = null }: { onPick: (step: Step) => void; onCancel?: () => void; notice?: string | null },
) {
  const [compare, setCompare] = useState(false);
  const choices = useId();
  return (
    <Page
      back={
        <span className="way-mark">
          <EndDot kind="hot">ohmail</EndDot>
        </span>
      }
      material={
        <div id={choices} className="door-grid" role="group" aria-label={DOOR_COPY.chooserGroupAria}>
          {/* Focused on mount so a keyboard reaches the choice without tabbing through the chrome
            above it. Native buttons: Tab moves between the four, Enter and Space open one, and
            nothing here claims a chord the shared keymap has spoken for. */}
          <button
            type="button"
            className="door-tile oh-control oh-menu-item"
            autoFocus
            onClick={() => onPick("local")}
          >
            <span className="door-name">{DOOR_COPY.doorLocalName(machineWord())}</span>
            {!compare && <span className="door-say">{DOOR_COPY.doorLocalShort}</span>}
            <span className="door-say" hidden={!compare}>{DOOR_COPY.doorLocalSay}</span>
            <Icon name="fwd" size={16} />
          </button>
          {/* SECOND, and the order is still "nearest first": this computer, then another of yours,
            then a server you run, then ours. A paired desktop is nearer than a server — it is a
            machine in the same house — and it is the door somebody arrives at holding a link. */}
          {/* LISTED, AND WALKABLE SINCE 0.19.2 — `PAIRED_DOOR_AVAILABLE` in `doors.ts` carries what
            each of the three readings that blocked it answers with. The mark and the disabled
            state stay wired to that one line rather than being deleted with it: a door that
            cannot be walked says so at step one instead of at the third, and it would have to be
            rebuilt from nothing the next time that is true. */}
          <button
            type="button"
            className="door-tile oh-control oh-menu-item"
            disabled={!PAIRED_DOOR_AVAILABLE}
            onClick={() => onPick("host")}
          >
            <span className="door-name">{DOOR_COPY.doorHostName}</span>
            <span className="door-say" hidden={!compare}>{DOOR_COPY.doorHostSay(machineWord())}</span>
            {!compare && <span className="door-say">{DOOR_COPY.doorHostShort}</span>}
            {PAIRED_DOOR_AVAILABLE ? null : (
              <span className="door-unavailable">{DOOR_COPY.doorHostUnavailable}</span>
            )}
            <Icon name="fwd" size={16} />
          </button>
          <button
            type="button"
            className="door-tile oh-control oh-menu-item"
            onClick={() => onPick("server")}
          >
            <span className="door-name">{DOOR_COPY.doorServerName}</span>
            {!compare && <span className="door-say">{DOOR_COPY.doorServerShort}</span>}
            <span className="door-say" hidden={!compare}>
              <em>{DOOR_COPY.doorServerLead}</em> {DOOR_COPY.doorServerSay}
            </span>
            <Icon name="fwd" size={16} />
          </button>
          <button type="button" className="door-tile oh-control oh-menu-item" onClick={() => onPick("cloud")}>
            <span className="door-name">{DOOR_COPY.doorCloudName}</span>
            {!compare && <span className="door-say">{DOOR_COPY.doorCloudShort}</span>}
            <span className="door-say" hidden={!compare}>{DOOR_COPY.doorCloudSay}</span>
            <Icon name="fwd" size={16} />
          </button>
        </div>
      }
      acts={
        onCancel && (
          <Button kind="quiet" onPress={onCancel}>
            {DOOR_COPY.cancel}
          </Button>
        )
      }
      afterLine={
        <>
          <Button kind="quiet" size="s" controls={choices} expanded={compare}
            mark={compare ? "down" : "fwd"} onPress={() => setCompare(!compare)}>
            {DOOR_COPY.doorCompare}
          </Button>
          {compare && <p className="door-travel">{DOOR_COPY.doorsTravel}</p>}
        </>
      }
    >
      <Sentence size="xl" level={1} end="hot">
        {DOOR_COPY.chooserTitle}
      </Sentence>
      {notice && <p role="status">{notice}</p>}
    </Page>
  );
}

/**
 * SETTING THIS MACHINE UP ON ITS OWN — step one: what it costs, and what the other computer
 * held. A STEP BEFORE THE FORM because the next screen reads as ordinary setup and is not:
 * pressing through it discards the copy of the mail on this machine, reads the mailbox again
 * from the server, and makes this computer the organizer. Stated first, ending with what
 * is true: nothing on the mail server changes until somebody agrees to organize. THE
 * ROSTER IS THE USEFUL HALF: which mailboxes the other computer organized exists only in the
 * copy about to be discarded, so it is captured before the door moves and shown as a LIST
 * (no servers in the mirror — nothing to pre-fill). A read that FAILED says so, never "nothing".
 */
function TakeoverCard({
  roster,
  host,
  onContinue,
  onCancel,
}: {
  roster: { address: string; id: string }[] | null | undefined;
  host: string | null;
  onContinue: () => void;
  onCancel?: () => void;
}) {
  const machine = machineWord();
  const named = host ?? DOOR_COPY.doorHostName;
  return (
    <Page
      back={<ColdMark />}
      high
      acts={
        <>
          <Button kind="ink" size="l" onPress={onContinue}>
            {DOOR_COPY.serverContinue}
          </Button>
          {onCancel ? (
            <Button kind="quiet" size="l" onPress={onCancel}>
              {DOOR_COPY.cancel}
            </Button>
          ) : null}
        </>
      }
    >
      <Sentence size="xl" level={1} end="hot">
        {DOOR_COPY.takeoverLabel(machine)}
      </Sentence>
      <p>{DOOR_COPY.takeoverLead(machine, named)}</p>

      <h2 className="join-subhead">{DOOR_COPY.takeoverRoster(named)}</h2>
      {roster === undefined ? (
        <p className="join-hint">{DOOR_COPY.hostChecking}</p>
      ) : roster === null ? (
        /* THE READ FAILED. Its own sentence, and it points at the way forward rather than at the
           failure: the server can still be entered by hand, which is the next screen anyway. */
        <DoorRefusal>{DOOR_COPY.takeoverRosterUnknown(named)}</DoorRefusal>
      ) : (
        <>
          <ul className="join-roster">
            {roster.map((m) => (
              <li key={m.id}>{m.address}</li>
            ))}
          </ul>
          {/* ONLY WHEN THERE IS A REST. The next screen opens ONE mailbox, so a list of three says
              nothing about the other two unless this line does — and with one mailbox there is no
              "other" and the sentence would be about nothing. */}
          {roster.length > 1 ? (
            <p className="join-hint">{DOOR_COPY.takeoverRest(roster.length - 1)}</p>
          ) : null}
        </>
      )}
    </Page>
  );
}

/** Door one: the user's own mail server, opened from this machine. */
function LocalDoor({
  busy,
  problem,
  suggestion,
  authLinks = false,
  offer,
  trustOffer,
  onRetireOffer,
  onBack,
  onCancel,
  onSubmit,
}: {
  busy: boolean;
  problem: string | null;
  /** The host the last refusal named, or null. Offered as a press when there is a field for it. */
  suggestion: HostSuggestion | null;
  /** Google refused the password: its App Password links under the refusal. */
  authLinks?: boolean;
  /** The plaintext lines the last refusal offered (the Add form's consent), per transport. */
  offer: DoorConsent;
  /** The certificates of a server on this computer a refusal offered to trust, per transport. */
  trustOffer: TrustOffer;
  /** A server changed: the offer is about the old one and goes, with the ticks. */
  onRetireOffer: () => void;
  onBack: () => void;
  onCancel?: () => void;
  onSubmit: (fields: LocalDoorFields, consent: DoorConsent) => void;
}) {
  const [fields, setFields] = useState<LocalDoorFields>(EMPTY_LOCAL);
  const set = <K extends keyof LocalDoorFields>(key: K, value: LocalDoorFields[K]): void =>
    setFields((cur) => ({ ...cur, [key]: value }));
  /**
   * THE TICKS, and only the press made with one carries it (`enterLocalDoor`'s consent). The Add
   * form's rule: a consent is about ONE server, so a change to a server field or the provider
   * retires the offer and the ticks together; the address and the password do not.
   */
  const [plain, setPlain] = useState<DoorConsent>(NO_CONSENT);
  /** The fingerprint each trust line was ticked for — a changed certificate un-ticks its line. */
  const [trusted, setTrusted] = useState<TrustOffer>({});
  const retireConsent = (): void => {
    setPlain(NO_CONSENT);
    setTrusted({});
    onRetireOffer();
  };
  const setServer = <K extends "imapHost" | "imapPort" | "smtpHost" | "smtpPort">(
    key: K, value: LocalDoorFields[K],
  ): void => {
    set(key, value);
    retireConsent();
  };

  const chooseProvider = (id: string): void => {
    const chosen = providerById(id);
    retireConsent();
    setFields((cur) => ({
      ...cur,
      providerId: id,
      password: id === "microsoft" ? "" : cur.password,
      // The preset's own hosts, so the manual fields open pre-filled where there is
      // something to pre-fill — and, for the generic entry, which has nothing to
      // pre-fill with, whatever is already typed rather than two empty strings over it.
      // The previous choice decides whether the hosts in the form are the person's own
      // typing (keep) or a preset's (never carry into another provider's attempt).
      ...hostsFor(chosen, cur, cur.providerId ? providerById(cur.providerId) : null),
      imapPort: String(chosen.imap.port),
      smtpPort: String(chosen.smtp.port),
    }));
  };
  const addressFirst = useAddressFirst({
    address: fields.address,
    chosen: fields.providerId || null,
    choose: (id) => {
      if (id !== null) { chooseProvider(id); return; }
      retireConsent();
      setFields((cur) => ({ ...cur, providerId: "" }));
    },
  });

  const preset = useMemo(
    () => (fields.providerId ? providerById(fields.providerId) : null),
    [fields.providerId],
  );
  /* Hosts and ports are shown for the generic entry and hidden for the named ones. A named
     preset's host is a fact this app knows and the user does not have to; the "any other IMAP
     mailbox" entry is the one where nobody but them can supply it. */
  const mailboxes = useText("mailboxes");
  const microsoft = addressFirst.guess?.preset?.id === "microsoft" || preset?.id === "microsoft";
  const manual = preset?.manual === true;

  const picker = useText("providerPicker");
  const [bridge, setBridge] = useState(false);
  const proton = addressFirst.guess?.proton === true;
  useEffect(() => { setBridge(proton && !preset); }, [proton, preset]);

  /* One host on both legs: the one line covers both servers' consent. */
  const sameHost = sameServerHost(fields.imapHost, fields.smtpHost);

  return (
    <form
      className="way-door-form"
      onSubmit={(e) => {
        e.preventDefault();
        if (microsoft) return;
        onSubmit(fields, {
          ...plaintextClaims(offer, plain, sameHost),
          trust: trustClaims(trustOffer, trusted, sameHost),
        });
      }}
    >
      <Page
        high
        back={<Back onBack={onBack} disabled={busy} />}
        acts={
          <>
            {microsoft ? null : (
              <Button kind="ink" size="l" type="submit" disabled={busy}>
                {busy ? DOOR_COPY.localOpening : DOOR_COPY.localOpen}
              </Button>
            )}

            {onCancel ? (
              <Button kind="quiet" size="l" type="button" onPress={onCancel} disabled={busy}>
                {DOOR_COPY.cancel}
              </Button>
            ) : null}
          </>
        }
      >
        <Sentence size="xl" level={1} end="hot">
          {DOOR_COPY.localTitle}
        </Sentence>
        <div className="setup-fields">
          <FieldStack>
            {/* THE ADDRESS FIRST: an address at a preset's own domain chooses its tile. This door asks
          no server, so the table is the whole guess. */}
            <Field
              label={DOOR_COPY.localAddress}
              id="door-address"
              type="email"
              autoComplete="username"
              value={fields.address}
              onChange={(value) => set("address", value)}
            />
          </FieldStack>
          <ChoiceTiles
            label={picker("label")}
            options={[
              ...PROVIDERS.map((provider) => ({ value: provider.id, label: providerLabel(provider, picker) })),
              { value: "bridge", label: PROTON.label },
            ]}
            value={bridge && !proton ? "bridge" : (preset?.id ?? null)}
            onChange={(id) => {
              if (id === "bridge") {
                setBridge(!bridge);
                return;
              }
              setBridge(false);
              if (id === preset?.id) return;
              addressFirst.pick(id);
              chooseProvider(id);
            }}
          />
          <FieldStack>
            {bridge ? (
              <p className="join-hint">{picker("protonNoteDesktop", { other: picker("otherLabel") })}</p>
            ) : preset ? (
              <ProviderNote
                preset={preset}
                note={microsoft ? mailboxes("microsoftUnavailable") : undefined}
                showHelp={!microsoft}
              />
            ) : null}
            {microsoft ? null : (
              <>
                {/* The MAILBOX's password, often an app password: never the saved ohmail account password. */}
                <Field
                  label={DOOR_COPY.localPassword}
                  hint={preset?.id === "gmail" ? undefined : DOOR_COPY.localPasswordHint}
                  id="door-password"
                  type="password"
                  autoComplete="off"
                  value={fields.password}
                  onChange={(value) => set("password", value)}
                />
                <Details>
                  <p>{DOOR_COPY.localLead(machineWord())}</p>
                </Details>

                {manual ? (
                  <>
                    <FieldPair>
                      <Field
                        label={DOOR_COPY.localImapHost}
                        id="door-imap-host"
                        value={fields.imapHost}
                        onChange={(value) => setServer("imapHost", value)}
                      />
                      <Field
                        label={DOOR_COPY.localImapPort}
                        id="door-imap-port"
                        inputMode="numeric"
                        value={fields.imapPort}
                        onChange={(value) => setServer("imapPort", value)}
                      />
                    </FieldPair>
                    <FieldPair>
                      <Field
                        label={DOOR_COPY.localSmtpHost}
                        id="door-smtp-host"
                        value={fields.smtpHost}
                        onChange={(value) => setServer("smtpHost", value)}
                      />
                      <Field
                        label={DOOR_COPY.localSmtpPort}
                        id="door-smtp-port"
                        inputMode="numeric"
                        value={fields.smtpPort}
                        onChange={(value) => setServer("smtpPort", value)}
                      />
                    </FieldPair>
                    <Field
                      label={DOOR_COPY.localUser}
                      id="door-user"
                      autoComplete="off"
                      value={fields.user}
                      onChange={(value) => set("user", value)}
                    />
                  </>
                ) : null}

                {/* Untouched it stays unsaid: a door opened again over a mailbox keeps the name that mailbox has. */}
                <Field
                  label={mailboxes("senderNameLabel")}
                  hint={mailboxes("senderNameHint")}
                  id="door-name"
                  value={fields.displayName ?? ""}
                  onChange={(value) => set("displayName", value)}
                />

                {/* THE ADD FORM'S CONSENT, one line per transport the refusal offered it for, and its warning. */}
                <PlaintextConsent
                  id="door-plaintext"
                  offer={offer}
                  checked={plain}
                  sameHost={sameHost}
                  onChange={(k, on) => setPlain((v) => ({ ...v, [k]: on }))}
                />
                {/* A SERVER ON THIS COMPUTER WITH ITS OWN CERTIFICATE (Proton Mail Bridge): trusted by its fingerprint. */}
                <CertificateTrust
                  id="door-trust"
                  offer={trustOffer}
                  ticked={trusted}
                  sameHost={sameHost}
                  onChange={(k, sha256) => setTrusted((v) => ({ ...v, [k]: sha256 }))}
                />
                {/* ── THE REFUSAL, AND THE HOST IT NAMED, BESIDE THE BUTTON THAT WAS PRESSED ────────────
              `onUse` is passed ONLY while the host fields are on screen. Behind a named provider the
              host is this app's own fact and there is no field to fill, so the sentence names the
              host (as it did before this control existed) and no control presses into nothing. */}
                <DoorProblem
                  problem={problem}
                  suggestion={suggestion}
                  atPress
                  {...(manual
                    ? {
                        onUse: (named: HostSuggestion) =>
                          setServer(named.transport === "smtp" ? "smtpHost" : "imapHost", named.host),
                      }
                    : {})}
                />
                {problem && authLinks ? <ProviderHelpLinks preset={authHintPreset()} /> : null}
              </>
            )}
          </FieldStack>
        </div>
      </Page>
    </form>
  );
}

/**
 * DOOR TWO: a server the person runs, mirrored onto this machine. TWO PHASES IN ONE CARD,
 * and the first is not a formality: the address is asked for and PROVED before anything asks
 * for a password. Everything that can go wrong with a self-hosted address goes wrong at that
 * step — a typo, a machine not running ohmail, a certificate from an unknown authority — and
 * each becomes a sentence about the ADDRESS, not about credentials; four fields at once is
 * how somebody concludes their password is wrong when their server is not at that name. The
 * proof costs a real `engine_configure` (`configureSelfHostDoor` says why). NO browser
 * handoff on this arm (`self-host.ts`): the password-and-code form is the whole door here.
 */
function ServerDoor({
  busy,
  problem,
  suggestion,
  reached,
  notice = null,
  initialAddress,
  signInCause,
  caFile,
  onBack,
  onCancel,
  onProve,
  onSubmit,
}: {
  busy: boolean;
  problem: string | null;
  /**
   * The host the last refusal named, or null.
   *
   * Rendered through the same component the standalone door uses and with NO `onUse`: this card
   * asks for one server address rather than a pair of transports, so there is no field a
   * transport-scoped host belongs in. It is passed anyway because the two doors read one refusal
   * through one reader, and a screen that dropped the value here is how the two would drift apart
   * again the next time the engine learns to name something.
   */
  suggestion: HostSuggestion | null;
  /** The server the address step proved, or null while it has not been proved yet. */
  reached: string | null;
  /** The gate's line about what a sign-out left behind (`DoorChooser`'s `notice`), or nothing. */
  notice?: string | null;
  initialAddress: string;
  /** Why the sign-in is asked again, when the engine knows; the lead then says it. */
  signInCause: SignInCause;
  /** Where the shell reads the operator's certificate authority, or null when it named none. */
  caFile: string | null;
  onBack: () => void;
  onCancel?: () => void;
  onProve: (origin: string, address: string) => void;
  onSubmit: (address: string, password: string, totp: string) => void;
}) {
  const [origin, setOrigin] = useState(reached ?? "");
  const [address, setAddress] = useState(initialAddress);
  const [password, setPassword] = useState("");
  const [totp, setTotp] = useState("");
  const [resetProblem, setResetProblem] = useState(false);

  return (
    <form
      className="way-door-form"
      onSubmit={(e) => {
        e.preventDefault();
        if (reached === null) onProve(origin, address);
        else onSubmit(address, password, totp);
      }}
    >
      <Page
        high={reached !== null}
        back={<Back onBack={onBack} disabled={busy} />}
        acts={
          <>
            <Button kind="ink" size="l" type="submit" disabled={busy}>
              {busy
                ? reached === null
                  ? DOOR_COPY.serverChecking
                  : DOOR_COPY.signingIn
                : reached === null
                  ? DOOR_COPY.serverContinue
                  : DOOR_COPY.signIn}
            </Button>
            {reached !== null && (
              <Button
                kind="quiet"
                size="l"
                type="button"
                disabled={busy}
                onPress={() => {
                  setResetProblem(false);
                  void openServerPasswordReset(reached).catch(() => setResetProblem(true));
                }}
              >
                {DOOR_COPY.forgotPassword}
              </Button>
            )}

            {onCancel ? (
              <Button kind="quiet" size="l" type="button" onPress={onCancel} disabled={busy}>
                {DOOR_COPY.cancel}
              </Button>
            ) : null}
          </>
        }
      >
        <Sentence size="xl" level={1} end="hot">
          {DOOR_COPY.doorServerName}
        </Sentence>
        <div className="setup-fields">
          <FieldStack>
            {reached !== null && signInCause !== null && <p>{signInLead(signInCause)}</p>}
            {notice ? (
              <div className="join-note" role="status">
                {notice}
              </div>
            ) : null}

            <DoorProblem problem={problem} suggestion={suggestion} />
            {resetProblem && (
              <DoorRefusal>{DOOR_COPY.resetBrowserFailed}</DoorRefusal>
            )}

            {/* `type="text"` WITH `inputMode="url"`, and the pair is deliberate — this was `type="url"`
          and that was wrong twice over. A url-typed field is constraint-validated by the browser,
          which BLOCKS the submit and shows its own bubble ("Please enter a URL") in place of the
          sentence this door wrote, on exactly the inputs the sentence was written for. And its
          notion of a URL requires a scheme, so it refuses `ohmail.example.com` — the bare host this
          door goes out of its way to accept and complete to `https://`. The mode gives the same
          keyboard without either. Caught by the typo case below, which could not submit at all. */}
            <Field
              label={DOOR_COPY.serverOrigin}
              id="server-origin"
              type="text"
              inputMode="url"
              autoComplete="off"
              placeholder={DOOR_COPY.serverOriginPlaceholder}
              /* LOCKED once the server has answered. The engine is now configured for this address and
           the sign-in below goes to it; a field that could still be edited would let somebody type
           one server, prove it, then sign in believing they had reached another. Changing it is
           "Use a different server", which starts the address step again. */
              value={origin}
              onChange={reached === null ? setOrigin : undefined}
            />

            {reached === null ? (
              <>
                {/* Text, not `type="email"`, for the reason the address field above is text: this door's
              own refusals are the ones worth reading, and a constraint-validated field preempts
              them with a bubble. `inputMode` and `autoComplete` carry the keyboard and the
              autofill, which is what the type was doing that was worth keeping. */}
                <Field
                  label={DOOR_COPY.serverAddress}
                  id="server-address"
                  type="text"
                  inputMode="email"
                  autoComplete="username"
                  value={address}
                  onChange={setAddress}
                />
                {/* SAID BEFORE THE REFUSAL, not only after it. A self-hoster on a private name is
              GOING to hit this — their stack issues its own certificates, correctly — and a
              person who has already read what to do recognises the refusal instead of
              debugging it. The path is the shell's own, the file its launch composes and the
              engine's probe loads, so the hint and the refusal name one file. */}
                {/* TWO KEYS AROUND ONE CONSTANT. The file name is rendered as code and is not a word,
              so it is not a placeholder in a sentence — the sentence is split around it, and each
              half is translated on its own. */}
                <Details>
                  <p className="join-hint">
                    {caFile === null ? (
                      <>
                        {DOOR_COPY.serverCaHintBefore} <code>{OPERATOR_CA_FILE}</code>{" "}
                        {DOOR_COPY.serverCaHintAfter}
                      </>
                    ) : (
                      <>
                        {DOOR_COPY.serverCaPathBefore} <code>{caFile}</code> {DOOR_COPY.serverCaPathAfter}
                      </>
                    )}
                  </p>
                </Details>
              </>
            ) : (
              <>
                <p className="join-hint">{DOOR_COPY.serverReached(reached, address)}</p>
                <Field
                  label={DOOR_COPY.password}
                  id="server-password"
                  type="password"
                  autoComplete="current-password"
                  value={password}
                  onChange={setPassword}
                />
                <Field
                  label={DOOR_COPY.totpLabel}
                  id="server-totp"
                  inputMode="numeric"
                  autoComplete="one-time-code"
                  maxLength={6}
                  value={totp}
                  onChange={setTotp}
                />
              </>
            )}
          </FieldStack>
        </div>
      </Page>
    </form>
  );
}

/**
 * DOOR TWO: ANOTHER COMPUTER OF THE PERSON'S OWN, over their network or Tailscale. TWO
 * PHASES, `ServerDoor`'s shape — the link is PROVED before the token is spent: a pairing
 * link works ONCE. PHASE B SHOWS THE KEY: twelve characters of the fingerprint,
 * mono, beside where to find the same twelve on the other computer — the only thing between
 * "we reached something" and "we reached the machine you meant" where no authority vouches;
 * forty-three characters would be a ceremony nobody compares. A Tailscale origin carries no
 * pin — that sentence names the certificate instead. NO "paired" screen afterwards:
 * `AppShell` mounts and the Ohbox filling is the confirmation.
 */
function HostDoor({
  busy,
  problem,
  proved,
  refused,
  mismatch,
  pairedByKey,
  onSignOut,
  onBack,
  onCancel,
  onProve,
  onRetry,
  onSubmit,
}: {
  busy: boolean;
  problem: string | null;
  /** The last Pair was refused: Try again and Choose another way take the place of Pair and Back. */
  refused: boolean;
  onRetry: () => void;
  /** The link the first step proved, or null while it has not been proved yet. */
  proved: (HostLinkStep & { base: string }) | null;
  /**
   * The last redeem was refused because this machine holds mail from a DIFFERENT account on that
   * computer — so there is a way out, and it costs that mail. Offering the verb is the whole of
   * what this flag does; pressing it is the person's.
   */
  mismatch: boolean;
  pairedByKey: string | null;
  /** Given with the refusal that asks for it: signing out of the pairing this install has. */
  onSignOut: (() => void) | undefined;
  onBack: () => void;
  onCancel?: () => void;
  onProve: (text: string) => void;
  /** `startOver` is true only from the Start over control — never from the refusal itself. */
  onSubmit: (startOver: boolean) => void;
}) {
  const [text, setText] = useState("");

  return (
    <form
      className="way-door-form"
      onSubmit={(e) => {
        e.preventDefault();
        if (refused) onRetry();
        else if (proved === null) onProve(text);
        else onSubmit(false);
      }}
    >
      <Page
        high={proved !== null}
        material={
          <FieldStack>
            {/* A text field lets the engine explain malformed links. Once proved, the link must
                stay fixed to the identity being compared until the person goes back. */}
            <Field
              label={DOOR_COPY.hostLink}
              hint={proved === null ? DOOR_COPY.hostLinkHint : undefined}
              id="host-link"
              type="text"
              autoComplete="off"
              placeholder={DOOR_COPY.hostLinkPlaceholder}
              value={text}
              onChange={proved === null ? setText : undefined}
            />

            {(!proved || problem) && <p className="join-hint">{DOOR_COPY.hostAskLead}</p>}
            {proved && (
              <p className="join-hint">
                {DOOR_COPY.hostReached(proved.host ?? "")}{" "}
                {proved.link?.pin ? (
                  <>
                    {DOOR_COPY.hostReachedLanBefore}{" "}
                    <span className="host-key">{shortPin(proved.link.pin)}</span>{" "}
                    {DOOR_COPY.hostReachedLanAfter}
                  </>
                ) : (
                  DOOR_COPY.hostReachedTs(machineWord())
                )}
              </p>
            )}
            {proved?.link?.pin === null && pairedByKey !== null && !problem ? (
              <p className="join-hint">{DOOR_COPY.hostGivesUpKey(machineWord(), pairedByKey)}</p>
            ) : null}
            {onSignOut ? (
              <p className="join-hint">{DOOR_COPY.installSignOutConfirmWhyHost(machineWord(), pairedByKey ?? proved?.host ?? "")}</p>
            ) : null}
            {proved && !problem && (
              <Details>
                <p>{DOOR_COPY.hostPairLead(machineWord())}</p>
              </Details>
            )}
          </FieldStack>
        }
        back={
          <Back
            onBack={onBack}
            disabled={busy}
            label={refused ? DOOR_COPY.hostChooseAnother : DOOR_COPY.back}
          />
        }
        acts={
          <>
            <Button kind="ink" size="l" type="submit" disabled={busy}>
              {busy
                ? proved === null
                  ? DOOR_COPY.hostChecking
                  : DOOR_COPY.hostPairing
                : refused
                  ? DOOR_COPY.gateTryAgain
                  : proved === null
                    ? DOOR_COPY.hostCheck
                    : DOOR_COPY.hostPair}
            </Button>
            {/* ── THE WAY OUT OF THE ONE REFUSAL THAT HAS ONE ──────────────────────────────────
            Offered only after that refusal, and it is a GHOST rather than a second primary: it
            discards the mail this machine holds for the other account, so it must not read as
            the obvious next press. The sentence above it has already said what it costs and that
            a fresh link is needed; this is only the press.

            `type="button"`, so the form's own submit — Pair, the ordinary path — cannot be what
            fires it. That distinction is the whole safety of this control. */}
            {mismatch ? (
              <Button kind="quiet" size="l" type="button" disabled={busy} onPress={() => onSubmit(true)}>
                {busy ? DOOR_COPY.hostStartingOver : DOOR_COPY.hostStartOver}
              </Button>
            ) : null}

            {onSignOut ? (
              <Button kind="quiet" size="l" type="button" disabled={busy} onPress={onSignOut}>
                {DOOR_COPY.signOut}
              </Button>
            ) : null}

            {onCancel ? (
              <Button kind="quiet" size="l" type="button" onPress={onCancel} disabled={busy}>
                {DOOR_COPY.cancel}
              </Button>
            ) : null}
          </>
        }
      >
        <Sentence size="xl" level={1} end="hot">
          {DOOR_COPY.hostTitle}
        </Sentence>
        <HostedDoorProblem problem={problem} />
      </Page>
    </form>
  );
}

/**
 * A REFUSAL KIND, AS THE SENTENCE THE READER'S LANGUAGE HAS FOR IT. The map is HERE and the
 * decision in `doors.ts` because that module is reachable from the SERVED host client's
 * import graph and `desktopDoor` is window-only — a catalogue read there ships the namespace
 * to a phone or draws raw dotted keys (`desktop-messages.test.ts` caught exactly that). AN
 * UNKNOWN KIND IS NOT SILENCE: the eight kinds the engine can name get a translated
 * sentence; anything else gets the ENGINE's own words — the `guideKey` bargain — which
 * matters because the update flow makes "the engine is newer than this window" ordinary. The
 * last resort is the status line: "(409)" is a worse sentence, and better than a blank card.
 */
export function refusalSentence(refusal: HostRefusal, host: string): string {
  // The other computer's answer about this app, handed on by the engine: the update line's sentence.
  const answer = updateAnswerOf(refusal.status ?? 0, refusal.kind);
  if (answer !== null) return updateAnswerSentence(answer);
  const known = sentenceForKind(refusal.kind, host);
  if (known !== null) return known;
  if (refusal.message) return refusal.message;
  /* THE LAST RESORT IS THE STATUS LINE. A refusal with no kind, no message and no throw behind
     it still has to say something, and "(409)" is a worse sentence than the others and a better
     one than a blank card. */
  return DOOR_COPY.errorRefused(String(refusal.status ?? ""));
}

/** The window's own refusals plus the engine's, as one table. */
export function sentenceForKind(kind: HostLinkRefusal | string, host: string): string | null {
  switch (kind) {
    case "missing": return DOOR_COPY.hostLinkMissing;
    case "shape": return DOOR_COPY.hostLinkShape;
    case "cleartext": return DOOR_COPY.hostRefuseCleartext;
    case "no_pin": return DOOR_COPY.hostRefuseNoPin;
    case "pin_mismatch": return DOOR_COPY.hostRefusePinChanged;
    case "not_ohmail": return DOOR_COPY.hostRefuseNotOhmail(host);
    case "local": return DOOR_COPY.hostRefuseNotServing(host);
    case "managed": return DOOR_COPY.hostRefuseManaged;
    case "selfhost": return DOOR_COPY.hostRefuseServer(host);
    case "pairing_invalid": return DOOR_COPY.hostRefuseSpent;
    case "pair_link_spent": return DOOR_COPY.hostRefuseLinkUsed;
    case "pair_link_expired": return DOOR_COPY.hostRefuseLinkExpired;
    case "pair_link_revoked": return DOOR_COPY.hostRefuseLinkRevoked;
    case "status": return DOOR_COPY.hostRefuseNotAnswering(host);
    case "needs_setup": return DOOR_COPY.hostRefuseNotSetUp(host);
    case "refused": return DOOR_COPY.hostRefuseNothingListening(host);
    case "timeout": return DOOR_COPY.hostRefuseTimedOut(host);
    case "tls_name": return DOOR_COPY.hostRefuseCertName(host);
    case "tls_validity": return DOOR_COPY.hostRefuseCertDate(host);
    case "tls_trust": return DOOR_COPY.hostRefuseCertTrust(host);
    case "dns": return DOOR_COPY.hostRefuseUnknownName(host);
    case "no_certificate": return DOOR_COPY.hostRefuseNoIdentity(host);
    case "restart_required": return DOOR_COPY.hostRefuseRestartFirst(host);
    case "pair_account_mismatch": return DOOR_COPY.hostRefuseAccountMismatch(host);
    case "unreachable": return DOOR_COPY.hostRefuseUnreachable(host);
    case "invalid_pair_code": return DOOR_COPY.hostRefuseSpent;
    case "host_unreachable": return DOOR_COPY.hostRefuseUnreachable(host);
    case "host_refused":
    case "pair_refused": return DOOR_COPY.hostRefuseRefused(host);
    case "rate_limited": return DOOR_COPY.hostRefuseRateLimited(host);
    case "pair_account_unnamed": return DOOR_COPY.hostRefuseAccountUnnamed(host);
    case "already_signed_in": return DOOR_COPY.hostRefuseSignedIn;
    case "identity_pending": return DOOR_COPY.hostRefuseIdentityPending;
    case "unsupported_platform": return DOOR_COPY.hostRefuseUnsupportedPlatform(host);
    case "no_session_returned": return DOOR_COPY.hostRefuseNoSession(host);
    case "invalid_request": return DOOR_COPY.hostLinkShape;
    case "key_missing": return DOOR_COPY.hostRefuseKeyMissing(host);
    case "pairing_undone": return DOOR_COPY.hostRefusePairingUndone(host);
    /* NOT A DEFAULT SENTENCE. `null` is what sends the caller to the engine's own words; a
       catchall here would replace a true, specific refusal with a vague one. */
    default: return null;
  }
}

/**
 * Re-exported from `@trafficflow/core/pair-link`, where it moved when the PHONE grew the third
 * end of the comparison. It was written here; the rule now has to be one function across three
 * graphs (this window, the host's Devices pane, the phone's pairing confirmation), and the
 * desktop's own copy — "a device pairing over your network shows these characters before it
 * pairs" — is what makes that a contract rather than a tidiness. `DesktopDevices.tsx` imports it
 * from this module, so the name stays here and decides nothing.
 */
export { shortPin };

/**
 * Door three: a hosted ohmail account, mirrored onto this machine. TWO WAYS IN, the password
 * one first: the browser path needs a browser signed in to the account, which is not always
 * where somebody stands (a fresh machine, a first install) — offering it as the default puts
 * an extra step in the common case. The browser path hands the page a commitment the mail
 * engine on this machine invented, so the code the page mints is spendable only by this
 * install — which is what makes it safe to hand back over `ohmail://`, a scheme any program
 * may claim and which authenticates nobody. THE FIELD STAYS: a scheme handler can be missing
 * or silent, and the page shows the code as well as the button — both paths reach one request.
 */
function focusSignInField(field: HTMLInputElement | HTMLTextAreaElement | null) {
  field?.focus();
}

function CloudDoor({
  busy,
  problem,
  notice = null,
  signInOnly,
  signInCause = null,
  causeId,
  needsAddress = true,
  addressless = false,
  adopting = false,
  approvalActive = false,
  approvalWait = null,
  approvalOffered = true,
  onBack,
  onCancel,
  onSubmit,
  onSubmitCode,
  onOpenBrowser,
  onApprove,
  onStopApproval,
}: {
  busy: boolean;
  problem: string | null;
  /** The gate's line about what a sign-out left behind (`DoorChooser`'s `notice`), or nothing. */
  notice?: string | null;
  /** The door is already chosen; this is only the session coming back. */
  signInOnly?: boolean;
  signInCause?: SignInCause;
  causeId?: string;
  /** False when the engine is already configured: the browser approval reads no address. */
  needsAddress?: boolean;
  /**
   * THE FIRST-RUN DOOR: the browser press is the first thing on screen and asks nothing; the
   * address field lives only under "Sign in with a code instead" and the password form.
   */
  addressless?: boolean;
  /** The claim was adopted and the engine is being relaunched behind it. */
  adopting?: boolean;
  /** A browser approval is starting, waiting, or being cancelled. */
  approvalActive?: boolean;
  /** The approval's wait, or null when none is in flight. */
  approvalWait?: ApprovalWait | null;
  /** False once the hosted service has no approval door: the browser path is the code path. */
  approvalOffered?: boolean;
  onApprove?: (address: string) => void;
  onStopApproval?: () => void;
  onBack: () => void;
  onCancel?: () => void;
  onSubmit: (address: string, password: string, totp: string) => void;
  onSubmitCode: (address: string, code: string) => void;
  onOpenBrowser: (address: string) => void;
}) {
  const [address, setAddress] = useState("");
  const [password, setPassword] = useState("");
  const [totp, setTotp] = useState("");
  const [handoff, setHandoff] = useState("");
  const [browserCode, setBrowserCode] = useState("");
  const enterCode = approvalWait?.enterCode;
  const openAgain = approvalWait?.reopen && (
    <Button kind="quiet" size="l" type="button" onPress={approvalWait.reopen} disabled={busy}>
      {DOOR_COPY.cloudReopen}
    </Button>
  );
  useEffect(() => { if (!enterCode) setBrowserCode(""); }, [enterCode]);
  /** The sign-up press could not open a browser: said with the page's address. */
  const [joinProblem, setJoinProblem] = useState<string | null>(null);
  /* The first-run door opens ON the browser path; every other door opens on the password form. */
  const [viaBrowser, setViaBrowser] = useState(addressless);
  /** The browser path asks for a code only when chosen, or when the service has no approval door. */
  const [wantsCode, setWantsCode] = useState(false);
  /* A wait on screen is the browser path, including one resumed on a card that opened on the form. */
  const byApproval = (viaBrowser || Boolean(approvalWait)) && approvalOffered && !wantsCode
    && onApprove !== undefined;
  /* The switch names the path on screen: a wait resumed on the password card is the browser's. */
  const onBrowserPath = byApproval || viaBrowser;
  const canCreateAccount = !signInOnly && linksOutToBilling();

  /**
   * WHAT AN ACTIVATION NEEDS THAT AN ACTIVATION CANNOT CARRY: the address. The deep link
   * carries the code and nothing else — deliberately, since a link is composed by whatever
   * opened it; the address is this install's own answer, typed above, read through a ref so
   * the one live handler sees what is on screen now. `onSubmitCode` is in here for a sharper
   * reason than convenience: the parent's version decides whether the code goes to the
   * sign-in that reconfigures the engine or the one that does not, and a handler holding the
   * mounted-time version would take the first, restart the engine and discard the verifier
   * the code is bound to — the handoff fails with nothing on screen saying why.
   */
  const live = useRef({ address, viaBrowser, approvalActive, onSubmitCode });
  live.current = { address, viaBrowser, approvalActive, onSubmitCode };
  const form = useRef<HTMLFormElement | null>(null);
  /* A sign-in asked for again stands where the window was: the keyboard starts in it. */
  useEffect(() => {
    if (signInOnly) focusFirstControl(form.current);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- on arrival only
  }, []);

  /**
   * ANSWER THE SCHEME while this screen is the one on show. Registered once and cleared on
   * unmount — `native.ts` keeps a single shell-side listener for the life of the window and
   * swaps the handler behind it, because taking a listener off would cost a second core
   * permission this window is deliberately not granted. The code is put IN THE FIELD as well
   * as submitted: somebody who pressed a button in another application should see what
   * arrived, and if the sign-in is refused the value is already where they can retry with it.
   */
  useEffect(() => {
    const answer = (code: string): void => {
      /* Only on the branch that asked for it. A person who switched back to the password form has
         a password half-typed in front of them, and submitting a sign-in under them would be this
         screen acting on an event from another application. */
      if (!live.current.viaBrowser || live.current.approvalActive) return;
      setHandoff(code);
      live.current.onSubmitCode(live.current.address, code);
    };
    void onLinkCode(answer);
    return () => offLinkCode(answer);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- registered once; state is read
    // through `live` so the handler cannot go stale, and re-registering per render would swap the
    // shell's handler on every keystroke.
  }, []);

  return (
    <form
      className="way-door-form"
      ref={form}
      onSubmit={(e) => {
        e.preventDefault();
        if (byApproval) {
          if (enterCode && browserCode.length === 6) enterCode(browserCode);
          else if (!busy && !adopting && !approvalActive) onApprove?.(address);
        }
        else if (viaBrowser) onSubmitCode(address, handoff);
        else onSubmit(address, password, totp);
      }}
    >
      <Page
        high={!byApproval || signInOnly}
        line={
          byApproval &&
          !signInOnly &&
          !problem &&
          !joinProblem &&
          !approvalActive &&
          !approvalWait &&
          !adopting &&
          canCreateAccount
            ? DOOR_COPY.cloudApproveHint(machineWord())
            : undefined
        }
        back={<Back onBack={onBack} disabled={busy || adopting} />}
        acts={
          adopting ? null : (
            <>
              {byApproval ? (
                enterCode ? (
                  <Button size="l" type="submit" disabled={browserCode.length !== 6}>
                    {DOOR_COPY.cloudBrowserVerify}
                  </Button>
                ) : openAgain ?? (
                  <Button size="l" onPress={() => onApprove?.(address)} disabled={busy || approvalActive}>
                    {addressless ? DOOR_COPY.cloudUseBrowser : DOOR_COPY.cloudOpenBrowser}
                  </Button>
                )
              ) : (
                <Button size="l" type="submit" disabled={busy}>
                  {busy ? DOOR_COPY.signingIn : DOOR_COPY.signIn}
                </Button>
              )}
              {viaBrowser && !byApproval && (
                <Button kind="two" size="l" onPress={() => onOpenBrowser(address)} disabled={busy}>
                  {DOOR_COPY.cloudOpenBrowser}
                </Button>
              )}
              <Details key={byApproval ? "browser" : viaBrowser ? "code" : "password"} label={DOOR_COPY.cloudOtherWays}>
                <div className="cloud-ways">
                  {byApproval ? (
                    <Button kind="quiet" onPress={() => {
                      onStopApproval?.();
                      setWantsCode(true);
                    }}>
                      {addressless ? DOOR_COPY.cloudSignInWithCode : DOOR_COPY.cloudTypeCodeInstead}
                    </Button>
                  ) : viaBrowser && approvalOffered && onApprove ? (
                    <Button kind="quiet" onPress={() => setWantsCode(false)}>
                      {DOOR_COPY.cloudApproveInstead}
                    </Button>
                  ) : null}
                  <Button kind="quiet" disabled={busy} onPress={() => {
                    setPassword("");
                    setTotp("");
                    setHandoff("");
                    if (onBrowserPath) onStopApproval?.();
                    setViaBrowser(!onBrowserPath);
                  }}>
                    {onBrowserPath ? DOOR_COPY.cloudUsePassword : DOOR_COPY.cloudUseBrowser}
                  </Button>
                  {canCreateAccount && (
                    <div>
                      {DOOR_COPY.cloudNoAccount}{" "}
                      <Button kind="quiet" onPress={() => {
                        setJoinProblem(null);
                        void openWeb("join").catch(() => setJoinProblem(DOOR_COPY.cloudJoinNoBrowser(machineWord())));
                      }}>
                        {DOOR_COPY.cloudCreateAccount}
                      </Button>
                    </div>
                  )}
                  {!onBrowserPath && (
                    <Button kind="quiet" disabled={busy} onPress={() => {
                      setJoinProblem(null);
                      void openWeb("forgot-password").catch(() => setJoinProblem(DOOR_COPY.resetBrowserFailed));
                    }}>
                      {DOOR_COPY.forgotPassword}
                    </Button>
                  )}
                </div>
              </Details>
              {onCancel ? (
                <Button kind="quiet" size="l" type="button" onPress={onCancel} disabled={busy}>
                  {DOOR_COPY.cancel}
                </Button>
              ) : null}
            </>
          )
        }
      >
        <Sentence size="xl" level={1} end="hot">
          {byApproval && approvalWait && !enterCode && !adopting ? DOOR_COPY.cloudConfirm : DOOR_COPY.cloudTitle}
        </Sentence>
        <div className="setup-fields">
          <FieldStack>
            {signInOnly && <p id={causeId}>{signInLead(signInCause)}</p>}
            {notice ? (
              <div className="join-note" role="status">
                {notice}
              </div>
            ) : null}

            {!signInOnly && !canCreateAccount && !adopting && (
              <p className="join-hint">{DOOR_COPY.cloudSetupOnWeb}</p>
            )}
            <HostedDoorProblem problem={problem} />
            {joinProblem ? (
              <DoorRefusal>{joinProblem}</DoorRefusal>
            ) : null}

            {/* THE BROWSER APPROVAL READS NO ADDRESS on a door already chosen or on the first-run door,
          whose claim names the account; the overlay's fresh door still names the mailbox it will
          hold, labelled as that and never as a sign-in field. */}
            {byApproval && (!needsAddress || addressless) ? null : (
              <>
                <Field
                  label={byApproval ? DOOR_COPY.cloudAddressForDoor(machineWord()) : DOOR_COPY.cloudAddress}
                  id="cloud-address"
                  ref={focusSignInField}
                  type="email"
                  autoComplete="username"
                  value={address}
                  onChange={setAddress}
                />
              </>
            )}

            {byApproval ? (
              <>
                {/* From the adopted claim until the relaunched engine serves, one line and no press:
              the gate holds this screen, so the relaunch shows as the sign-in finishing. */}
                {adopting ? (
                  <p className="join-hint" role="status">
                    {DOOR_COPY.signingIn}
                  </p>
                ) : enterCode ? (
                  <>
                    <Field
                      label={DOOR_COPY.cloudBrowserCode}
                      id="cloud-browser-code"
                      ref={focusSignInField}
                      inputMode="numeric"
                      autoComplete="off"
                      maxLength={6}
                      value={browserCode}
                      onChange={(value) => setBrowserCode(value.replace(/\D/g, ""))}
                    />
                    {openAgain}
                    {approvalWait?.incorrect && <DoorRefusal>{DOOR_COPY.cloudBrowserRetry}</DoorRefusal>}
                  </>
                ) : approvalWait ? (
                  <p className="join-hint" role="status">
                    {approvalWait.deviceCode && (
                      <>
                        {DOOR_COPY.cloudApproveCode} <strong>{approvalWait.deviceCode}</strong>
                        <br />
                      </>
                    )}
                    {approvalWait.note === "busy"
                      ? DOOR_COPY.cloudApproveBusy
                      : approvalWait.note === "unreachable"
                        ? DOOR_COPY.cloudApproveUnreachable
                        : DOOR_COPY.cloudApproveWaiting}
                  </p>
                ) : approvalActive ? (
                  <p className="join-hint" role="status">{DOOR_COPY.cloudOpening}</p>
                ) : null}
              </>
            ) : viaBrowser ? (
              <>
                {/* THE FALLBACK STAYS ON SCREEN. See this component's header: a scheme handler can be
              missing or claimed by something that does nothing visible, and the page shows the
              code beside the button for exactly this. Nothing about typing it in has changed. */}
                <Field
                  label={DOOR_COPY.cloudHandoffLabel}
                  id="cloud-handoff"
                  /* NOT `one-time-code`: that is the authenticator field's autofill and offering an
               SMS or TOTP value here is a suggestion that cannot be right. */
                  autoComplete="off"
                  value={handoff}
                  onChange={setHandoff}
                />
                <p className="join-hint">{DOOR_COPY.cloudHandoffHint}</p>
                <Details>
                  <p>{DOOR_COPY.cloudBrowserHint}</p>
                </Details>
              </>
            ) : (
              <>
                <Field
                  label={DOOR_COPY.password}
                  id="cloud-password"
                  type="password"
                  autoComplete="current-password"
                  value={password}
                  onChange={setPassword}
                />

                <Field
                  label={DOOR_COPY.totpLabel}
                  id="cloud-totp"
                  inputMode="numeric"
                  autoComplete="one-time-code"
                  maxLength={6}
                  value={totp}
                  onChange={setTotp}
                />
              </>
            )}
          </FieldStack>
        </div>
      </Page>
    </form>
  );
}
