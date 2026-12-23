import { useRef, useState, type ReactNode, type Ref } from "react";
import { Button, EndDot, FieldStack, Icon, Menu, MenuItem, StepDots } from "@ohmail/ui/base";
import { helpFacts } from "@ohmail/app-logic/mailboxes/connect/use-connect-form";
import { SaidWith } from "../../text/Said.js";
import { SentenceBlank } from "../../text/SentenceBlank.js";
import { Consents } from "./Consents.js";
import type { Drawn } from "./drawn.js";
import { NewServers, Username } from "./Fields.js";
import { PasswordField } from "./PasswordField.js";
import { useOpensFor, useWantedKeys } from "./wanted.js";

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
      <Consents lines={form.lines} tick={form.tick} words={text("mailboxes")} />
    </>
  );
}
