import { useState } from "react";
import { Button, Dialog, Field } from "@ohmail/ui/base";
import { SettingLine, SettingNote, SettingsSheet, type SettingsSheetProps } from "@ohmail/ui/mail";
import { browserClipboard } from "../../host/browser/index.js";
import { useText, type Text } from "../../text/index.js";
import { ACCOUNT_REFUSALS, type FactorSlot, type QrSlot } from "../contract.js";
import type { GatedRefusal } from "../gated.js";
import type { Outside } from "../way-out/index.js";
import { passkeyMayGo, type SecurityModel } from "./model.js";
import { PasskeyQuestion, Passkeys } from "./Passkeys.js";
import { Verb } from "./Verb.js";
import "./authenticator.css";

export interface SecurityPaneProps {
  readonly phone?: boolean;
  readonly model: SecurityModel;
  /** The factor's dialog, filled by the shell: drawn while a verb is parked behind it. */
  readonly factor?: FactorSlot;
  readonly qr?: QrSlot;
  /** The verbs leave for the browser: the lines stand as they do here, and no factor is asked in this window. */
  readonly outside?: Outside;
}

type Wants = NonNullable<SettingsSheetProps["wants"]>;

/** What a sheet wants, with its line only where there is one to say. */
const wants = (word: string, line: string): Wants => (line === "" ? { word } : { word, line });

/** A refusal in the reader's words: the way back in by the sentence it has today, the shell's as it said it. */
const refusalSaid = (refusal: GatedRefusal, t: Text): string =>
  refusal.word === "said" ? refusal.said : t(ACCOUNT_REFUSALS.security.sign_in.key);

/**
 * Settings › Security: whether unused recovery codes exist and which factors are set up, each with its verb where
 * it has one. Everything it says is a claim about what the account has enrolled, so while that is not read it draws
 * nothing, and over a read that failed it draws the reason and nothing below it. A failed read can appear beside
 * a fresh recovery set or authenticator key. The pane draws the model and hands each action back to it.
 */
export function SecurityPane({ model, factor, qr, phone, outside }: SecurityPaneProps) {
  const t = useText("security");
  const own = useText("accountSecurity");
  const { enrolled } = model;
  if (enrolled.at === "loading") return null;
  const fresh =
    model.codes.at === "shown" ? (
      <FreshCodes codes={model.codes.codes} done={model.codesDone} check={model.checkCodes} />
    ) : null;
  const superseded = model.codes.at === "superseded" ? own("codesSuperseded") : null;
  const key = model.authenticator.at === "key" ? <NewAuthenticator model={model} qr={qr} /> : null;
  // A verb parked behind the factor; over a failed read that is only ever the key's code.
  const asked = model.ask ? factor?.(model.ask) : null;
  if (enrolled.at === "failed") {
    return (
      <>
        {fresh}
        {key}
        <SettingsSheet wants={wants(own("notRead"), refusalSaid(enrolled.why, t))} />
        {asked}
      </>
    );
  }
  return (
    <>
      {fresh}
      {superseded ? <p role="alert">{superseded}</p> : null}
      {key}
      <Enrolment
        model={model}
        phone={phone}
        canManage={factor !== undefined || outside !== undefined}
        outside={outside}
      />
      <Dialog
        open={model.codes.at === "asked"}
        onClose={model.cancelNewCodes}
        title={t(enrolled.recoveryCodes ? "codesReplaceTitle" : "codesGenerate")}
        hot
        line={t(enrolled.recoveryCodes ? "codesReplaceLine" : "codesReplaceWarning")}
        confirm={{
          label: t("codesConfirm"),
          onPress: model.confirmNewCodes,
          disabled: model.working !== null,
        }}
        cancel={{ label: t("cancel") }}
      />
      <PasskeyQuestion model={model} passkeys={enrolled.passkeys ?? []} />
      {asked}
    </>
  );
}

/** Whether the last refusal is the code's, with the code's field still there to say it at. */
const saidAtTheCode = (model: SecurityModel): boolean =>
  model.problem !== null && model.problem.with === "activate" && model.authenticator.at === "key";

/** The two facts, each with its verb, and what the last verb left to say. One verb at a time: the others are off. */
function Enrolment({
  model,
  phone,
  canManage,
  outside,
}: {
  readonly model: SecurityModel;
  readonly phone?: boolean;
  readonly canManage: boolean;
  readonly outside?: Outside;
}) {
  const t = useText("security");
  const own = useText("accountSecurity");
  const steps = useText("devices");
  const { enrolled, working, problem, nothingRan } = model;
  if (enrolled.at !== "read") return null;
  const nothingRanSaid = steps("stepUpCancelledNothingRan");
  // A code the server would not take is said at its field, while that field stands.
  const here = problem !== null && !saidAtTheCode(model) ? problem : null;
  const sheetWants = here
    ? wants(own("notDone"), refusalSaid(here.why, t))
    : nothingRan
      ? wants(own("cancelled"), nothingRanSaid)
      : undefined;
  const off = working !== null;
  const { recoveryCount } = enrolled;
  const codesLeft = !enrolled.recoveryCodes
    ? own("codesNoneUnused")
    : recoveryCount
      ? own("codesLeft", { count: recoveryCount })
      : own("codesUnused");
  return (
    <SettingsSheet wants={sheetWants}>
      {here && nothingRan ? <SettingNote>{nothingRanSaid}</SettingNote> : null}
      <SettingLine
        label={t("codesTitle")}
        icon={phone ? "shield" : undefined}
        value={codesLeft}
        narrow="detail"
      >
        {!canManage || model.codes.at === "shown" ? null : (
          <Verb
            phone={phone}
            name={t(enrolled.recoveryCodes ? "codesReplace" : "codesGenerate")}
            word={own(enrolled.recoveryCodes ? "replace" : "generate")}
            working={working === "newCodes"}
            off={off}
            press={model.askNewCodes}
            outside={outside}
          />
        )}
      </SettingLine>
      {enrolled.recoveryCodes ? null : <SettingNote warn>{t("codesNone")}</SettingNote>}
      {enrolled.passkeys ? (
        <Passkeys
          model={model}
          passkeys={enrolled.passkeys}
          mayGo={passkeyMayGo(enrolled)}
          phone={phone}
          canManage={canManage}
          outside={outside}
        />
      ) : enrolled.passkey ? (
        <SettingLine
          label={own("passkey")}
          icon={phone ? "key" : undefined}
          value={own("on")}
          narrow="detail"
        />
      ) : null}
      <SettingLine
        label={t("totpTitle")}
        icon={phone ? "phone" : undefined}
        value={own(enrolled.authenticator ? "on" : "notSetUp")}
        narrow="detail"
      >
        {!canManage || model.authenticator.at === "key" ? null : (
          <>
            <Verb
              phone={phone}
              name={t(enrolled.authenticator ? "totpReplace" : "totpAdd")}
              word={own(enrolled.authenticator ? "replace" : "setUp")}
              working={working === "startAuthenticator"}
              off={off}
              press={model.startAuthenticator}
              outside={outside}
            />
            {/* Offered only while another factor would survive it. */}
            {enrolled.authenticator && enrolled.passkey ? (
              <Verb
                phone={phone}
                name={t("totpRemove")}
                word={own("remove")}
                working={working === "removeAuthenticator"}
                off={off}
                press={model.removeAuthenticator}
                outside={outside}
              />
            ) : null}
          </>
        )}
      </SettingLine>
    </SettingsSheet>
  );
}

/** The new set, shown once: each code a line of its own to copy from, and Done, which drops them. */
function FreshCodes({
  codes,
  done,
  check,
}: {
  readonly codes: readonly string[];
  readonly done: () => void;
  readonly check: () => Promise<boolean>;
}) {
  const t = useText("security");
  return (
    <SettingsSheet title={t("codesTitle")} sign="key" aside={t("shownOnce")} hot>
      {codes.map((code) => (
        <SettingNote key={code}>{code}</SettingNote>
      ))}
      <CopySecret value={codes.join("\n")} check={check} />
      <Button kind="ink" size="s" onPress={done}>
        {t("codesDone")}
      </Button>
    </SettingsSheet>
  );
}

/** A new authenticator: its key to type into the app, the app's six digits, and the verb that turns it on. */
function NewAuthenticator({ model, qr }: { readonly model: SecurityModel; readonly qr?: QrSlot }) {
  const t = useText("security");
  const own = useText("accountSecurity");
  if (model.authenticator.at !== "key") return null;
  const { key, code, uri } = model.authenticator;
  const activating = model.working === "activate";
  const refused = model.problem !== null && saidAtTheCode(model) ? refusalSaid(model.problem.why, t) : null;
  return (
    <SettingsSheet title={t("totpTitle")} sign="shield">
      {uri && qr ? <div className="account-authenticator-qr">{qr(uri, own("setupQr"))}</div> : null}
      <SettingLine label={own("byHandLabel")} value={key} narrow="detail">
        <CopySecret value={key} />
      </SettingLine>
      <Field
        label={t("totpSixDigits")}
        placeholder="000000"
        value={code}
        onChange={model.typeCode}
        inputMode="numeric"
        autoComplete="one-time-code"
        refusal={refused === null ? undefined : refused === "" ? own("notDone") : refused}
      />
      <Button
        kind="ink"
        size="s"
        disabled={model.working !== null || code.trim() === ""}
        onPress={model.activate}
      >
        {activating ? t("working") : t("totpActivate")}
      </Button>
      {/* Off while a verb is on its way or its factor is asked: a later factor never turns on a key that was cancelled. */}
      <Button
        kind="quiet"
        size="s"
        disabled={model.working !== null || model.ask !== null}
        onPress={model.cancelAuthenticator}
      >
        {t("cancel")}
      </Button>
    </SettingsSheet>
  );
}

function CopySecret({ value, check }: { readonly value: string; readonly check?: () => Promise<boolean> }) {
  const own = useText("accountSecurity");
  const [result, setResult] = useState<"copied" | "copyFailed">();
  return (
    <>
      <Button
        kind="two"
        size="s"
        onPress={async (event) => {
          const win = event.currentTarget.ownerDocument.defaultView;
          const copied = win ? await copyVerified(win, value, check) : false;
          setResult(copied ? "copied" : "copyFailed");
        }}
      >
        {own("copy")}
      </Button>
      <span role="status">{result ? own(result) : null}</span>
    </>
  );
}

async function copyVerified(win: Window, value: string, check?: () => Promise<boolean>): Promise<boolean> {
  if (check === undefined) return browserClipboard(win)(value);
  const clipboard = win.navigator.clipboard;
  if (typeof ClipboardItem !== "function" || typeof clipboard?.write !== "function") {
    return (await check()) && browserClipboard(win)(value);
  }

  // Start the clipboard write during the click. The browser only gets the text after verification.
  const content = check().then((current) => {
    if (!current) throw new Error("The recovery codes could not be verified.");
    return new Blob([value], { type: "text/plain" });
  });
  try {
    await clipboard.write([new ClipboardItem({ "text/plain": content })]);
    return true;
  } catch {
    await content.catch(() => {});
    return false;
  }
}
