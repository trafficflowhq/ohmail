import type { ReactNode } from "react";
import { Button, RefusalLine } from "@ohmail/ui/base";
import { SettingActs, SettingNote } from "@ohmail/ui/mail";
import { authHintPreset, authHintWantsLinks } from "@ohmail/app-logic/mailboxes/connect/providers";
import { helpFacts } from "@ohmail/app-logic/mailboxes/connect/use-connect-form";
import { useRefusalAtThePress } from "@ohmail/app-logic/press/refusal-at-the-press";
import { NONE } from "../../host/contract.js";
import type { Drawn } from "./drawn.js";
import { MicrosoftApproval } from "./MicrosoftApproval.js";
import { ProviderHelp } from "./ProviderNote.js";
import { sentenceOf } from "./sentence.js";
import { Tested } from "./Tested.js";
import { EDIT_WORDS } from "./words.js";

/**
 * WHAT THE LAST PRESS CAME BACK WITH: what a test proved; the refusal, standing at the press with everything typed
 * above it; a settled outcome that is no fault, said calmly; and the two offers a refusal can carry, each one press
 * that fills fields and sends nothing. The caller's own sentence (whose browser this is) stands before the form's.
 */
export function Outcome({ d }: { d: Drawn }): ReactNode {
  const { form, ask, door, words, say, text } = d;
  const { state } = form;
  const guarded = ask.guard?.said ?? null;
  const shown = guarded ?? (state.shown === null ? null : sentenceOf(state.shown.said, text));
  const calm = guarded === null && state.shown?.calm === true;
  /* The refusal is brought into view and takes the keys; one that asks for a blank leaves them to that blank. */
  const saidAt = useRefusalAtThePress<HTMLParagraphElement>(
    shown !== null && !calm ? shown : null,
    guarded !== null || state.shown?.wants === undefined,
  );
  /* Microsoft's administrators approve by a link of its own; Google's sentence says all there is to do. */
  const said = state.shown?.said;
  const ofGoogle = said !== undefined && "key" in said && said.key === "oauth_google_admin_consent_required";
  const needsApproval = guarded === null && state.lastReason === "admin_consent_required" && !ofGoogle;
  const approval = door.signIn === NONE ? undefined : door.signIn.microsoftApproval;
  const picker = text("providerPicker");
  const suggestion = guarded === null ? state.suggestion : null;
  const offers = guarded === null ? state.shown?.offers : undefined;
  const way =
    suggestion !== null
      ? {
          label: text("mailboxes")("useSuggestedHost", { host: suggestion.host }),
          onPress: form.takeSuggestion,
        }
      : offers?.kind === "servers"
        ? { label: picker("discoveredUse"), onPress: form.takeFound }
        : offers?.kind === "provider"
          ? {
              label: text("mailboxes")("useProvider", { provider: offers.label }),
              onPress: () => d.toProvider(offers.id),
            }
          : undefined;
  const servers =
    form.found && offers === undefined
      ? [
          form.found.imap ? `IMAP ${form.found.imap}` : null,
          form.found.smtp ? `SMTP ${form.found.smtp}` : null,
        ]
          .filter(Boolean)
          .join(", ")
      : null;
  return (
    <>
      {state.tested !== null ? <Tested ok={state.tested} onboarding={text("onboarding")} /> : null}
      {form.waits ? (
        <div role="status">
          <SettingNote>
            {picker("lookingUp", { domain: state.typed.address.trim().split("@").pop() ?? "" })}
          </SettingNote>
        </div>
      ) : null}
      {form.longWait && words.test ? <SettingNote>{say(words.test.waitingLong)}</SettingNote> : null}
      {shown === null ? null : calm ? (
        /* A settled outcome that is no fault is a status; a refusal is an alert, as the shipped forms said both. */
        <div role="status">
          <SettingNote>{shown}</SettingNote>
        </div>
      ) : (
        <>
          <RefusalLine alert start ref={saidAt} way={way}>
            {shown}
          </RefusalLine>
          {needsApproval ? <MicrosoftApproval read={approval} /> : null}
          {state.authHint !== null && authHintWantsLinks(state.authHint) ? (
            <ProviderHelp preset={authHintPreset()} picker={picker} />
          ) : null}
          {/* The provider refused the password where its own sign-in runs: the way that works, one press. */}
          {form.signInInstead && words.signInInstead ? (
            <SettingActs>
              <Button kind="two" disabled={form.busy !== null || state.leaving} onPress={form.signIn}>
                {form.insteadProvider === "google"
                  ? say({ ns: "mailboxes", key: "googleContinue" })
                  : say(words.signInInstead)}
              </Button>
            </SettingActs>
          ) : null}
        </>
      )}
      {servers !== null ? (
        <>
          <SettingNote>{picker("discoveredHosts", { servers })}</SettingNote>
          <SettingActs>
            <Button kind="two" size="s" onPress={form.takeFound}>
              {picker("discoveredUse")}
            </Button>
          </SettingActs>
        </>
      ) : null}
    </>
  );
}

/** The presses of the credential fields: the one that sends, the test where this mount has one, an edit's way back. */
export function Acts({ d, manual, atFoot }: { d: Drawn; manual?: boolean; atFoot?: boolean }): ReactNode {
  const { form, ask, subject, words, say } = d;
  // A sign-in way has its own press; only an edit of such a mailbox's name sends through these.
  if (
    form.microsoftOnly ||
    (form.way !== null && form.facts.purpose !== "edit") ||
    (subject === null && form.preset === null)
  )
    return null;
  const { busy } = form;
  const submit =
    busy === "connect" || busy === "edit"
      ? say(words.working)
      : manual
        ? d.text("join")("manualConnect")
        : say(words.submit);
  const off = !form.ready || busy !== null || form.asking !== null;
  const actions = (
    <SettingActs>
      <Button
        type="submit"
        size="l"
        disabled={off}
        label={manual ? submit : undefined}
        keyHint={manual ? "↵" : undefined}
      >
        {submit}
      </Button>
      {words.test && d.door.probe !== NONE ? (
        <Button kind="two" size="l" disabled={off} onPress={form.test}>
          {busy === "test" && !form.state.moved
            ? say(words.test.waiting, { host: form.hosts.imap })
            : say(form.state.tested !== null ? words.test.again : words.test.press)}
        </Button>
      ) : null}
      {subject !== null ? (
        <Button kind="quiet" onPress={() => ask.onDone({ kind: "left" })}>
          {say(EDIT_WORDS.cancel)}
        </Button>
      ) : null}
    </SettingActs>
  );
  if (manual || atFoot) return <div data-page-form-submit="">{actions}</div>;
  if (subject === null || form.insteadProvider === null) return actions;
  // The mailbox has a password and its provider signs people in here: the second way, for this mailbox alone.
  return (
    <>
      {actions}
      <SettingActs>
        <Button kind="quiet" disabled={busy !== null || form.state.leaving} onPress={form.signIn}>
          {d.text("mailboxes")(form.insteadProvider === "google" ? "googleContinue" : "oauthContinue")}
        </Button>
      </SettingActs>
    </>
  );
}

/** The ways out a mount hands in: later, and a mail to support that carries the tile's id and a closed word alone. */
export function WaysOut({ d, showLater = true }: { d: Drawn; showLater?: boolean }): ReactNode {
  const { ask, form, text } = d;
  const later = showLater ? ask.later : undefined;
  if (!later && !ask.help) return null;
  const join = text("join");
  return (
    <SettingActs>
      {later ? (
        <Button kind="quiet" onPress={later}>
          {join("later")}
        </Button>
      ) : null}
      {ask.help ? (
        <Button kind="quiet" onPress={() => ask.help?.(helpFacts(form))}>
          {join("mailboxWriteUs")}
        </Button>
      ) : null}
    </SettingActs>
  );
}
