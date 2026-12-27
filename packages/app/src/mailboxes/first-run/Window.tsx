import { useEffect, useRef, useState, type ReactNode } from "react";
import { Button, Counters, Menu, MenuItem, Page, Slot, Tag } from "@ohmail/ui/base";
import { SettingLine, SettingNote } from "@ohmail/ui/mail";
import { decisionCountSentence, type WindowChoice } from "@ohmail/app-logic/mailboxes/first-run/rules";
import { displayAddress } from "@ohmail/app-logic/text/idn";
import type { FirstRunDecisionCount } from "@ohmail/app-logic/doors/first-run-host";
import type { MailboxId } from "@ohmail/app-logic/mailboxes/connect/types";
import { SaidWith } from "../../text/Said.js";
import { useLocale, useText } from "../../text/index.js";
import { DoorSheet } from "../../doors/stage/DoorSheet.js";
import { FolderMap, HolderWait } from "./Consent.js";
import { Next, StepForm, refusalOf, stepTop, type StepProps } from "./parts.js";
import { RUNGS } from "./words.js";

/** What agreeing screens in one mailbox: a count so far is said as one while its mail is still being read. */
function mailboxCount(count: FirstRunDecisionCount | null | undefined, say: StepProps["say"]): string {
  if (count === null || count === undefined) return "—";
  return say(count.mirrored ? "onboarding.countFromNew" : "onboarding.countFromNewSoFar", {
    count: count.letters,
  });
}

function BulkMailboxes({
  rows,
  ids,
  counts,
  say,
}: {
  rows: StepProps["run"]["rows"];
  ids: readonly MailboxId[];
  counts: ReadonlyMap<MailboxId, FirstRunDecisionCount | null>;
  say: StepProps["say"];
}): ReactNode {
  return (
    <DoorSheet kind="facts">
      <SettingLine.Table>
        {(rows ?? [])
          .filter((row) => ids.includes(row.id))
          .map((row) => (
            <SettingLine
              key={row.id}
              dense
              label={displayAddress(row.address)}
              value={mailboxCount(counts.get(row.id), say)}
            />
          ))}
      </SettingLine.Table>
    </DoorSheet>
  );
}

export function WindowCounts({
  lead,
  bulkCount,
  reading = false,
  counting = false,
  exact,
  count,
  history,
  number,
  say,
}: {
  /** What agreeing covers, where it is more than the one mailbox. */
  lead?: string | undefined;
  bulkCount: boolean;
  /** Some of several mailboxes are still being read: their counts grow. */
  reading?: boolean;
  /** A count is on its way, or was asked for: its room is kept. */
  counting?: boolean;
  exact: boolean;
  count: FirstRunDecisionCount | null;
  history: number | null;
  number: Intl.NumberFormat;
  say: StepProps["say"];
}): ReactNode {
  return (
    <div className="mbx-run-under">
      {lead === undefined ? null : <SettingNote>{lead}</SettingNote>}
      <div
        className="mbx-run-counts"
        data-kept={!bulkCount && (counting || exact) ? "" : undefined}
        role="status"
        aria-atomic="true"
      >
        {!bulkCount && exact ? (
          <Counters
            rows={[
              {
                figure: number.format(count!.letters),
                words: say(count!.letters === 1 ? "onboarding.countMessage" : "onboarding.countMessages"),
                end: "none",
              },
              {
                figure: number.format(count!.senders),
                words: say(count!.senders === 1 ? "onboarding.countSender" : "onboarding.countSenders"),
                end: "none",
              },
              {
                figure: history === null ? "—" : number.format(history),
                words: say("onboarding.countHistory"),
                end: "none",
              },
            ]}
          />
        ) : bulkCount ? (
          reading ? (
            <p className="mbx-run-status">{say("onboarding.stillReading")}</p>
          ) : null
        ) : count === null ? null : (
          <p className="mbx-run-status">
            {decisionCountSentence((key, values) => say(`onboarding.${key}`, values), count)}
          </p>
        )}
      </div>
      <SettingNote afterAction>{say("onboarding.windowLater")}</SettingNote>
    </div>
  );
}

const WINDOW_LABEL = {
  "90": "win90",
  "180": "win180",
  "365": "windowYear",
  all: "windowEverything",
} as const;

/** The press that agrees, and over it the one line consent needs: never a scroll away from the button. */
function Agree({ run, say, blocked }: Pick<StepProps, "run" | "say"> & { blocked: boolean }): ReactNode {
  return (
    <>
      {run.facts.mailbox?.organizeConsentedAt ? null : (
        <span className="mbx-run-consent">{say("onboarding.nothingMoves")}</span>
      )}
      <Next label={say(run.writes.busy ? "onboarding.agreeing" : "onboarding.agree")} disabled={blocked} />
    </>
  );
}

export function Window({ run, say }: StepProps): ReactNode {
  const { agree, wait, writes } = run;
  const onboarding = useText("onboarding");
  const locale = useLocale();
  const number = new Intl.NumberFormat(locale);
  const count = run.bulk && (run.rows?.length ?? 0) > 1 ? null : agree.count;
  const [open, setOpen] = useState(false);
  const [fromKeyboard, setFromKeyboard] = useState(false);
  const anchor = useRef<HTMLButtonElement>(null);
  const title = say("onboarding.windowTitle");
  const name = say(`onboarding.${WINDOW_LABEL[agree.win]}`);
  const bulkCount = run.bulk && (run.rows?.length ?? 0) > 1;
  const exact = count !== null && count.complete && count.mirrored && count.total === count.letters;
  const blocked = wait.awaiting || writes.busy || (run.bulk && !agree.countsReady);
  const { historyCount } = run.about;
  const [preview, setPreview] = useState<{ window: WindowChoice; count: number | null } | null>(null);
  useEffect(() => {
    if (bulkCount || !exact || historyCount === undefined) return;
    let current = true;
    const show = (count: Awaited<ReturnType<typeof historyCount>>) =>
      current && setPreview({ window: agree.win, count });
    void historyCount(agree.win).then(show, () => show(null));
    return () => {
      current = false;
    };
  }, [bulkCount, exact, historyCount, agree.win]);
  const history = preview?.window === agree.win ? preview.count : null;
  return (
    <StepForm run={run} submit={run.acts.agree}>
      <Page
        {...stepTop(run, say, { back: true })}
        columns={2}
        refusal={refusalOf(run, say)}
        material={
          run.bulk ? (
            <div className="mbx-run-material">
              <BulkMailboxes
                rows={run.rows}
                ids={run.agreementMailboxIds}
                counts={agree.mailboxCounts}
                say={say}
              />
              <FolderMap say={say} history={agree.win !== "all"} />
            </div>
          ) : (
            <FolderMap say={say} history={agree.win !== "all"} />
          )
        }
        acts={<Agree run={run} say={say} blocked={blocked} />}
      >
        <SaidWith
          level={1}
          parts={onboarding.rich(agree.win === "all" ? "organizeAll" : "organizeLast", {
            window: () => (
              <Slot
                kind="fill"
                ref={anchor}
                expanded={open}
                disabled={blocked}
                onPress={(event) => {
                  if (!open) setFromKeyboard(event.detail === 0);
                  setOpen(!open);
                }}
              >
                {name}
              </Slot>
            ),
          })}
        />
        <Menu
          anchor={anchor}
          open={open}
          label={title}
          initialFocusOnTouch={fromKeyboard}
          onClose={() => setOpen(false)}
        >
          {RUNGS.map(({ value, label }) => (
            <MenuItem
              key={value}
              checked={value === agree.win}
              note={value === "365" ? say("onboarding.winDefault") : undefined}
              onPress={() => {
                if (!blocked) agree.setWin(value);
                setOpen(false);
              }}
            >
              {say(label)}
            </MenuItem>
          ))}
        </Menu>
        {!run.bulk && run.mailbox !== null ? (
          <div className="mbx-run-row mbx-run-address">
            <Tag wrap>{displayAddress(run.mailbox.address)}</Tag>
          </div>
        ) : null}
        <WindowCounts
          lead={run.bulk ? say("onboarding.organizeConnectedNote") : undefined}
          bulkCount={bulkCount}
          reading={[...agree.mailboxCounts.values()].some((c) => c !== null && !c.mirrored)}
          counting={agree.counting}
          exact={exact}
          count={count}
          history={history}
          number={number}
          say={say}
        />
        {run.pull.reconnecting ? <Tag>{say("onboarding.pullReconnecting")}</Tag> : null}
        {writes.slow ? (
          <div className="mbx-run-row" role="status">
            <SettingNote>{say("onboarding.writeStillRunning")}</SettingNote>
            <Button kind="two" onPress={run.acts.away}>
              {say("onboarding.pullLeave")}
            </Button>
          </div>
        ) : null}
        {wait.awaiting ? <HolderWait run={run} say={say} /> : null}
      </Page>
    </StepForm>
  );
}
