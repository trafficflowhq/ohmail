import { useLayoutEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { Dialog } from "@ohmail/ui/base";
import {
  useConnectForm,
  type ConnectForm as ConnectModel,
} from "@ohmail/app-logic/mailboxes/connect/use-connect-form";
import { NONE } from "../../host/contract.js";
import { useDraftLeave } from "../../host/use-draft-leave.js";
import { useTextLookup, type Text } from "../../text/index.js";
import type { ConnectFormProps, ConnectSubject } from "./contract.js";
import type { Drawn } from "./drawn.js";
import { DeviceSignIn } from "./DeviceSignIn.js";
import { Credentials, Head } from "./Fields.js";
import { Acts, Outcome, WaysOut } from "./Lines.js";
import { ManualSignIn } from "./ManualSignIn.js";
import { NameLeftOver } from "./NameLeftOver.js";
import { ProviderChoice } from "./ProviderChoice.js";
import { StandaloneCredentials } from "./StandaloneCredentials.js";
import { AGAIN, FORM_WORDS } from "./words.js";
import "./placement.css";

function editIsDirty(
  subject: ConnectSubject | null,
  typed: {
    displayName?: string;
    imapHost: string;
    imapPort: string;
    smtpHost: string;
    smtpPort: string;
    user: string;
  },
  secretTyped: boolean,
): boolean {
  const nameDirty =
    subject === null
      ? (typed.displayName ?? "") !== ""
      : (typed.displayName ?? "") !== (subject.displayName ?? "");
  return (
    secretTyped ||
    nameDirty ||
    [typed.imapHost, typed.imapPort, typed.smtpHost, typed.smtpPort, typed.user].some((value) => value !== "")
  );
}

/** What the mount hands the form's hook as it stands: the kept words, the guard, and whose letters these are. */
const handedBy = ({ kept, guard, sender }: ConnectFormProps["ask"]) => ({ kept, guard, sender });

/**
 * THE ONE CONNECT FORM. It stands where five forms stood: the join's mailbox step, the first run's, a further
 * mailbox, an edit of a connected one and its reconnect. What it sends and what it says are what those forms sent
 * and said; it draws them from the kit's parts alone.
 *
 * It is keyed by what it is opened for and by its mailbox: a changed mailbox is another form, and everything typed,
 * ticked and parked goes with the old one.
 */
export function ConnectForm(props: ConnectFormProps): ReactNode {
  const { purpose } = props.ask;
  const subject = purpose.kind === "edit" || purpose.kind === "reconnect" ? purpose.mailbox : null;
  return <Opened key={`${purpose.kind}:${subject?.id ?? ""}`} {...props} subject={subject} />;
}

function Opened({
  ask,
  door,
  factor,
  page,
  subject,
}: ConnectFormProps & { subject: ConnectSubject | null }): ReactNode {
  const text = useTextLookup();
  const kind = ask.purpose.kind;
  const words = useFormWords(kind, subject);
  const form = useConnectForm({
    purpose: kind,
    subject,
    door,
    deviceReady: ask.deviceReady,
    factor: factor !== NONE,
    ...handedBy(ask),
    onDone: ask.onDone,
    ...(ask.onCodeStarted ? { onCodeStarted: ask.onCodeStarted } : {}),
  });
  const step = useConnectStep(form, kind, page !== undefined);
  const { manual, hasManualStep, title, formNode } = step;
  const { filled, revision: passwordRevision } = form.passwordInput;
  const dirty = editIsDirty(subject, form.state.typed, filled);
  const revision = useMemo(() => [form.state.typed, passwordRevision], [form.state.typed, passwordRevision]);
  const holdLeave = ask.holdLeave;
  const leave = useDraftLeave(
    kind === "edit" && holdLeave !== undefined && dirty,
    (question) => holdLeave!(question),
    revision,
  );
  const leaveWords = text("away");
  const d: Drawn = {
    form,
    ask,
    door,
    subject,
    words,
    toProvider: step.toProvider,
    text,
    say: (word, values) => text(word.ns)(word.key, values),
  };

  /* An edit the shell cannot store has no form to draw, nor a reconnect at a provider whose sign-in does not run here. */
  if (subject !== null && door.edit === NONE) return null;
  if (subject?.signsIn === "provider" && kind === "reconnect" && form.way === null) return null;

  const instead = insteadOf(form, text("mailboxes"));
  if (instead !== null) return page ? page(instead.drawn, instead.back) : instead.drawn;
  if (page && step.choosing)
    return <ProviderChoice drawn={d} page={page} onPick={step.pick} returning={step.returning} />;
  const asking = form.asking;
  const standalone = page !== undefined && kind === "standalone" && !form.microsoftOnly;
  const material = (
    <div className="mbx-connect-part" data-page-filling-form={manual || standalone ? "" : undefined}>
      {leave.leaving ? (
        <Dialog
          open
          alert
          hot
          keysOn="cancel"
          title={leaveWords("leaveAsk")}
          onClose={leave.keep}
          confirm={{
            label: leaveWords("leaveDiscard"),
            onPress: () =>
              leave.discard(() => {
                form.password.current?.clear();
                ask.onDone({ kind: "left" });
              }),
          }}
          cancel={{ label: leaveWords("leaveKeep") }}
        />
      ) : null}
      {/* No address to post to and no named field: a press before the page's script sends nothing typed. */}
      <form
        className="mbx-connect-form"
        ref={formNode}
        onSubmit={(event) => {
          event.preventDefault();
          if (!hasManualStep || !form.preset?.manual || manual) form.submit();
        }}
      >
        {manual ? (
          <ManualSignIn d={d} back={page === undefined ? step.back : undefined} heading={title} />
        ) : standalone ? (
          <StandaloneCredentials d={d} />
        ) : (
          <>
            <Head
              d={d}
              hideProviders={page !== undefined}
              onManual={hasManualStep ? step.openManual : undefined}
            />
            {hasManualStep && form.preset?.manual ? null : <Credentials d={d} />}
          </>
        )}
        {standalone ? null : <Outcome d={d} />}
        {form.code?.kind === "ended" ? <DeviceSignIn result={form.code} stop={form.stopCode} /> : null}
        {hasManualStep && form.preset?.manual && !manual ? null : (
          <Acts d={d} manual={manual} atFoot={standalone} />
        )}
      </form>
      {/* The second factor, asked beside the form it unblocks and outside it: the dialog is a form of its own. */}
      {asking !== null && factor !== NONE
        ? factor({
            line: d.say(asking.verb === "test" && words.test ? words.test.factorLine : words.factorLine),
            onVerified: asking.onVerified,
            onCancel: asking.onCancel,
            onDiscarded: asking.onDiscarded,
          })
        : null}
      {manual ? null : <WaysOut d={d} />}
    </div>
  );
  return page ? page(material, step.back) : material;
}

/** What stands in place of the form: a sign-in's code while it runs, or a name to settle on the connected mailbox. */
function insteadOf(
  form: ConnectModel,
  words: Text,
): { readonly drawn: ReactNode; readonly back: () => void } | null {
  if (form.code?.kind === "shown" || form.code?.kind === "checking")
    return { drawn: <DeviceSignIn result={form.code} stop={form.stopCode} />, back: form.stopCode };
  if (form.nameLeft !== null)
    // The mailbox is connected, so the way back is on from here, the name having been said.
    return { drawn: <NameLeftOver left={form.nameLeft} words={words} />, back: form.nameLeft.keep };
  return null;
}

/**
 * The form's words, as it was opened: those of a refused password's exchange stay where the mailbox is mended from
 * another tab meanwhile, so the form is never swapped under what is typed.
 */
function useFormWords(kind: ConnectFormProps["ask"]["purpose"]["kind"], subject: ConnectSubject | null) {
  const [words] = useState(
    kind === "edit" && subject?.refused === true && subject.signsIn === "password" ? AGAIN : FORM_WORDS[kind],
  );
  return words;
}

function useConnectStep(
  form: ConnectModel,
  kind: ConnectFormProps["ask"]["purpose"]["kind"],
  paged: boolean,
) {
  const [showCredentials, setShowCredentials] = useState(form.signInReturnedWithoutConnection);
  const [manualOpen, setManualOpen] = useState(() => form.state.typed.byHand);
  const hasManualStep = kind === "join" || kind === "firstRun";
  const manual = manualOpen && form.preset?.manual === true;
  const choosing = !showCredentials || (manualOpen && !manual && !form.microsoftOnly);
  const title = useRef<HTMLHeadingElement>(null);
  const returning = useRef(false);
  const formNode = useRef<HTMLFormElement>(null);
  useLayoutEffect(() => {
    if (paged && choosing) return;
    if (manual) title.current?.focus();
    else if (returning.current) {
      returning.current = false;
      formNode.current?.querySelector<HTMLButtonElement>('button[aria-pressed="true"]')?.focus();
    } else if (paged && kind !== "standalone") formNode.current?.querySelector("input")?.focus();
  }, [choosing, kind, manual, paged]);
  const back = () => {
    if (paged && (form.busy || form.state.leaving || form.asking)) return;
    form.password.current?.clear();
    form.passwordChanged(false);
    returning.current = true;
    setManualOpen(false);
    setShowCredentials(false);
  };
  return {
    manual,
    hasManualStep,
    title,
    formNode,
    back,
    choosing,
    returning,
    openManual: () => setManualOpen(true),
    toProvider: (id: string) => {
      form.choose(id);
      setManualOpen(false);
      setShowCredentials(true);
    },
    pick: (isManual: boolean) => {
      setManualOpen(hasManualStep && isManual);
      setShowCredentials(true);
    },
  };
}
