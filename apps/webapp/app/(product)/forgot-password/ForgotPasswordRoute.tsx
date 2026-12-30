"use client";

import { useRef, useState } from "react";
import { useLocale, useTranslations } from "next-intl";
import { Button, Page } from "@ohmail/ui/base";
import { DoorForm, Said, SaidWith, SentenceBlank, WayButton } from "@ohmail/app/doors/stage";
import { auth, codeOf } from "../../api-client";
import { WebDoor } from "../door-device";

/** The server sends one address one link in this time. */
const ONE_LINK_MS = 5 * 60_000;

export function ForgotPasswordRoute() {
  const t = useTranslations("passwordReset");
  const locale = useLocale();
  const [email, setEmail] = useState("");
  const [sent, setSent] = useState<string | null>(null);
  const sentAt = useRef(0);
  /* "Send a new link" pressed within that time sends nothing, and the page says so. */
  const [early, setEarly] = useState(false);
  const [busy, setBusy] = useState(false);
  const [refusal, setRefusal] = useState<string | null>(null);
  /* The button that opens the line again leaves with its page: the line takes the focus over. */
  const reopened = useRef(false);
  /* The address the line was opened again to change. Send stands where that button stood, so a double tap would send to it
     again: until the address is another one, as the server reads it, there is nothing to send. */
  const [toChange, setToChange] = useState<string | null>(null);
  const unchanged = sent === null && toChange !== null && email.trim().toLowerCase() === toChange.toLowerCase();
  const changeAddress = () => {
    reopened.current = true;
    setToChange(sent);
    setSent(null);
    setRefusal(null);
  };

  async function submit() {
    if (busy || unchanged) return;
    const address = sent ?? email.trim();
    if (!address) {
      setRefusal(t("emailRequired"));
      return;
    }
    setBusy(true);
    setRefusal(null);
    try {
      await auth.requestPasswordReset({ email: address, locale: locale === "de" ? "de" : "en" });
      const soon = sent !== null && Date.now() - sentAt.current < ONE_LINK_MS;
      if (!soon) sentAt.current = Date.now();
      setEarly(soon);
      setSent(address);
      setToChange(null);
    } catch (error) {
      switch (codeOf(error)) {
        case "validation_failed": setRefusal(t("emailRequired")); break;
        case "rate_limited": setRefusal(t("rateLimited")); break;
        default: setRefusal(t("sendRefused"));
      }
    } finally {
      setBusy(false);
    }
  }

  const signIn = <WayButton way={{ href: "/login" }} kind="quiet">{t("signIn")}</WayButton>;
  return (
    <WebDoor>
      {sent === null ? (
        <DoorForm onSubmit={() => void submit()}>
          <Page
            refusal={refusal ? [refusal] : undefined}
            back={signIn}
            acts={<Button type="submit" size="l" keyHint="↵" label={t(busy ? "sending" : "send")} disabled={busy || unchanged}>{t(busy ? "sending" : "send")}</Button>}
          >
            <SaidWith level={1} parts={t.rich("sendTo", {
              blank: () => (
                <SentenceBlank
                  ref={(line: HTMLElement | null) => {
                    if (line === null || !reopened.current) return;
                    reopened.current = false;
                    line.focus();
                  }}
                  label={t("emailLabel")}
                  placeholder={t("emailHint")}
                  size={t("emailHint").length}
                  inputMode="email"
                  autoComplete="email"
                  value={email}
                  onChange={(value) => { setEmail(value); setRefusal(null); }}
                />
              ),
            })} />
          </Page>
        </DoorForm>
      ) : (
        <Page
          line={t(early ? "early" : "expires")}
          refusal={refusal ? [refusal] : undefined}
          back={signIn}
          acts={
            <>
              <Button size="l" kind="quiet" busy={busy} onPress={() => void submit()}>{t(busy ? "sending" : "sendAgain")}</Button>
              <Button size="l" kind="quiet" disabled={busy} onPress={changeAddress}>{t("changeAddress")}</Button>
            </>
          }
        >
          <Said level={1} text={t("sent", { email: sent })} dot="ink" />
        </Page>
      )}
    </WebDoor>
  );
}
