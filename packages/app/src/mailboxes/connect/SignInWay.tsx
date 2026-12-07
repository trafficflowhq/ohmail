import type { ReactNode } from "react";
import { Button } from "@ohmail/ui/base";
import { SettingActs, SettingNote } from "@ohmail/ui/mail";
import type { ConnectForm } from "@ohmail/app-logic/mailboxes/connect/use-connect-form";
import type { Text } from "../../text/index.js";

/** The provider's sign-in press. */
export function SignInWay({
  form,
  words,
  press,
  working,
}: {
  form: ConnectForm;
  words: Text;
  press: string;
  working: string;
}): ReactNode {
  const { way } = form;
  const waiting = form.busy === "signIn" || form.state.leaving;
  return (
    <div className="mbx-connect-part">
      <SettingActs>
        <Button type="submit" size="l" disabled={waiting}>
          {form.busy === "signIn" ? working : press}
        </Button>
      </SettingActs>
      {way?.by === "code" ? <SettingNote>{words("deviceOauthNote")}</SettingNote> : null}
    </div>
  );
}
