/** What every step of the join shares: the progress it lists, the sentences under the page's own, Sign out again. */
import type { ReactNode } from "react";
import { StepDots } from "@ohmail/ui/base";
import type { Text } from "../../text/index.js";
import type { JoinDoor, JoinState } from "./door.js";
import { SETUP_STAGES, setupStageIndex } from "../setup-progress.js";
import { WayButton } from "../stage/way.js";

export function JoinSignIn({ door, join, size }: { door: JoinDoor; join: Text; size?: "l" }): ReactNode {
  if (door.signedIn) return null;
  return (
    <WayButton way={door.signIn} kind="quiet" size={size}>
      {join("signIn")}
    </WayButton>
  );
}

export function JoinBack({
  door,
  join,
  signIn = false,
  children,
}: {
  door: JoinDoor;
  join: Text;
  signIn?: boolean;
  children?: ReactNode;
}): ReactNode {
  return (
    <span className="way-join-row way-join-back">
      <WayButton way={door.leave} kind="quiet">
        {join("leave")}
      </WayButton>
      {signIn && <JoinSignIn door={door} join={join} />}
      {children}
    </span>
  );
}

export { refusalOf, SignOutAgain, type Refusal } from "../stage/pending.js";

/** The account screens share one stage dot. Connecting a mailbox moves to the next stage. */
const ACCOUNT_PART = { invite: 1, account: 1, sent: 2, verify: 2, factor: 3, codes: 4 } as const;

export function Progress({
  door,
  join,
  mailboxPart,
}: {
  door: JoinDoor;
  join: Text;
  mailboxPart?: number;
}): ReactNode {
  const { state } = door;
  const at = state.at;
  const total = SETUP_STAGES.length;
  const stage =
    state.at === "done"
      ? state.mailbox !== null && state.decisionAhead
        ? /* "My mailboxes." is the mailbox's own stage: organizing starts with the next page. */
          setupStageIndex("mailbox")
        : state.resumeAt
          ? setupStageIndex(state.resumeAt)
          : state.decisionAhead
            ? setupStageIndex("consent")
            : total
      : at === "mailbox"
        ? setupStageIndex("mailbox")
        : 0;
  const part = stage === 0 && at in ACCOUNT_PART ? ACCOUNT_PART[at as keyof typeof ACCOUNT_PART] : null;
  const counter = `${Math.min(stage + 1, total)}/${total}`;
  if (stage === total)
    return <StepDots label={join("progressComplete")} steps={total} at={stage} sub={counter} />;
  const name = join(`rail_${SETUP_STAGES[stage]!}`);
  if (mailboxPart !== undefined) {
    return (
      <StepDots
        label={join("progressMailbox", { stage: stage + 1, name, part: mailboxPart })}
        steps={total}
        at={stage}
        sub={counter}
      />
    );
  }
  const said =
    part === null
      ? join("progressStage", { stage: stage + 1, name })
      : join("progressAccount", { stage: stage + 1, name, part });
  const label = at === "plan" ? join("progressPlan", { stage: stage + 1, name }) : said;
  return <StepDots label={label} steps={total} at={stage} sub={counter} />;
}

/** What each step hands its part. */
export interface StepProps<S extends JoinState["at"]> {
  readonly door: JoinDoor;
  readonly state: Extract<JoinState, { at: S }>;
  readonly join: Text;
  readonly progress: ReactNode;
}
