import type { ReactNode } from "react";
import { Button } from "@ohmail/ui/base";
import { SettingActs, SettingNote } from "@ohmail/ui/mail";
import type { ConnectForm } from "@ohmail/app-logic/mailboxes/connect/use-connect-form";
import type { Text } from "../../text/index.js";

/** The provider's sign-in press and the password alternative, when the provider's own way is available. */
export function SignInWay({
  form,
  words,
  press,
  working,
  secondWay,
  secondHelp,
}: {
  form: ConnectForm;
  words: Text;
  press: string;
  working: string;
  secondWay: boolean;
  /** Under an equal second way: what it needs and where to get it (Gmail's App Password links). */
  secondHelp?: ReactNode;
}): ReactNode {
  const { way } = form;
  const waiting = form.busy === "signIn" || form.state.leaving;
  /* Gmail's two ways are equal choices, each with its own line: Google's sign-in, or an App Password as before. */
  const google = way?.provider === "google";
  return (
    <div className="mbx-connect-part">
      <SettingActs>
        <Button type="submit" size="l" disabled={waiting}>
          {form.busy === "signIn" ? working : press}
        </Button>
        {secondWay ? (
          <Button kind={google ? "two" : "quiet"} onPress={form.byPassword}>
            {words(google ? "googleUseAppPassword" : "microsoftUseAppPassword")}
          </Button>
        ) : null}
      </SettingActs>
      {google && secondWay ? (
        <>
          <SettingNote>{words("googleAppPasswordNote")}</SettingNote>
          {secondHelp}
        </>
      ) : null}
      {way?.by === "code" ? <SettingNote>{words("deviceOauthNote")}</SettingNote> : null}
    </div>
  );
}
