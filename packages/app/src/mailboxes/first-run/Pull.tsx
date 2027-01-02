import type { ReactNode } from "react";
import { Button, Counters, Page, Sentence, Tag, type Counter } from "@ohmail/ui/base";
import "../../doors/stage/placement.css";
import { useFrame } from "../../frame/commands.js";
import { mailboxNotice, mailboxPress, mailboxSettingsRoute } from "../../frame/mailbox-press.js";
import { useLocale, useText } from "../../text/index.js";
import { StepForm, stepTop, type StepProps } from "./parts.js";

function durationWords(ms: number, locale: string): string {
  const seconds = ms > 0 ? Math.max(1, Math.round(ms / 1000)) : 0;
  const minutes = new Intl.NumberFormat(locale, { useGrouping: false }).format(Math.floor(seconds / 60));
  const tail = new Intl.NumberFormat(locale, { minimumIntegerDigits: 2 }).format(seconds % 60);
  return `${minutes}:${tail}`;
}

// A whole number hides a slow rate: one letter in four minutes is 0.25, not 0. Below half a letter per minute
// the rate keeps two decimal places, still numeric for the ICU number formatter.
function rateShown(rate: number): number {
  const whole = Math.round(rate);
  return whole === 0 ? Math.round(rate * 100) / 100 : whole;
}

export function Pull({ run, say }: StepProps): ReactNode {
  const locale = useLocale();
  const number = new Intl.NumberFormat(locale);
  const { pull, about, mailbox } = run;
  const t = useText("frame");
  const tm = useText("mailboxes");
  const { host, commands } = useFrame();
  const signIn =
    mailbox?.signInRefused === true
      ? {
          ...mailboxNotice(
            "mailboxPassword",
            { key: "mailboxError", mailboxId: mailbox.id, address: mailbox.address, reason: null },
            t,
          ),
          press: mailboxPress(
            false,
            "mailboxPassword",
            mailbox.id,
            null,
            {
              mailboxes: () => commands.go(mailboxSettingsRoute(mailbox.id)),
              follow: () => {},
              signsIn: host.capabilities.mailboxes === "here",
            },
            t,
            tm,
          ),
        }
      : null;
  const counts: Counter[] = [
    { figure: number.format(about.pull.screened), words: say("onboarding.screened") },
    { figure: number.format(about.pull.history), words: say("onboarding.history") },
  ];
  if (pull.remaining !== null) {
    counts.push({ figure: number.format(pull.remaining), words: say("onboarding.remaining"), end: "hot" });
  }
  const settling = about.queueSettling || (run.sweepHolding && run.importReallyOver);
  return (
    <StepForm run={run} submit={run.acts.away}>
      <Page
        {...stepTop(run, say)}
        line={about.pull.whole ? undefined : [{ tag: say("onboarding.pullOnDevice") }]}
        refusal={signIn === null ? undefined : [signIn.title]}
        acts={
          <>
            {signIn?.press ? <Button onPress={signIn.press.onPress}>{signIn.press.label}</Button> : null}
            <Button kind="two" type="submit">
              {say("onboarding.pullLeave")}
            </Button>
          </>
        }
      >
        <Sentence level={1} size="xl" end="hot">
          {say("onboarding.pullTitle")}
        </Sentence>
        <div
          className="mbx-run-under"
          role="group"
          aria-label={say(about.pull.whole ? "onboarding.pullTitle" : "onboarding.pullLocal")}
        >
          <Counters rows={counts} />
        </div>
        <div className="mbx-run-under">
          {pull.remaining === null ? null : (
            <progress
              className="mbx-run-track"
              max={about.pull.pulled + pull.remaining}
              value={about.pull.pulled}
              aria-label={say("onboarding.pullTitle")}
            />
          )}
          <div className="mbx-run-row" role="status">
            {signIn !== null ? null : pull.reconnecting ? (
              <Tag>{say("onboarding.pullReconnecting")}</Tag>
            ) : settling ? (
              <Tag>{say("onboarding.pullScreener")}</Tag>
            ) : pull.etaMs === null || pull.rate === null ? null : (
              <>
                <Tag>{say("onboarding.etaLeft", { eta: durationWords(pull.etaMs, locale) })}</Tag>
                <Tag>{say("onboarding.etaRate", { rate: rateShown(pull.rate) })}</Tag>
              </>
            )}
          </div>
        </div>
      </Page>
    </StepForm>
  );
}
