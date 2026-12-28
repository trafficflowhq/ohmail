import {
  useEffect,
  useMemo,
  useRef,
  useState,
  type Dispatch,
  type ReactNode,
  type SetStateAction,
} from "react";
import { createPortal } from "react-dom";
import { Button, Dialog } from "@ohmail/ui/base";
import { SettingLine, SettingNote, type PanelVerb } from "@ohmail/ui/mail";
import { filerKey } from "@ohmail/app-logic/mail-state/mail-state";
import { subjectOf } from "@ohmail/app-logic/mailboxes/connect/subject";
import { FILER_OF_SERVICE, webFilerOf } from "@ohmail/app-logic/mailboxes/pane/organizer";
import { connectBlock, groupByAddress } from "@ohmail/app-logic/mailboxes/pane/rows";
import type { MailboxRow } from "@ohmail/app-logic/mailboxes/pane/types";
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
import { PageVerbs } from "../../settings/PageFoot.js";
import { PaneLines } from "./Lines.js";
import { Removal } from "./Removal.js";
import { Row, answersSignIn, type MailboxActions, type RowProps } from "./Row.js";
import { useSay } from "./say.js";
import { useSignInAgain } from "./sign-in-again.js";
import "./placement.css";

export interface MailboxesPaneProps {
  /** The host supplies actions and facts. The pane owns the rows and their layout. */
  readonly controls?: {
    readonly invalid: readonly string[];
    readonly add?: (() => void) | undefined;
    readonly handoff?: { label: string; description: string; action: string; failed: () => void } | undefined;
    row(m: MailboxRow): MailboxActions;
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
  /**
   * Which rows stand open and how they open or shut, held above the pane by the page: the page's notice yields only
   * while the row it is about stands open. Where the page holds none, the pane holds its own.
   */
  readonly openRows?: OpenRows;
  /** Told which rows can answer a refused sign-in on this page, by the question the row itself asks: the page's notice is named by them. */
  readonly onAnswerable?: (answerable: ReadonlySet<string>) => void;
  /** The mailbox whose sign-in the page's notice was pressed for, once per press: its form opens with its row. */
  readonly signIn?: { readonly mailbox: string } | null;
  /** The address where a refused sign-in is answered, on a device that changes no mailbox itself: its form on the web. */
  readonly signInOnWeb?: ((mailbox: string) => string) | undefined;
  /** The first run can open: its add run and its run again. */
  readonly stage: boolean;
  /** Settings lists the Subscription pane beside this one: the refusal's pointer names it. */
  readonly subscriptionPane: boolean;
  openPlans?(): void;
  /** To the first run's add run, or its run again. */
  go(run: "add" | "again"): void;
  /** The mail state's reading and re-read, and the engine's sync. */
  readonly ground: PaneGround & { readonly importing: boolean };
  /** The page's foot, where the pane's own verbs stand; null until it is drawn. Left out: they stand under the rows. */
  readonly foot?: HTMLElement | null;
  /** Nobody is looking: the tick reads nothing. */
  readonly hidden: () => boolean;
}

/** The rows that stand open, and the setter that opens or shuts them. */
export interface OpenRows {
  readonly rows: ReadonlySet<string>;
  readonly setOpen: Dispatch<SetStateAction<ReadonlySet<string>>>;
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
  const approval = signIn === NONE ? undefined : signIn.microsoftApproval;
  const { controls, onAnswerable } = props;
  const model = usePane({
    wire,
    factor: factor !== NONE,
    hidden: props.hidden,
    ground,
    returned: signIn === NONE ? NONE : signIn.returned,
    filer: webFilerOf(filer),
  });
  const open = useOpenRows(model, props.opened, props.openRows);
  const rows = model.list.rows;
  const answering = useSignInAgain({ model, verbs, connect, open, pressed: props.signIn, controls });

  // Which rows can answer a refused sign-in here, told to the page once per change: the page's notice is named by
  // the question the row itself asks — its form, or the host's own action on the row.
  const told = useRef<ReadonlySet<string> | null>(null);
  useEffect(() => {
    if (onAnswerable === undefined || rows === null) return;
    const ids = new Set<string>();
    for (const m of rows)
      if (answersSignIn(m, verbs, connect, Boolean(controls?.row(m).signIn))) ids.add(m.id);
    const held = told.current;
    if (held !== null && held.size === ids.size && [...ids].every((x) => held.has(x))) return;
    told.current = ids;
    onAnswerable(ids);
  }, [onAnswerable, rows, verbs, connect, controls]);

  // Whether another may be connected is read again whenever the pane comes back to rest.
  const resting =
    model.gated.state.at !== "trying" && model.removal.removing === null && answering.editing === null;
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
  const atLimit = model.list.allowanceRead && verbs.connect && block === "at_limit";
  const [limitAsked, setLimitAsked] = useState(false);
  // One way to add: the host's own setup, the first run, or the plan's limit said before either.
  const add = controls?.add ?? (canAdd ? () => props.go("add") : atLimit ? () => setLimitAsked(true) : null);
  const again = verbs.setupAgain && rows !== null && rows.length > 0 ? () => props.go("again") : null;
  const acts = <PaneActs add={add} again={again} />;
  const importingSole = ground.importing && live === 1;
  const out = wayOut(verbs.out && wire.out !== NONE ? wire.out : null, controls?.handoff, say);

  return (
    <div className="mbx-pane" role="group" aria-label={say({ key: filerKey("heading", filer) })}>
      {(!controls || model.lines.error || model.lines.notice) && (
        <PaneLines model={model} told={answering.stands} microsoftApproval={approval} />
      )}
      {controls ? <InvalidMailboxes addresses={controls.invalid} /> : null}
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
          out={signInOut(props.signInOnWeb, shown.id, say) ?? out}
          service={props.service}
          open={open.has(shown.id)}
          onToggle={() => open.toggle(shown.id)}
          {...answering.row(shown)}
        />
      ))}
      {model.list.allowanceRead && verbs.connect && block !== null && block !== "at_limit" ? (
        <SettingNote>{say({ key: `blocked_${block}` })}</SettingNote>
      ) : null}
      {out ? <WayOut out={out} handoff={controls?.handoff} /> : null}
      {props.foot === undefined ? acts : props.foot && createPortal(acts, props.foot)}
      {atLimit && limitAsked ? (
        <LimitDialog
          count={live ?? 0}
          limit={allowance?.access?.mailboxes ?? 0}
          openPlans={props.subscriptionPane ? props.openPlans : undefined}
          close={() => setLimitAsked(false)}
        />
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

type Handoff = NonNullable<MailboxesPaneProps["controls"]>["handoff"];
type Out = Extract<RowProps["out"], { open(): void }>;

/** The way to one mailbox's own form on the web, from a copy of a managed account: a link, which a desktop's shell opens as one. */
const signInOut = (at: MailboxesPaneProps["signInOnWeb"], id: string, say: ReturnType<typeof useSay>) =>
  at && { label: say({ key: "signInAgainAction" }), href: at(id) };

/** The way to where this host's mailboxes are changed: named by the host, else the setup page. */
function wayOut(leave: (() => void) | null, handoff: Handoff, say: ReturnType<typeof useSay>): Out | null {
  if (leave === null) return null;
  return {
    label: handoff?.action ?? say({ key: "desktopOpenSetup" }),
    open: () => void Promise.resolve(leave()).catch(() => handoff?.failed()),
  };
}

function WayOut({ out, handoff }: { readonly out: Out; readonly handoff: Handoff }) {
  const press = (
    <Button kind="two" icon="go" onPress={out.open}>
      {out.label}
    </Button>
  );
  return handoff ? (
    <SettingLine label={handoff.label} description={handoff.description}>
      {press}
    </SettingLine>
  ) : (
    <div className="mbx-pane-acts">{press}</div>
  );
}

function InvalidMailboxes({ addresses }: { addresses: readonly string[] }) {
  const say = useSay();
  return addresses.map((address, index) => (
    <div key={index} role="alert">
      <SettingNote warn>
        {address} · {say({ key: "probe_unknown" })}
      </SettingNote>
    </div>
  ));
}

/** Add a mailbox and Run setup again, each where it may be pressed. */
function PaneActs({
  add,
  again,
}: {
  readonly add: (() => void) | null;
  readonly again: (() => void) | null;
}) {
  const say = useSay();
  const verbs: PanelVerb[] = [];
  if (add)
    verbs.push({
      id: "add",
      label: say({ key: "connect" }),
      icon: "plus",
      kind: "ink",
      rank: 0,
      onPress: add,
    });
  if (again)
    verbs.push({
      id: "setup-again",
      label: say({ key: "setupAgain" }),
      icon: "pull",
      kind: "soft",
      rank: 1,
      onPress: again,
    });
  return <PageVerbs label={say({ key: add ? "connect" : "setupAgain" })} verbs={verbs} />;
}

function LimitDialog({
  count,
  limit,
  openPlans,
  close,
}: {
  readonly count: number;
  readonly limit: number;
  readonly openPlans?: () => void;
  readonly close: () => void;
}) {
  const say = useSay();
  return (
    <Dialog
      open
      onClose={close}
      title={say({ key: "limitTitle", values: { count, limit } })}
      line={say({ key: "limitLine" })}
      confirm={
        openPlans
          ? {
              label: say({ key: "plans" }),
              onPress: () => {
                close();
                openPlans();
              },
            }
          : undefined
      }
      cancel={{ label: say({ key: "cancel" }) }}
    />
  );
}

/**
 * WHICH ROWS STAND OPEN: those the person opened, kept while the pane stands, and the one the route's word names
 * where the account's own rows hold it. The word opens; it never presses. The page may hold the set above the pane,
 * so its notice yields only while the row it is about stands open; where it does not, the pane holds its own.
 */
function useOpenRows(model: PaneModel, word: string | null, page: OpenRows | undefined) {
  const [held, setHeld] = useState<ReadonlySet<string>>(() => new Set());
  const rows = page?.rows ?? held;
  const setOpen = page?.setOpen ?? setHeld;
  const list = model.list.rows;
  const named = word === null ? null : subjectOf(list, word, "run");
  const id = named?.state === "mailbox" ? (named.mailbox?.id ?? null) : null;
  useEffect(() => {
    if (id !== null) setOpen((s) => (s.has(id) ? s : new Set(s).add(id)));
  }, [id, setOpen]);
  // A finished check belongs to the row that asked for it; a row that closed or left the list sets it free.
  const { checking, close } = model.peek;
  useEffect(() => {
    if (
      checking?.peek &&
      (!rows.has(checking.id) || (list !== null && !list.some((m) => m.id === checking.id)))
    )
      close();
  }, [checking, close, rows, list]);
  return {
    named: id,
    set: setOpen,
    has: (rowId: string) => rows.has(rowId),
    toggle: (rowId: string) =>
      setOpen((s) => {
        const next = new Set(s);
        if (next.has(rowId)) next.delete(rowId);
        else next.add(rowId);
        return next;
      }),
  };
}
