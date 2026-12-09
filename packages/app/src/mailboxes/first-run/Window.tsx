import { useEffect, useRef, useState, type ReactNode } from "react";
import { Button, Counters, Menu, MenuItem, Page, Slot, Tag } from "@ohmail/ui/base";
import { SettingLine, SettingNote } from "@ohmail/ui/mail";
import { decisionCountSentence, type WindowChoice } from "@ohmail/app-logic/mailboxes/first-run/rules";
import type { FirstRunDecisionCount } from "@ohmail/app-logic/doors/first-run-host";
import type { MailboxId } from "@ohmail/app-logic/mailboxes/connect/types";
import { SaidWith } from "../../text/Said.js";
import { useLocale, useText } from "../../text/index.js";
import { DoorSheet } from "../../doors/stage/DoorSheet.js";
import { FolderMap, HolderWait } from "./Consent.js";
import { Next, StepForm, refusalOf, stepTop, type StepProps } from "./parts.js";
import { RUNGS } from "./words.js";

function BulkMailboxes({
  rows,
  ids,
  counts,
  say,
  number,
}: {
  rows: StepProps["run"]["rows"];
  ids: readonly MailboxId[];
  counts: ReadonlyMap<MailboxId, FirstRunDecisionCount | null>;
  say: StepProps["say"];
  number: Intl.NumberFormat;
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
              label={row.address}
              value={
                counts.get(row.id) === null || counts.get(row.id) === undefined
                  ? "—"
                  : `${number.format(counts.get(row.id)!.letters)} ${say(
                      counts.get(row.id)!.letters === 1
                        ? "onboarding.countMessage"
                        : "onboarding.countMessages",
                    )}`
              }
            />
          ))}
      </SettingLine.Table>
    </DoorSheet>
  );
}

export function WindowCounts({
  bulkCount,
  exact,
  count,
  history,
  number,
  say,
}: {
  bulkCount: boolean;
  exact: boolean;
  count: FirstRunDecisionCount | null;
  history: number | null;
  number: Intl.NumberFormat;
  say: StepProps["say"];
}): ReactNode {
  return (
    <>
      <div role="status" aria-atomic="true">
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
        ) : bulkCount || count === null ? null : (
          <p className="mbx-run-status">
            {decisionCountSentence((key, values) => say(`onboarding.${key}`, values), count)}
          </p>
        )}
      </div>
      <SettingNote afterAction>{say("onboarding.windowLater")}</SettingNote>
    </>
  );
}

const WINDOW_LABEL = {
  "90": "win90",
  "180": "win180",
  "365": "windowYear",
  all: "windowEverything",
} as const;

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
    void historyCount(agree.win).then((count) => {
      if (current) setPreview({ window: agree.win, count });
    });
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
        trail={run.bulk || run.mailbox === null ? undefined : <Tag wrap>{run.mailbox.address}</Tag>}
        line={run.facts.mailbox?.organizeConsentedAt ? undefined : [{ note: say("onboarding.nothingMoves") }]}
        refusal={refusalOf(run, say)}
        material={
          run.bulk ? (
            <div className="mbx-run-material">
              <BulkMailboxes
                rows={run.rows}
                ids={run.agreementMailboxIds}
                counts={agree.mailboxCounts}
                say={say}
                number={number}
              />
              <FolderMap say={say} history={agree.win !== "all"} />
            </div>
          ) : (
            <FolderMap say={say} history={agree.win !== "all"} />
          )
        }
        acts={
          <Next label={say(writes.busy ? "onboarding.agreeing" : "onboarding.agree")} disabled={blocked} />
        }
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
        {run.bulk ? <SettingNote>{say("onboarding.organizeConnectedNote")}</SettingNote> : null}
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
        <WindowCounts
          bulkCount={bulkCount}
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
