"use client";

import { useEffect, useState } from "react";
import { useTranslations } from "next-intl";
import { MAX_LENGTH, MIN_LENGTH } from "@ohmail/app/account/password";
import { DoorForm, Said, SaidWith, SentenceBlank, WayButton } from "@ohmail/app/doors/stage";
import { Button, Page } from "@ohmail/ui/base";
import { auth, codeOf } from "../../api-client";
import { WebDoor } from "../door-device";

export function ResetPasswordRoute({ initialToken }: { initialToken: string }) {
  const t = useTranslations("passwordReset");
  const [token, setToken] = useState<string | null>(initialToken || null);
  const [done, setDone] = useState(false);
  const [password, setPassword] = useState("");
  const [again, setAgain] = useState("");
  const [busy, setBusy] = useState(false);
  const [refusal, setRefusal] = useState<string | null>(null);

  useEffect(() => {
    const url = new URL(window.location.href);
    if (url.searchParams.has("token")) {
      url.searchParams.delete("token");
      // Keep the link with this entry so reload can resume it with a clean URL.
      window.history.replaceState({ passwordResetToken: initialToken }, "", url);
    }
    const saved = window.history.state?.passwordResetToken;
    setToken(initialToken || (typeof saved === "string" ? saved : ""));
  }, [initialToken]);

  function clearResetLink() {
    const entry = window.history.state;
    if (entry?.passwordResetToken === token) {
      const rest = { ...entry };
      delete rest.passwordResetToken;
      window.history.replaceState(rest, "");
    }
    setToken("");
  }

  async function submit() {
    if (busy || !token) return;
    const length = [...password].length;
    if (length < MIN_LENGTH) { setRefusal(t("tooShort")); return; }
    if (length > MAX_LENGTH) { setRefusal(t("tooLong")); return; }
    if (password !== again) { setRefusal(t("mismatch")); return; }
    setBusy(true);
    setRefusal(null);
    try {
      await auth.completePasswordReset({ token, password });
      clearResetLink();
      setDone(true);
    } catch (error) {
      const code = codeOf(error);
      if (code === "invalid_token") clearResetLink();
      else setRefusal(t(code === "session_conflict" ? "otherAccount" : "changeRefused"));
    } finally {
      setPassword("");
      setAgain("");
      setBusy(false);
    }
  }

  if (token === null) return <WebDoor>{null}</WebDoor>;
  const signIn = <WayButton way={{ href: "/login" }} kind="quiet">{t("signIn")}</WayButton>;
  return (
    <WebDoor>
      {token && !done ? (
        <DoorForm onSubmit={() => void submit()}>
          <Page
            refusal={refusal ? [refusal] : undefined}
            back={signIn}
            acts={<Button type="submit" size="l" keyHint="↵" label={t(busy ? "changing" : "setPassword")} disabled={busy}>{t(busy ? "changing" : "setPassword")}</Button>}
          >
            <SaidWith level={1} parts={t.rich("myPassword", {
              blank: () => (
                <SentenceBlank
                  type="password"
                  autoComplete="new-password"
                  label={t("passwordLabel")}
                  placeholder={t("minimum")}
                  size={t("minimum").length}
                  value={password}
                  onChange={(value) => { setPassword(value); setRefusal(null); }}
                />
              ),
            })} />
            <SaidWith parts={t.rich("onceMore", {
              blank: () => (
                <SentenceBlank
                  type="password"
                  autoComplete="new-password"
                  label={t("repeatLabel")}
                  placeholder={t("repeatHint")}
                  size={t("repeatHint").length}
                  value={again}
                  onChange={(value) => { setAgain(value); setRefusal(null); }}
                />
              ),
            })} />
          </Page>
        </DoorForm>
      ) : (
        <Page
          back={done ? undefined : signIn}
          line={t(done ? "doneLine" : "refusedLine")}
          acts={<WayButton way={{ href: done ? "/login" : "/forgot-password" }} size="l">{t(done ? "signIn" : "newLink")}</WayButton>}
        >
          <Said level={1} text={t(done ? "done" : "refused")} dot="ink" />
        </Page>
      )}
    </WebDoor>
  );
}
