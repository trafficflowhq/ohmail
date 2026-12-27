/** The browser keeps the request in view while the person confirms it. */
import { useState, type ReactNode } from "react";
import { Button, Field, Page, Sentence } from "@ohmail/ui/base";
import { NONE, type None } from "../../host/contract.js";
import { useText, type Text } from "../../text/index.js";
import { clock } from "../stage/clock.js";
import { DoorForm } from "../stage/DoorForm.js";
import { ColdMark } from "../stage/ColdMark.js";
import { Break, DoorLine, Fact, Heavy, Note } from "../stage/DoorLine.js";
import { Said, SaidWith } from "../../text/Said.js";
import { StepUpDialog } from "../step-up/StepUpDialog.js";
import type { ApproveAsked, ApproveDoor, ApproveState } from "./door.js";

/** When and from where it asked: a network class, never an address, and nothing where the server named none. */
function whenOf(asked: ApproveAsked, t: Text): string {
  if (asked.network === null)
    return asked.minutes < 1
      ? t("requestedJustNowNoNetwork")
      : t("requestedMinutesAgoNoNetwork", { minutes: asked.minutes });
  return asked.minutes < 1
    ? t("requestedJustNow", { network: asked.network })
    : t("requestedMinutesAgo", { minutes: asked.minutes, network: asked.network });
}

/** One or two sentences under the page's sentence, as the kit's page takes them. */
const refusalOf = (said: (string | null)[]): readonly [string] | readonly [string, string] | undefined => {
  const [first, second] = said.filter((s): s is string => s !== null);
  if (first === undefined) return undefined;
  return second === undefined ? [first] : [first, second];
};

function instructions(asked: ApproveAsked): string {
  if (asked.automatic || asked.legacyApproval) return asked.networkUnknown ? "networkUnknown" : "onlyYours";
  if (asked.authenticator) return "authenticatorCode";
  if (asked.otherNetwork) {
    if (!asked.browserCodeAvailable) return "sameNetworkRequired";
    return asked.bindingRequired ? "bindingCode" : "browserCodeOffer";
  }
  if (!asked.codeRequired) return "onlyYours";
  return asked.networkUnknown ? "networkUnknown" : "deviceCode";
}

/** The page's line where there is a computer to confirm: its facts, the line that matters, and the time left. */
function AskLine({
  state,
  t,
  app,
}: {
  app: string;
  state: Extract<ApproveState, { at: "ask" }>;
  t: Text;
}): ReactNode {
  const { asked } = state;
  return (
    <DoorLine>
      {asked.platform !== null ? (
        <Fact>{app === "ohcal" ? asked.platform + " · " + t("calendarOnly") : asked.platform}</Fact>
      ) : null}
      <Fact>{whenOf(asked, t)}</Fact>
      {asked.account !== null ? <Fact>{t("signsIn", { email: asked.account })}</Fact> : null}
      <Break />
      <Heavy>{t(state.factor ? "onlyYours" : instructions(asked), { app })}</Heavy>
      <Break />
      {/* A busy server's wait stands where the time left stands: Confirm stays live meanwhile. */}
      <Fact>
        {state.retryIn !== null
          ? t("busyRetrying", { seconds: state.retryIn })
          : t("left", { time: clock(asked.remaining) })}
      </Fact>
    </DoorLine>
  );
}

function Ask({
  door,
  state,
  t,
}: {
  door: ApproveDoor;
  state: Extract<ApproveState, { at: "ask" }>;
  t: Text;
}): ReactNode {
  const { asked } = state;
  const app = door.app ?? "ohmail";
  const waiting = state.retryIn !== null;
  const [code, setCode] = useState("");
  const needsCode = !asked.automatic && (asked.otherNetwork ? asked.bindingRequired : asked.codeRequired);
  const blocked =
    ((asked.automatic || asked.legacyApproval) && asked.networkUnknown) ||
    (asked.otherNetwork && !asked.automatic && !asked.legacyApproval && !asked.browserCodeAvailable) ||
    (needsCode && (asked.networkUnknown || code.length !== 6)) ||
    (state.busy && !waiting);
  const phone = asked.platform === "iOS" || asked.platform === "Android";
  const confirm = () => {
    if (blocked) return;
    if (asked.authenticator) setCode("");
    if (needsCode) door.confirm(code);
    else door.confirm();
  };
  const page = (
    <Page
      back={<ColdMark />}
      refusal={refusalOf([asked.otherNetwork ? t("otherNetwork") : null, state.refusal])}
      material={
        <>
          <AskLine state={state} t={t} app={app} />
          {state.factor ? (
            <StepUpDialog
              door={door.stepUp}
              {...door.factor}
              approval={{
                automatic: !!asked.automatic,
                confirm: t("confirm"),
                deny: t("deny"),
                onDeny: door.deny,
              }}
            />
          ) : needsCode && !asked.networkUnknown ? (
            <div className="way-door-fields" data-under="">
              <Field
                bare
                label={t(instructions(asked), { app })}
                placeholder={t("digits")}
                inputMode="numeric"
                autoComplete="off"
                maxLength={6}
                value={code}
                onChange={(value) => setCode(value.replace(/\D/g, ""))}
                disabled={state.busy}
              />
            </div>
          ) : null}
        </>
      }
      acts={
        state.factor ? null : (
          <>
            <Button size="l" type="submit" disabled={blocked}>
              {state.busy && !waiting ? t("working") : t("confirm")}
            </Button>
            <Button kind="two" size="l" onPress={door.deny}>
              {t("deny")}
            </Button>
            {!asked.automatic && door.switchCode ? (
              <Button
                kind="quiet"
                size="l"
                disabled={state.busy}
                onPress={() => {
                  setCode("");
                  door.switchCode?.();
                }}
              >
                {t(asked.authenticator ? "useDevice" : "useAuthenticator", { app })}
              </Button>
            ) : null}
          </>
        )
      }
    >
      {asked.label === null ? (
        <Said text={t(phone ? "phoneTitle" : "title")} />
      ) : (
        /* The computer's name stands whole, as the computer gave it: drawn as text, never as markup. */
        <SaidWith
          parts={t.rich(phone ? "phoneTitleOn" : "titleOn", {
            app,
            computer: asked.label,
            name: (chunks: ReactNode) => <span className="way-nb">{chunks}</span>,
          })}
        />
      )}
    </Page>
  );
  return (
    <>
      {state.factor ? page : <DoorForm onSubmit={confirm}>{page}</DoorForm>}
      {/* The wait is said as it counts, as the shipped page did; the tag shows it. */}
      {waiting ? (
        <p className="way-unseen" role="status">
          {t("busyRetrying", { seconds: state.retryIn ?? 0 })}
        </p>
      ) : null}
    </>
  );
}

function Waiting({
  app = "ohmail",
  deny,
  state,
}: Pick<ApproveDoor, "app" | "deny"> & {
  state: Extract<ApproveState, { at: "handover" | "declining" }>;
}): ReactNode {
  const declining = state.at === "declining";
  const status = declining
    ? state.refusal
      ? "tryDeclineAgain"
      : "declining"
    : state.elsewhere
      ? "confirmedElsewhere"
      : state.waitingForClaim
        ? "waiting"
        : "handover";
  const t = useText("approve");
  return (
    <Page
      back={<ColdMark />}
      refusal={declining && state.refusal ? [state.refusal] : undefined}
      acts={
        <Button kind="two" size="l" onPress={deny} disabled={declining && state.busy}>
          {t("deny")}
        </Button>
      }
    >
      <div role="status">
        <Said text={t(status, { app })} level={1} />
      </div>
    </Page>
  );
}

function Fallback({
  door,
  state,
  t,
}: {
  door: ApproveDoor;
  state: Extract<ApproveState, { at: "code" }>;
  t: Text;
}): ReactNode {
  return (
    <Page
      back={<ColdMark />}
      material={
        <DoorLine>
          <Heavy>
            {t(door.copied ? "pasteCode" : door.copied === false ? "copyFailed" : "browserCodeInstructions")}
          </Heavy>
          <Break />
          <Fact>{t("left", { time: clock(state.remaining) })}</Fact>
        </DoorLine>
      }
      acts={
        <>
          {door.copyCode ? (
            <Button size="l" onPress={door.copyCode} disabled={state.busy}>
              {t("copyCode")}
            </Button>
          ) : null}
          <Button kind="two" size="l" onPress={door.deny}>
            {t("deny")}
          </Button>
        </>
      }
    >
      <div role="status">
        <Said level={1} text={t("codeTitle", { app: door.app ?? "ohmail" })} />
        <Sentence size="xl">
          <span className="way-code">{state.code}</span>
        </Sentence>
      </div>
    </Page>
  );
}

export function ApprovePage({ door }: { door: ApproveDoor | None }): ReactNode {
  const t = useText("approve");
  const back = <ColdMark />;
  if (door === NONE)
    return (
      <Page back={back} line={t("unavailableBody")} acts={null}>
        <Said text={t("unavailableTitle")} />
      </Page>
    );
  const { state } = door;
  const title = <Said text={t("phone" in state && state.phone ? "phoneTitle" : "title")} />;
  const decline = (
    <Button kind="two" size="l" onPress={door.deny}>
      {t("deny")}
    </Button>
  );
  switch (state.at) {
    case "closed":
      return (
        <Page back={back} material={<DoorLine>{<Note>{t("notOffered")}</Note>}</DoorLine>} acts={null}>
          <Said text={t("unavailableTitle")} dot="ink" />
        </Page>
      );
    case "bare":
      return (
        <Page back={back} line={t("missing")} acts={null}>
          {title}
        </Page>
      );
    case "checking":
      return (
        <div className="way-live" aria-live="polite">
          <Page
            back={back}
            line={state.retryIn === null ? t("working") : t("busyRetrying", { seconds: state.retryIn })}
            acts={state.canDeny ? decline : null}
          >
            {title}
          </Page>
        </div>
      );
    case "unchecked":
      return (
        <Page back={back} refusal={[t("signInUnchecked")]} acts={state.canDeny ? decline : null}>
          {title}
        </Page>
      );
    case "refused":
      return (
        <Page back={back} refusal={[state.said]} acts={null}>
          {title}
        </Page>
      );
    case "gone":
      return (
        <Page back={back} refusal={[state.said ?? t(state.phone ? "expiredPhone" : "expired")]} acts={null}>
          {title}
        </Page>
      );
    case "declining":
    case "handover":
      return <Waiting state={state} app={door.app ?? "ohmail"} deny={door.deny} />;
    case "code":
      return <Fallback door={door} state={state} t={t} />;
    case "done":
      return (
        <Page back={back} line={t(state.late ? "late" : "doneBody")} acts={null}>
          <div role="status">
            <Said level={1} text={t("doneTitle")} dot="ink" />
          </div>
        </Page>
      );
    case "denied":
      return (
        <Page back={back} line={t(state.phone ? "phoneReturn" : "deniedBody")} acts={null}>
          <Said text={t("deniedTitle")} dot="ink" />
        </Page>
      );
    case "ask":
      return <Ask door={door} state={state} t={t} />;
  }
}
