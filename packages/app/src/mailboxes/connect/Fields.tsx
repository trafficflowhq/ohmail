import { useRef, useState, type ReactNode, type Ref } from "react";
import {
  Button,
  EndDot,
  Field,
  FieldStack,
  Icon,
  Menu,
  MenuItem,
  RadioLines,
  StepDots,
} from "@ohmail/ui/base";
import { SettingActs, SettingNote } from "@ohmail/ui/mail";
import { displayAddress } from "@ohmail/app-logic/text/idn";
import { SaidWith } from "../../text/Said.js";
import { SentenceBlank } from "../../text/SentenceBlank.js";
import { Consents } from "./Consents.js";
import type { Drawn } from "./drawn.js";
import { PasswordField } from "./PasswordField.js";
import { helpFacts } from "@ohmail/app-logic/mailboxes/connect/use-connect-form";
import { GmailPasswordGuide, ProviderNote } from "./ProviderNote.js";
import { otherTileName, ProviderTiles } from "./ProviderTiles.js";
import { ServerFields } from "./ServerFields.js";
import { SignInWay } from "./SignInWay.js";
import { EDIT_WORDS } from "./words.js";

function ManualProgress({ d, back }: { d: Drawn; back: () => void }) {
  const t = d.text("onboarding");
  const join = d.text("join");
  const { setup, later, help } = d.ask;
  const anchor = useRef<HTMLButtonElement>(null);
  const [open, setOpen] = useState(false);
  const close = () => setOpen(false);
  return (
    <div data-page-form-progress="">
      <StepDots label={join("manualProgress")} steps={4} at={0} sub="2/3" />
      <Button
        ref={anchor}
        kind="quiet"
        size="s"
        icon="more"
        label={t("setupMenu")}
        opens="menu"
        expanded={open}
        onPress={() => setOpen(!open)}
      />
      <Menu open={open} anchor={anchor} label={t("setupMenu")} onClose={close} right>
        <MenuItem
          onPress={() => {
            close();
            (setup?.restart ?? back)();
          }}
        >
          {setup ? t("restart") : join("manualBack")}
        </MenuItem>
        {setup || later ? (
          <MenuItem
            onPress={() => {
              close();
              (setup?.close ?? later)?.();
            }}
          >
            {t("cancel")}
          </MenuItem>
        ) : null}
        {help ? (
          <MenuItem
            onPress={() => {
              close();
              help(helpFacts(d.form));
            }}
          >
            {join("mailboxWriteUs")}
          </MenuItem>
        ) : null}
      </Menu>
    </div>
  );
}

export function ManualSignIn({
  d,
  back,
  heading,
}: {
  d: Drawn;
  back: () => void;
  heading: Ref<HTMLHeadingElement>;
}) {
  const { form, words, say, text } = d;
  const join = text("join");
  return (
    <>
      <ManualProgress d={d} back={back} />
      <div data-page-form-back="">
        <Button kind="two" icon="back" label={join("manualBack")} onPress={back} />
      </div>
      <h1 ref={heading} tabIndex={-1} className="oh-text mbx-manual-title">
        <EndDot kind="ink">{join("manualTitle")}</EndDot>
      </h1>
      <div data-page-form-sentence="">
        <SaidWith
          parts={join.rich("manualSignIn", {
            address: () => (
              <span onBlur={form.lookUp}>
                <SentenceBlank
                  label={say(words.address)}
                  placeholder={join("manualAddress")}
                  type="email"
                  inputMode="email"
                  value={form.state.typed.address}
                  onChange={(value) => form.type("address", value)}
                  onEnter={form.lookUp}
                />
              </span>
            ),
            password: () => (
              <PasswordField
                label={say(words.password)}
                handle={form.password}
                onChange={form.passwordChanged}
                blank={join("manualSignInBlank")}
              />
            ),
          })}
        />
      </div>
      <details className="mbx-manual-ports">
        <summary className="mbx-manual-disclosure">
          {join("manualPorts")} <Icon name="down" size={16} className="mbx-manual-arrow" />
        </summary>
        <FieldStack>
          <ServerFields
            form={form}
            labels={{ imap: say(words.imapHost), smtp: say(words.smtpHost) }}
            ports={{ imap: say(EDIT_WORDS.imapPort), smtp: say(EDIT_WORDS.smtpPort), keep: undefined }}
          />
          <Username d={d} />
        </FieldStack>
      </details>
      <Consents lines={form.lines} tick={form.tick} words={text("mailboxes")} />
    </>
  );
}
function Username({ d }: { d: Drawn }) {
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
      {words.name ? (
        <Field
          label={say(words.name.label)}
          hint={say(words.name.hint)}
          value={form.state.typed.displayName ?? ""}
          onChange={(v) => form.type("displayName", v)}
        />
      ) : null}
      {nameOnly ? null : (
        <>
          <PasswordField label={say(words.password)} handle={form.password} onChange={form.passwordChanged} />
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

function NewFields({ d }: { d: Drawn }): ReactNode {
  const { form, words, say } = d;
  return (
    <>
      {form.preset?.manual ? (
        <ServerFields
          form={form}
          labels={{ imap: say(words.imapHost), smtp: say(words.smtpHost) }}
          ports={null}
        />
      ) : null}
      <Username d={d} />
      <PasswordField
        label={say(words.password)}
        hint={form.preset?.id !== "gmail" && words.passwordHint ? say(words.passwordHint) : undefined}
        handle={form.password}
        onChange={form.passwordChanged}
      />
      {words.name ? (
        <Field
          label={say(words.name.label)}
          hint={say(words.name.hint)}
          value={form.state.typed.displayName ?? ""}
          onChange={(v) => form.type("displayName", v)}
        />
      ) : null}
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
