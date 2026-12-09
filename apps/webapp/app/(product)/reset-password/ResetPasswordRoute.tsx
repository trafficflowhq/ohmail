"use client";

import { useEffect, useState } from "react";
import { useTranslations } from "next-intl";
import { MAX_LENGTH, MIN_LENGTH } from "@ohmail/app/account/password";
import { DoorForm, Said, SaidWith, SentenceBlank, WayButton } from "@ohmail/app/doors/stage";
import { Button, Page } from "@ohmail/ui/base";
import { auth, codeOf } from "../../api-client";
import { WebDoor } from "../door-device";

type ResetLink =
  | { at: "checking" | "invalid" | "failed" | "conflict" | "done" }
  | { at: "ready"; token: string };

function clearResetLink(token: string) {
  const entry = window.history.state;
  if (entry?.passwordResetToken !== token) return;
  const rest = { ...entry };
  delete rest.passwordResetToken;
  window.history.replaceState(rest, "");
}

export function ResetPasswordRoute({ initialToken }: { initialToken: string }) {
  const t = useTranslations("passwordReset");
  const [link, setLink] = useState<ResetLink>({ at: "checking" });
  const [attempt, retry] = useState(0);
  const [password, setPassword] = useState("");
  const [again, setAgain] = useState("");
  const [busy, setBusy] = useState(false);
  const [refusal, setRefusal] = useState<string | null>(null);

  useEffect(() => {
    const url = new URL(window.location.href);
    if (url.searchParams.has("token")) {
      url.searchParams.delete("token");
      // Keep the link with this entry so reload can resume it with a clean URL.
      window.history.replaceState({ ...window.history.state, passwordResetToken: initialToken }, "", url);
    }
    const saved = window.history.state?.passwordResetToken;
    const token = initialToken || (typeof saved === "string" ? saved : "");
    if (!token) {
      setLink({ at: "invalid" });
      return;
    }

    setLink({ at: "checking" });
    const check = new AbortController();
    void auth.checkPasswordReset(token, check.signal).then(
      () => { if (!check.signal.aborted) setLink({ at: "ready", token }); },
      (error: unknown) => {
        if (check.signal.aborted) return;
        const code = codeOf(error);
        if (code === "invalid_token") {
          clearResetLink(token);
          setLink({ at: "invalid" });
        } else {
          setLink({ at: code === "session_conflict" ? "conflict" : "failed" });
        }
      },
    );
    return () => check.abort();
  }, [initialToken, attempt]);

  async function submit() {
    if (busy || link.at !== "ready") return;
    const { token } = link;
    const length = [...password].length;
    if (length < MIN_LENGTH) { setRefusal(t("tooShort")); return; }
    if (length > MAX_LENGTH) { setRefusal(t("tooLong")); return; }
    if (password !== again) { setRefusal(t("mismatch")); return; }
    setBusy(true);
    setRefusal(null);
    try {
      await auth.completePasswordReset({ token, password });
      clearResetLink(token);
      setLink({ at: "done" });
    } catch (error) {
      const code = codeOf(error);
      if (code === "invalid_token") {
        clearResetLink(token);
        setLink({ at: "invalid" });
      } else if (code === "session_conflict") {
        setLink({ at: "conflict" });
      } else {
        setRefusal(t("changeRefused"));
      }
    } finally {
      setPassword("");
      setAgain("");
      setBusy(false);
    }
  }

  const done = link.at === "done";
  const signIn = <WayButton way={{ href: "/login" }} kind="quiet">{t("signIn")}</WayButton>;
  return (
    <WebDoor>
      {link.at === "checking" ? (
        <div className="way-live" aria-busy="true" aria-live="polite">
          <Page back={signIn} acts={null}><Said level={1} text={t("checkingLink")} /></Page>
        </div>
      ) : link.at === "failed" || link.at === "conflict" ? (
        <Page
          back={signIn}
          acts={<Button size="l" onPress={() => retry((previous) => previous + 1)}>{t("retryCheck")}</Button>}
        >
          <Said level={1} text={t(link.at === "conflict" ? "otherAccount" : "checkRefused")} />
        </Page>
      ) : link.at === "ready" ? (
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
