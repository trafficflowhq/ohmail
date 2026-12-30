/**
 * THE SECOND FACTOR, ASKED AGAIN: one dialog, the same in every place that parks a verb behind it. It asks for a factor
 * the account has (a passkey where this browser can run the ceremony, the one-time code otherwise, a recovery code
 * "instead"), says the place's own line about what happens the moment it verifies, and hands the place one answer:
 * verified, cancelled, discarded (a factor that landed after Cancel), or the window's account gone from this browser.
 * Mounted means open. Its words are outside the document's first cut, so until they have arrived it waits wordless.
 */
import {
  useCallback,
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
  type FormEvent,
  type ReactNode,
  type RefObject,
} from "react";
import { Button, Dialog, Field, RefusalLine } from "@ohmail/ui/base";
import { useText, type Text } from "../../text/index.js";
import { useSentCode } from "../stage/spent-code.js";
import { useCeremonyGeneration } from "./ceremony-generation.js";
import type { StepUpDoor, StepUpFactor, StepUpFactors, StepUpProps, StepUpRefusal } from "./door.js";
import "./placement.css";

const TITLE: Readonly<Record<StepUpFactor, string>> = {
  passkey: "titlePasskey",
  code: "titleCode",
  recovery: "titleRecovery",
};
const INSTEAD: Readonly<Record<StepUpFactor, string>> = {
  passkey: "usePasskey",
  code: "useCode",
  recovery: "useRecovery",
};
const SAID: Readonly<Record<"slowed" | "bad_code" | "bad_passkey" | "bad_recovery" | "refused", string>> = {
  slowed: "slowed",
  bad_code: "badCode",
  bad_passkey: "badPasskey",
  bad_recovery: "badRecovery",
  refused: "refused",
};
const WAYS: readonly StepUpFactor[] = ["passkey", "code", "recovery"];

/** A refusal in the reader's words: the lock with its minutes, each other word its own sentence, the shell's as said. */
function sentenceOf(refusal: StepUpRefusal, t: Text): string {
  if (refusal.word === "said" || refusal.word === "owner_absent") return refusal.said;
  if (refusal.word === "locked") return t("locked", { minutes: refusal.minutes });
  return t(SAID[refusal.word]);
}

/** The kit's dialog draws the closing dot itself: the catalogue's sentence is handed in without its full stop. */
const withoutStop = (sentence: string): string => (sentence.endsWith(".") ? sentence.slice(0, -1) : sentence);

/** Where the read's answer goes: the factors and the way to start with, or the refusal said. */
interface FactorsHeard {
  factors(factors: StepUpFactors): void;
  factor(factor: StepUpFactor): void;
  refusal(refusal: StepUpRefusal): void;
}

/**
 * One read of the factors, as the dialog opens: the door a place hands, and where its answer goes, are the ones of
 * the dialog's first draw, for the dialog's life. An absent owner ends the ceremony first, so a factor already on its
 * way runs nothing the place parked, and the place is handed back.
 */
function useFactorsOnOpen(
  door: StepUpDoor,
  hands: { readonly current: StepUpProps },
  end: () => void,
  heard: FactorsHeard,
): void {
  const opened = useRef({ door, heard });
  useEffect(() => {
    let live = true;
    const { door: first, heard: to } = opened.current;
    void first.factors().then((read) => {
      if (!live) return;
      if (read.ok) {
        to.factors(read.factors);
        to.factor(read.factors.passkey ? "passkey" : "code");
        return;
      }
      if (read.refusal.word === "owner_absent" && hands.current.onOwnerAbsent) {
        end();
        hands.current.onOwnerAbsent();
        return;
      }
      to.refusal(read.refusal);
    });
    return () => {
      live = false;
    };
  }, [end, hands]);
}

/** What the dialog asks under its title: the factor's own field, or the passkey's refusal. */
function Asked(p: {
  t: Text;
  factor: StepUpFactor;
  said: string | null;
  describedBy: string | undefined;
  typed: string;
  type: (typed: string) => void;
  field: RefObject<HTMLInputElement | HTMLTextAreaElement | null>;
  submit: () => void;
}): ReactNode {
  const { t, factor, said } = p;
  if (factor === "passkey") return said === null ? null : <RefusalLine alert>{said}</RefusalLine>;
  const submit = (event: FormEvent) => {
    event.preventDefault();
    p.submit();
  };
  return (
    <form className="way-step-up-form" onSubmit={submit}>
      <Field
        ref={p.field}
        label={t(factor === "code" ? "codeLabel" : "recoveryLabel")}
        value={p.typed}
        onChange={p.type}
        autoComplete={factor === "code" ? "one-time-code" : "off"}
        /* As the prompt it replaced: an authenticator's code opens the number pad, and each code has its length. */
        inputMode={factor === "code" ? "numeric" : undefined}
        maxLength={factor === "code" ? 10 : 64}
        aria-describedby={p.describedBy}
        refusal={said ?? undefined}
        refusalAlert
      />
    </form>
  );
}

function FactorDetail({ id, line, hint }: { id: string; line: string; hint?: string }) {
  return (
    <>
      <p id={id} className="oh-text oh-dialog-line">
        {line}
      </p>
      {hint ? (
        <p id={`${id}-hint`} className="oh-text oh-field-hint">
          {hint}
        </p>
      ) : null}
    </>
  );
}

/** The other ways to the same answer, under the answers: one quiet button each, for a factor the account has. */
function waysOf(t: Text, instead: readonly StepUpFactor[], use: (way: StepUpFactor) => void): ReactNode {
  return instead.length === 0
    ? undefined
    : instead.map((way) => (
        <Button key={way} kind="quiet" size="s" onPress={() => use(way)}>
          {t(INSTEAD[way])}
        </Button>
      ));
}

function hasNoFactors(factors: StepUpFactors | null): boolean {
  return factors !== null && !factors.passkey && !factors.code && !factors.recovery;
}

interface Approval {
  automatic: boolean;
  confirm: string;
  deny: string;
  onDeny(): void;
}

/** A pending sign-in already has a page. Ask there and leave the request details in view. */
function ApprovalFactor(p: {
  approval: Approval;
  title: string;
  label: string;
  cancel: string;
  ready: boolean;
  press(): void;
  leave(): void;
  field: ReactNode;
  ways: ReactNode;
}) {
  return (
    <div
      className="way-approval-factor"
      role={p.approval.automatic ? "group" : "dialog"}
      aria-label={p.title}
      onKeyDown={(event) => {
        if (event.key === "Escape" && !event.nativeEvent.isComposing) p.leave();
      }}
    >
      {p.field}
      <div className="way-approval-buttons">
        <Button size="l" disabled={!p.ready} onPress={p.press}>
          {p.label}
        </Button>
        <Button size="l" kind="two" onPress={p.approval.onDeny}>
          {p.approval.deny}
        </Button>
        {!p.approval.automatic && (
          <Button kind="quiet" onPress={p.leave}>
            {p.cancel}
          </Button>
        )}
      </div>
      {p.ways && <div className="way-approval-buttons">{p.ways}</div>}
    </div>
  );
}

type Props = StepUpProps & { door: StepUpDoor; line?: string; noFactor?: ReactNode; approval?: Approval };

function useStepUp(props: Props) {
  const { door, noFactor } = props;
  const t = useText("stepUp");
  /**
   * THE CEREMONY'S GENERATION: Cancel, Esc, the scrim and leaving end it before the place hears anything, so a factor
   * already in flight acts on nothing; each press captures it before its first wait and is let through at one door.
   */
  const ceremony = useCeremonyGeneration();
  /* The place's latest answers: a factor that lands late calls what the place hands now, never a stale closure. */
  const hands = useRef<StepUpProps>(props);
  useLayoutEffect(() => {
    hands.current = props;
  });
  /* Leaving ends it as Cancel does: a factor landing after that runs nothing the place parked. */
  const { end } = ceremony;
  useLayoutEffect(() => () => end(), [end]);
  const [factors, setFactors] = useState<StepUpFactors | null>(null);
  /* While the factors are unknown the code field stands, never the passkey button. */
  const [factor, setFactor] = useState<StepUpFactor>("code");
  const [typed, setTyped] = useState("");
  const [busy, setBusy] = useState(false);
  const [refusal, setRefusal] = useState<StepUpRefusal | null>(null);
  const detail = useId();
  const field = useRef<HTMLInputElement | HTMLTextAreaElement | null>(null);
  const sentCode = useSentCode(field);
  const over = useCallback((): void => {
    end();
    sentCode.touched();
  }, [end, sentCode]);
  useFactorsOnOpen(door, hands, over, { factors: setFactors, factor: setFactor, refusal: setRefusal });

  /* A code's field takes the keys as its way appears; the kit's dialog has put them on its first button by then. */
  // On the approval page the device and the warning must be read before the field.
  const inlineApproval = !!props.approval;
  useEffect(() => {
    if (!inlineApproval) field.current?.focus();
  }, [factor, inlineApproval]);
  /** The one way out: the ceremony ends first, and only then does the place get its page back. */
  const leave = useCallback((): void => {
    over();
    hands.current.onCancel();
  }, [over]);
  const alternative = hasNoFactors(factors) ? noFactor : undefined;
  const ready = !alternative && (factor === "passkey" || typed.trim().length > 0);
  /* One check at a time, whatever the draw has caught up with: a second press while one is on its way sends nothing. */
  const checking = useRef(false);
  const press = (): void => {
    if (checking.current || !ready) return;
    checking.current = true;
    setBusy(true);
    setRefusal(null);
    // BEFORE the first wait: this press belongs to the ceremony it started in.
    const gen = ceremony.begin();
    sentCode.sent();
    void door.verify(factor, factor === "passkey" ? "" : typed).then((out) => {
      checking.current = false;
      if (out.ok) {
        setTyped("");
        // THE ONE DOOR. A factor that lands after Cancel runs no parked verb, and the place says so.
        if (!ceremony.claim(gen)) {
          setBusy(false);
          hands.current.onDiscarded();
          return;
        }
        if (props.approval) hands.current.onVerified(factor);
        else hands.current.onVerified();
        return;
      }
      // A refused factor ends the ceremony: a second answer cannot act either.
      end();
      setBusy(false);
      if (out.refusal.word === "owner_absent" && hands.current.onOwnerAbsent) {
        hands.current.onOwnerAbsent();
        return;
      }
      setRefusal(out.refusal);
      sentCode.refused(factor, out.refusal.word);
    });
  };
  const type = (text: string): void => {
    sentCode.touched();
    setTyped(text);
  };
  const use = (way: StepUpFactor): void => {
    sentCode.touched();
    setFactor(way);
    setTyped("");
    setRefusal(null);
  };
  /* The factors can arrive before the words. */
  if (!t.has(TITLE.code)) return null;
  const said = refusal === null ? null : sentenceOf(refusal, t);
  const instead = factors === null ? [] : WAYS.filter((way) => way !== factor && factors[way]);
  const control =
    alternative ??
    (factor === "passkey" && said === null ? undefined : (
      <Asked
        t={t}
        factor={factor}
        said={said}
        describedBy={props.approval ? undefined : factor === "code" ? `${detail} ${detail}-hint` : detail}
        typed={typed}
        type={type}
        field={field}
        submit={press}
      />
    ));
  const ways = waysOf(t, instead, use);
  const label = busy
    ? t("working")
    : factor === "passkey"
      ? t("passkey")
      : (props.approval?.confirm ?? t("verify"));
  return { t, factor, label, control, ways, detail, ready, press, leave };
}

export function StepUpDialog(props: Props): ReactNode {
  const step = useStepUp(props);
  if (!step && props.approval)
    return (
      <div className="way-approval-buttons">
        <Button kind="two" size="l" onPress={props.approval.onDeny}>
          {props.approval.deny}
        </Button>
      </div>
    );
  if (!step) return <div className="way-live" aria-busy="true" />;
  const { t, factor, label, control, ways, detail, ready, press, leave } = step;
  if (props.approval)
    return (
      <ApprovalFactor
        approval={props.approval}
        title={t(TITLE[factor])}
        label={label}
        cancel={t("cancel")}
        ready={ready}
        press={press}
        leave={leave}
        field={control}
        ways={ways}
      />
    );
  return (
    <Dialog
      key={factor}
      open
      onClose={leave}
      inline={props.inline}
      returnFocus={props.returnFocus}
      title={withoutStop(t(TITLE[factor]))}
      hot
      confirm={{
        label,
        onPress: press,
        /* Never off while it works: a button that turns off drops the keys out of the dialog, and Esc would then cancel
           nothing while the factor is on its way. It says it is working and takes no second press instead. */
        disabled: !ready,
        keyHint: "↵",
      }}
      cancel={{ label: t("cancel"), keyHint: "Esc" }}
      under={ways}
    >
      {control}
      <FactorDetail
        id={detail}
        line={props.line ?? t("door")}
        hint={factor === "code" ? t("codeHint") : undefined}
      />
    </Dialog>
  );
}
