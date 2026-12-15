import { useEffect, useMemo, useState, type ReactNode } from "react";
import { Button, Dialog } from "@ohmail/ui/base";
import { ActionPanel, SettingLine, SettingNote } from "@ohmail/ui/mail";
import { filerKey } from "@ohmail/app-logic/mail-state/mail-state";
import { subjectOf } from "@ohmail/app-logic/mailboxes/connect/subject";
import { FILER_OF_SERVICE, webFilerOf } from "@ohmail/app-logic/mailboxes/pane/organizer";
import { connectBlock, groupByAddress } from "@ohmail/app-logic/mailboxes/pane/rows";
import { usePane, type PaneGround, type PaneModel } from "@ohmail/app-logic/mailboxes/pane/use-pane";
import { verbsOf, type PaneVerbs } from "@ohmail/app-logic/mailboxes/pane/verbs";
import {
  NONE,
  type ConnectWire,
  type HostCapabilities,
  type MailboxesWire,
  type None,
} from "../../host/index.js";
import type { CalendarHalfSlot, ConnectAsk, FactorSlot } from "../connect/contract.js";
import { PaneLines } from "./Lines.js";
import { OutlookConnect } from "./OutlookConnect.js";
import { Removal } from "./Removal.js";
import { Row, type MailboxActions } from "./Row.js";
import { useSay } from "./say.js";
import "./placement.css";

export interface MailboxesPaneProps {
  /** The host supplies actions and facts. The pane owns the rows and their layout. */
  readonly controls?: {
    readonly invalid: readonly string[];
    readonly add?: (() => void) | undefined;
    readonly handoff?: { label: string; description: string; action: string; failed: () => void } | undefined;
    row(m: import("@ohmail/app-logic/mailboxes/pane/types").MailboxRow): MailboxActions;
  };
  /** The pane's own calls: the shell's `wires.mailboxes`. */
  readonly wire: MailboxesWire | None;
  /** The connect form's calls, for an edit or a reconnect in a row: the shell's `wires.connect`. */
  readonly connect: ConnectWire | None;
  /** The host confirmed the account whose mailbox list this pane draws. */
  readonly deviceReady?: boolean;
  readonly capability: HostCapabilities["mailboxes"];
  /** Whose service this is: who files a mailbox it organizes, in words. */
  readonly service: HostCapabilities["service"];
  /** The doors' second-factor dialog, as the shell fills it. */
  readonly factor: FactorSlot | None;
  readonly holdEdit?: ConnectAsk["holdLeave"];
  /** The calendar's half of a mailbox, where a shell has one. */
  readonly calendar: CalendarHalfSlot | None;
  readonly calendarReuse?: (id: string) => Promise<boolean>;
  /** The route's word for a mailbox: a claim, opened only where the account's own rows hold it. */
  readonly opened: string | null;
  /** The first run can open: its add run and its run again. */
  readonly stage: boolean;
  /** Settings lists the Subscription pane beside this one: the refusal's pointer names it. */
  readonly subscriptionPane: boolean;
  openPlans?(): void;
  /** To the first run's add run, or its run again. */
  go(run: "add" | "again"): void;
  /** The mail state's reading and re-read, and the engine's sync. */
  readonly ground: PaneGround & { readonly importing: boolean };
  /** Nobody is looking: the tick reads nothing. */
  readonly hidden: () => boolean;
}

/** The line the dialog is handed: which write the factor authorises. */
const FACTOR_LINE = {
  remove: "factorBodyRemove",
  erase: "factorBodyErase",
  organize: "factorBodyTakeover",
} as const;

/**
 * SETTINGS › MAILBOXES. One row per mailbox, on the kit's account row, that opens in place; what it may change follows
 * the shell's answers alone. Connecting goes to the first run's add run; an edit or a reconnect is the one connect
 * form, in the opened row. A shell with no wire draws nothing.
 */
export function MailboxesPane(props: MailboxesPaneProps): ReactNode {
  const verbs = verbsOf({
    capability: props.capability,
    wire: props.wire,
    connect: props.connect,
    stage: props.stage,
  });
  if (!verbs.listed || props.wire === NONE) return null;
  return <Listed {...props} wire={props.wire} verbs={verbs} />;
}

function Listed(
  props: MailboxesPaneProps & { readonly wire: MailboxesWire; readonly verbs: PaneVerbs },
): ReactNode {
  const { wire, connect, factor, verbs, ground } = props;
  const say = useSay();
  const filer = FILER_OF_SERVICE[props.service];
  const signIn = connect === NONE ? NONE : connect.signIn;
  const { controls } = props;
  const model = usePane({
    wire,
    factor: factor !== NONE,
    hidden: props.hidden,
    ground,
    returned: signIn === NONE ? NONE : signIn.returned,
    filer: webFilerOf(filer),
  });
  const open = useOpenRows(model, props.opened);
  const rows = model.list.rows;
  const editing = useState<string | null>(null);

  // Whether another may be connected is read again whenever the pane comes back to rest.
  const resting = model.gated.state.at !== "trying" && model.removal.removing === null && editing[0] === null;
  const { readAllowance } = model.list;
  useEffect(() => {
    if (resting) readAllowance();
  }, [readAllowance, resting]);

  const groups = useMemo(
    () => (model.list.behind || rows === null ? [] : groupByAddress(rows)),
    [model.list.behind, rows],
  );
  const live = rows === null ? null : rows.filter((m) => m.status !== "disabled").length;
  const allowance = model.list.allowance;
  const block = connectBlock({
    emailVerified: allowance?.emailVerified ?? null,
    access: allowance?.access ?? null,
    enabledCount: live,
  });
  const canAdd = model.list.allowanceRead && verbs.connect && block === null;
  const importingSole = ground.importing && live === 1;

  return (
    <div className="mbx-pane" role="group" aria-label={say({ key: filerKey("heading", filer) })}>
      {(!controls || model.lines.error || model.lines.notice) && (
        <PaneLines model={model} microsoftApproval={signIn === NONE ? undefined : signIn.microsoftApproval} />
      )}
      {controls ? <MailboxSetup controls={controls} /> : null}
      {groups.map(({ shown, superseded }) => (
        <Row
          key={shown.id}
          m={shown}
          actions={controls?.row(shown)}
          superseded={superseded}
          model={model}
          verbs={verbs}
          connect={connect}
          deviceReady={props.deviceReady}
          factor={factor}
          holdEdit={props.holdEdit}
          calendar={props.calendar}
          filer={webFilerOf(filer)}
          importingSole={importingSole}
          canAdd={canAdd}
          open={open.has(shown.id)}
          onToggle={() => open.toggle(shown.id)}
          editing={editing}
        />
      ))}
      {canAdd ? (
        <OutlookConnect
          add={() => props.go("add")}
          again={verbs.setupAgain && rows !== null && rows.length > 0 ? () => props.go("again") : undefined}
        />
      ) : null}
      {model.list.allowanceRead && verbs.connect && block !== null && block !== "at_limit" ? (
        <SettingNote>{say({ key: `blocked_${block}` })}</SettingNote>
      ) : null}
      {model.list.allowanceRead && verbs.connect && block === "at_limit" ? (
        <AllowanceDialog
          count={live ?? 0}
          limit={allowance?.access?.mailboxes ?? 0}
          openPlans={props.subscriptionPane ? props.openPlans : undefined}
        />
      ) : null}
      {verbs.out && wire.out !== NONE ? (
        controls?.handoff ? (
          <SettingLine label={controls.handoff.label} description={controls.handoff.description}>
            <Button
              kind="two"
              icon="go"
              onPress={() => {
                if (wire.out !== NONE) void Promise.resolve(wire.out()).catch(controls.handoff!.failed);
              }}
            >
              {controls.handoff.action}
            </Button>
          </SettingLine>
        ) : (
          <div className="mbx-pane-acts">
            <Button kind="two" icon="go" onPress={wire.out}>
              {say({ key: "desktopOpenSetup" })}
            </Button>
          </div>
        )
      ) : null}
      {verbs.setupAgain &&
      rows !== null &&
      rows.length > 0 &&
      (!model.list.allowanceRead || !verbs.connect || block !== null) ? (
        <SetupAgain again={() => props.go("again")} />
      ) : null}
      {/* The removal's confirmation over the window, for the row it was opened on; the factor's dialog over it. */}
      <Removal model={model} verbs={verbs} calendarReuse={props.calendarReuse} />
      {/* The one second-factor dialog, for the press the server parked; its line names which write it authorises. */}
      {model.gated.asking !== null && factor !== NONE && model.gated.state.at === "asking"
        ? factor({ ...model.gated.asking, line: say({ key: FACTOR_LINE[model.gated.state.act.verb] }) })
        : null}
    </div>
  );
}

function MailboxSetup({ controls }: { controls: NonNullable<MailboxesPaneProps["controls"]> }) {
  const say = useSay();
  return (
    <>
      {controls.add ? (
        <SettingLine label={say({ key: "desktopAdd" })} description={say({ key: "desktopAddWhy" })}>
          <Button kind="ink" onPress={controls.add}>
            {say({ key: "desktopAddAction" })}
          </Button>
        </SettingLine>
      ) : null}
      {controls.invalid.map((address, index) => (
        <div key={index} role="alert">
          <SettingNote warn>
            {address} · {say({ key: "probe_unknown" })}
          </SettingNote>
        </div>
      ))}
    </>
  );
}

function SetupAgain({ again }: { readonly again: () => void }) {
  const say = useSay();
  return (
    <ActionPanel
      label={say({ key: "setupAgain" })}
      items={[
        {
          id: "setup-again",
          label: say({ key: "setupAgain" }),
          icon: "pull",
          kind: "soft",
          rank: 0,
          onPress: again,
        },
      ]}
    />
  );
}

function AllowanceDialog({
  count,
  limit,
  openPlans,
}: {
  readonly count: number;
  readonly limit: number;
  readonly openPlans?: () => void;
}) {
  const say = useSay();
  const [open, setOpen] = useState(false);
  const add = say({ key: "connect" });
  return (
    <>
      <ActionPanel
        label={add}
        items={[{ id: "add", label: add, icon: "plus", kind: "ink", rank: 0, onPress: () => setOpen(true) }]}
      />
      <Dialog
        open={open}
        onClose={() => setOpen(false)}
        title={say({ key: "limitTitle", values: { count, limit } })}
        line={say({ key: "limitLine" })}
        confirm={
          openPlans
            ? {
                label: say({ key: "plans" }),
                onPress: () => {
                  setOpen(false);
                  openPlans();
                },
              }
            : undefined
        }
        cancel={{ label: say({ key: "cancel" }) }}
      />
    </>
  );
}

/**
 * WHICH ROWS STAND OPEN: those the person opened, kept while the pane stands, and the one the route's word names
 * where the account's own rows hold it. The word opens; it never presses.
 */
function useOpenRows(model: PaneModel, word: string | null) {
  const [open, setOpen] = useState<ReadonlySet<string>>(() => new Set());
  const rows = model.list.rows;
  const named = word === null ? null : subjectOf(rows, word, "run");
  const id = named?.state === "mailbox" ? (named.mailbox?.id ?? null) : null;
  useEffect(() => {
    if (id !== null) setOpen((s) => (s.has(id) ? s : new Set(s).add(id)));
  }, [id]);
  return {
    has: (rowId: string) => open.has(rowId),
    toggle: (rowId: string) =>
      setOpen((s) => {
        const next = new Set(s);
        if (next.has(rowId)) next.delete(rowId);
        else next.add(rowId);
        return next;
      }),
  };
}
