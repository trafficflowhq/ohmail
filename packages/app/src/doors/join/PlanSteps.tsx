/**
 * The join's last steps on this page: the plan, taken on the account page the service runs, and the mailbox the shell's
 * connect form asks for; then set up, and into ohmail. The plan step has one way on: a person who leaves lands on the
 * wall's "Start your free trial" anyway, so "Later" stands only where there is no account page to open.
 */
import type { ReactNode } from "react";
import { Button, Dot, Page, Sentence, Tag } from "@ohmail/ui/base";
import { useText } from "../../text/index.js";
import { Said, SaidTrail, SaidWith } from "../../text/Said.js";
import { MailboxRows } from "../stage/MailboxRows.js";
import { WayButton } from "../stage/way.js";
import { Progress, refusalOf, SignOutAgain, JoinBack, JoinSignIn, type StepProps } from "./parts.js";

export function PlanStep({ door, state, join, progress }: StepProps<"plan">): ReactNode {
  const { pending, busy } = door;
  const waitLine = (words: string): ReactNode => (
    <p className="way-join-status" role="status">
      {words}
    </p>
  );
  if (state.trial === null)
    return (
      <Page
        aside={progress}
        back={<JoinBack door={door} join={join} signIn />}
        refusal={refusalOf(pending, door.refusal)}
        material={waitLine(join("planLoading"))}
        acts={null}
      >
        <Said text={join("step_plan_title")} level={1} />
      </Page>
    );
  const trial = state.trial;
  const plan = state.chosen.name;
  const interval = state.chosen.interval;
  const material =
    state.link === "none"
      ? waitLine(join("planUnavailable"))
      : state.link === "asking"
        ? waitLine(join("planLoading"))
        : state.waiting
          ? waitLine(join(trial ? "planStarting" : "planWaiting"))
          : undefined;
  const acts =
    state.link === "ready" && door.accountPage !== null ? (
      <WayButton way={door.accountPage} size="l">
        {join(trial ? "planStartTrial" : "planContinue")}
      </WayButton>
    ) : state.link === "none" ? (
      <WayButton way={door.later} kind="quiet" size="l">
        {join("later")}
      </WayButton>
    ) : null;
  return (
    <Page
      aside={progress}
      back={<JoinBack door={door} join={join} signIn />}
      refusal={refusalOf(pending, door.refusal)}
      material={material}
      line={[
        ...(plan !== null && !trial ? [{ tag: plan }] : []),
        ...(plan !== null && interval !== null
          ? [{ tag: join(interval === "year" ? "planYearly" : "planMonthly") }]
          : []),
        ...(trial ? [{ tag: join("planTrial", { part: "payment" }) }] : []),
      ]}
      acts={
        <>
          {acts}
          <SignOutAgain pending={pending} busy={busy} />
        </>
      }
    >
      {trial ? (
        <SaidWith
          level={1}
          parts={join.rich("planTrial", {
            part: plan === null ? "heading" : "chosen",
            plan: () => plan && <Tag>{plan}</Tag>,
          })}
        />
      ) : (
        <Said text={join("step_plan_title")} level={1} />
      )}
    </Page>
  );
}

/** The mailbox: the shell's connect form, as it stands, says its own refusals and has its own ways on. */
export function MailboxStep({ door, join }: StepProps<"mailbox">): ReactNode {
  const t = useText("onboarding");
  return door.slots.mailbox((material, back, blank, later) => {
    const choosing = back === null;
    return (
      <Page
        aside={<Progress door={door} join={join} mailboxPart={choosing ? 1 : 2} />}
        back={
          /* One way back, as the first run has: to the providers from a form, out of the setup from the providers. */
          back ? (
            <Button kind="quiet" icon="back" label={t("back")} onPress={back} />
          ) : (
            <JoinBack door={door} join={join} />
          )
        }
        columns={choosing ? 2 : 1}
        trail={
          choosing && door.fields.name ? (
            <SaidTrail text={t("providerName", { name: door.fields.name })} />
          ) : undefined
        }
        refusal={refusalOf(door.pending, null)}
        material={material}
        acts={
          <>
            {later ? (
              <Button kind="quiet" onPress={later}>
                {t("providerLater")}
              </Button>
            ) : null}
            <JoinSignIn door={door} join={join} />
          </>
        }
      >
        {choosing ? (
          <Sentence size="xl" level={1}>
            {t("providerFirst")}{" "}
            <span className="oh-nowrap">
              {blank}
              <Dot kind="hot" />
            </span>
          </Sentence>
        ) : (
          <Said text={join("step_mailbox_title")} level={1} />
        )}
      </Page>
    );
  });
}

/**
 * The mailbox is connected. If setup is still open, Continue hands off to the first-run stage.
 */
export function DoneStep({ door, state, join, progress }: StepProps<"done">): ReactNode {
  const ahead = state.decisionAhead || state.resumeAt != null;
  return (
    <Page
      aside={progress}
      back={<JoinBack door={door} join={join} signIn />}
      refusal={refusalOf(door.pending, door.refusal)}
      columns={state.mailbox === null ? 1 : 2}
      material={
        state.mailbox === null ? undefined : (
          <MailboxRows rows={[{ id: state.mailbox, address: state.mailbox, tag: join("connected") }]} />
        )
      }
      acts={
        <>
          {/* Every mailbox before the one Agree: the next one is a press away, and setup goes on from the list. */}
          {state.decisionAhead && state.mailbox !== null && door.addMailbox !== undefined ? (
            <WayButton way={door.addMailbox} kind="two" size="l" icon="plus">
              {join("addMailbox")}
            </WayButton>
          ) : null}
          <WayButton way={door.open} size="l">
            {join(ahead ? "continue" : "openOhmail")}
          </WayButton>
        </>
      }
    >
      <Said
        text={join(ahead && state.mailbox !== null ? "myMailboxes" : "step_done_title")}
        dot={ahead && state.mailbox !== null ? "hot" : "ink"}
        level={1}
      />
    </Page>
  );
}
