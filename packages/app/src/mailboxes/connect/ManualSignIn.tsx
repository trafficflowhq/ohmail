import type { ReactNode, Ref } from "react";
import { Button, EndDot, FieldStack, Icon } from "@ohmail/ui/base";
import { SaidWith } from "../../text/Said.js";
import { SentenceBlank } from "../../text/SentenceBlank.js";
import { Consents } from "./Consents.js";
import type { Drawn } from "./drawn.js";
import { NewServers, SenderName, Username } from "./Fields.js";
import { WaysOut } from "./Lines.js";
import { PasswordField } from "./PasswordField.js";
import { useOpensFor, useWantedKeys } from "./wanted.js";

export function ManualSignIn({
  d,
  back,
  heading,
}: {
  d: Drawn;
  /** The way back, where no page around the form carries it. */
  back?: (() => void) | undefined;
  heading: Ref<HTMLHeadingElement>;
}): ReactNode {
  const { form, words, say, text } = d;
  const join = text("join");
  const { shown } = form.state;
  const addressAt = useWantedKeys<HTMLInputElement>(shown, "address");
  /* A missing server, or one that did not answer, is mended in the folded fields: they open for it. */
  const [open, setOpen] = useOpensFor(
    shown,
    shown?.wants === "imapHost" || shown?.wants === "smtpHost" || form.state.offerHosts,
  );
  return (
    <>
      {back ? <Button kind="two" icon="back" label={join("manualBack")} onPress={back} /> : null}
      <h1 ref={heading} tabIndex={-1} className="oh-text mbx-manual-title">
        <EndDot kind="ink">{join("manualTitle")}</EndDot>
      </h1>
      <div data-page-form-sentence="">
        <SaidWith
          parts={join.rich("manualSignIn", {
            address: () => (
              <span onBlur={form.lookUp}>
                <SentenceBlank
                  ref={addressAt}
                  refused={shown?.wants === "address"}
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
                shown={shown}
                onChange={form.passwordChanged}
                blank={join("manualSignInBlank")}
              />
            ),
          })}
        />
      </div>
      <details
        className="mbx-manual-ports"
        open={open}
        onToggle={(event) => setOpen(event.currentTarget.open)}
      >
        <summary className="mbx-manual-disclosure">
          {join("manualPorts")} <Icon name="down" size={16} className="mbx-manual-arrow" />
        </summary>
        <FieldStack>
          <NewServers d={d} />
          <Username d={d} />
        </FieldStack>
      </details>
      <FieldStack>
        <SenderName d={d} />
      </FieldStack>
      <WaysOut d={d} showLater={false} />
      <Consents lines={form.lines} tick={form.tick} words={text("mailboxes")} />
    </>
  );
}
