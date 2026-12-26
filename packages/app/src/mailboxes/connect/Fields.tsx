import type { ReactNode } from "react";
import { Button, Field, FieldStack, RadioLines } from "@ohmail/ui/base";
import { SettingActs, SettingNote } from "@ohmail/ui/mail";
import { displayAddress } from "@ohmail/app-logic/text/idn";
import { Consents } from "./Consents.js";
import type { Drawn } from "./drawn.js";
import { PasswordField } from "./PasswordField.js";
import { GmailPasswordGuide, ProviderNote } from "./ProviderNote.js";
import { otherTileName, ProviderTiles } from "./ProviderTiles.js";
import { ServerFields } from "./ServerFields.js";
import { SignInWay } from "./SignInWay.js";
import { useWantedKeys } from "./wanted.js";
import { EDIT_WORDS } from "./words.js";

export function Username({ d }: { d: Drawn }) {
  const { form, words, say } = d;
  const { typed } = form.state;
  return words.user ? (
    <Field
      label={say(words.user)}
      value={typed.user}
      placeholder={typed.address || (words.userPlaceholder ? say(words.userPlaceholder) : undefined)}
      onChange={(value) => form.type("user", value)}
    />
  ) : null;
}
/** The name the mailbox's letters carry: one field on every mount, with the words of that mount. */
export function SenderName({ d: { form, words, say } }: { d: Drawn }): ReactNode {
  const at = useWantedKeys<HTMLInputElement | HTMLTextAreaElement>(form.state.shown, "displayName");
  return words.name ? (
    <Field
      ref={at}
      label={say(words.name.label)}
      hint={say(words.name.hint)}
      value={form.senderName}
      onChange={(value) => form.type("displayName", value)}
    />
  ) : null;
}
export function Head({
  d,
  hideProviders = false,
  onManual,
}: {
  d: Drawn;
  hideProviders?: boolean;
  onManual?: (() => void) | undefined;
}): ReactNode {
  const { form, subject, words, say, text } = d;
  const picker = text("providerPicker");
  const addressAt = useWantedKeys<HTMLInputElement | HTMLTextAreaElement>(form.state.shown, "address");
  if (subject !== null)
    return (
      <>
        <SettingNote>{say(words.address, { address: displayAddress(subject.address) })}</SettingNote>
        {form.way === null && words.lead ? (
          <SettingNote>{say(form.appPasswordSubject ? EDIT_WORDS.leadAppPassword : words.lead)}</SettingNote>
        ) : null}
      </>
    );
  const { typed } = form.state;
  const instead =
    form.way !== null
      ? text("mailboxes")(form.way.provider === "google" ? "googleOauthNote" : "microsoftOauthNote")
      : form.codeElsewhere && words.codeElsewhere
        ? say(words.codeElsewhere)
        : form.microsoftOnly
          ? text("mailboxes")("microsoftUnavailable")
          : null;
  return (
    <>
      {words.lead ? <SettingNote>{say(words.lead)}</SettingNote> : null}
      {words.note && !form.microsoftOnly ? <SettingNote>{say(words.note)}</SettingNote> : null}
      <FieldStack>
        <Field
          ref={addressAt}
          label={say(words.address)}
          type="email"
          value={typed.address}
          onChange={(value) => form.type("address", value)}
          onLeave={form.lookUp}
          onEnter={form.lookUp}
        />
      </FieldStack>
      {form.looking ? (
        <SettingNote>
          {picker("lookingUp", { domain: typed.address.trim().split("@").pop() ?? "" })}
        </SettingNote>
      ) : null}
      {hideProviders ? null : (
        <ProviderTiles form={form} picker={picker} bridgeHere={d.door.localServerWait} onManual={onManual} />
      )}
      {hideProviders && form.bridged ? (
        <SettingNote>
          {picker(d.door.localServerWait ? "protonNoteDesktop" : "protonNote", {
            other: otherTileName(picker, true),
          })}
        </SettingNote>
      ) : null}
      {form.preset &&
      !(form.microsoftOnly && form.readingWays) &&
      !(form.preset.id === "gmail" && form.way !== null) ? (
        <ProviderNote
          preset={form.preset}
          picker={picker}
          instead={instead}
          help={form.way === null && !form.microsoftOnly}
        />
      ) : null}
    </>
  );
}
function EditFields({ d, nameOnly = false }: { d: Drawn; nameOnly?: boolean }): ReactNode {
  const { form, words, say } = d;
  return (
    <>
      <SenderName d={d} />
      {nameOnly ? null : (
        <>
          <PasswordField
            label={say(words.password)}
            handle={form.password}
            shown={form.state.shown}
            onChange={form.passwordChanged}
          />
          <ServerFields
            form={form}
            labels={{ imap: say(words.imapHost), smtp: say(words.smtpHost) }}
            ports={{
              imap: say(EDIT_WORDS.imapPort),
              smtp: say(EDIT_WORDS.smtpPort),
              keep: say(EDIT_WORDS.keep),
            }}
          />
          {words.user ? (
            <Field
              label={say(words.user)}
              value={form.state.typed.user}
              placeholder={say(EDIT_WORDS.keep)}
              onChange={(v) => form.type("user", v)}
            />
          ) : null}
        </>
      )}
    </>
  );
}

export function NewServers({ d: { form, words, say } }: { d: Drawn }): ReactNode {
  return (
    <ServerFields
      form={form}
      labels={{ imap: say(words.imapHost), smtp: say(words.smtpHost) }}
      ports={{ imap: say(EDIT_WORDS.imapPort), smtp: say(EDIT_WORDS.smtpPort), keep: undefined }}
    />
  );
}

function NewFields({ d }: { d: Drawn }): ReactNode {
  const { form, words, say } = d;
  return (
    <>
      {form.preset?.manual ? <NewServers d={d} /> : null}
      <Username d={d} />
      <PasswordField
        label={say(words.password)}
        hint={form.preset?.id !== "gmail" && words.passwordHint ? say(words.passwordHint) : undefined}
        handle={form.password}
        shown={form.state.shown}
        onChange={form.passwordChanged}
      />
      <SenderName d={d} />
    </>
  );
}

export function Credentials({ d }: { d: Drawn }): ReactNode {
  const { form, subject, words, say, text } = d;
  const mailboxes = text("mailboxes");
  if (subject?.signsIn === "provider" && form.facts.purpose === "edit") return <EditFields d={d} nameOnly />;
  const google = subject === null && form.preset?.id === "gmail";
  if (google) {
    return (
      <FieldStack>
        <GoogleWayChoice d={d} />
        {form.way !== null ? (
          <SignInWay
            form={form}
            words={mailboxes}
            press={mailboxes("googleContinue")}
            working={say(words.signInWorking)}
          />
        ) : (
          <>
            <GmailPasswordGuide preset={form.preset} picker={text("providerPicker")} />
            <NewFields d={d} />
            <Consents lines={form.lines} tick={form.tick} words={mailboxes} />
          </>
        )}
      </FieldStack>
    );
  }
  if (form.way !== null) {
    const googleWay = form.way.provider === "google";
    return (
      <SignInWay
        form={form}
        words={mailboxes}
        press={mailboxes(
          googleWay
            ? subject !== null
              ? "googleReconnect"
              : "googleContinue"
            : subject !== null
              ? "oauthReconnect"
              : "oauthContinue",
        )}
        working={say(words.signInWorking)}
      />
    );
  }
  if (form.microsoftOnly || (subject === null && form.preset === null)) return null;
  return (
    <FieldStack>
      {subject !== null ? <EditFields d={d} /> : <NewFields d={d} />}
      <Consents lines={form.lines} tick={form.tick} words={mailboxes} />
    </FieldStack>
  );
}

function GoogleWayChoice({ d }: { d: Drawn }): ReactNode {
  const { form, ask, text } = d;
  const mailboxes = text("mailboxes");
  const gate =
    form.insteadGate ?? (form.way?.provider === "google" || form.authChoice === "provider" ? "open" : null);
  if (gate === null) return null;
  const unavailable = gate !== "open";
  const options = [
    {
      value: "password" as const,
      label: mailboxes("googleAppPasswordFirst"),
      ...(form.way ? { note: mailboxes("googleAppPasswordChoiceNote") } : {}),
    },
    ...(gate === "full"
      ? []
      : [
          {
            value: "provider" as const,
            label: mailboxes("googleContinue"),
            note: mailboxes(
              unavailable
                ? gate === "paid_plan"
                  ? "googlePaidOnly"
                  : "googleAdminRequired"
                : "googleUnverifiedNote",
            ),
            disabled: unavailable,
          },
        ]),
  ];
  return (
    <div className="mbx-connect-part">
      <RadioLines
        label={mailboxes("googleWaysLabel")}
        options={options}
        value={form.authChoice === "provider" || form.way?.provider === "google" ? "provider" : "password"}
        onChange={(value) => {
          if (value === "provider") form.byProvider();
          else form.byPassword();
        }}
      />
      {gate === "paid_plan" && ask.plans ? (
        <SettingActs>
          <Button kind="quiet" size="s" onPress={ask.plans}>
            {mailboxes("googleUpgrade")}
          </Button>
        </SettingActs>
      ) : null}
    </div>
  );
}
