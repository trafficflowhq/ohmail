import type { Dispatch, ReactNode, SetStateAction } from "react";
import { AccountRow } from "@ohmail/ui/mail";
import { displayAddress } from "@ohmail/app-logic/text/idn";
import { isSignInError, mailboxErrorKey } from "@ohmail/app-logic/mail-state/mailbox-error-key";
import { drawsTakeover } from "@ohmail/app-logic/mailboxes/pane/organizer";
import { statusKey } from "@ohmail/app-logic/mailboxes/pane/rows";
import { rowStateOf, standingOf } from "@ohmail/app-logic/mailboxes/pane/said";
import type { MailboxRow } from "@ohmail/app-logic/mailboxes/pane/types";
import type { PaneModel } from "@ohmail/app-logic/mailboxes/pane/use-pane";
import type { PaneVerbs } from "@ohmail/app-logic/mailboxes/pane/verbs";
import { NONE, type ConnectWire, type HostCapabilities, type None } from "../../host/index.js";
import type { CalendarHalfSlot, ConnectAsk, FactorSlot } from "../connect/contract.js";
import { RowLines } from "./RowLines.js";
import { useFigure, useSay, useStamps } from "./say.js";

/** Host operations that need a local confirmation or a server-specific form. */
export interface MailboxActions {
  readonly onComputer: boolean;
  /** Opens the host's own form for this row; `answered` is told once the sign-in was taken. */
  readonly signIn?: (answered: () => void) => void;
  readonly setup?: () => void;
  readonly remove?: (button: HTMLButtonElement) => void;
  readonly sender?: { edit(): void; readonly form: ReactNode } | null;
  readonly organize?: { readonly label: string; readonly hint?: string | undefined; press(): void } | null;
  readonly organizer?: ReactNode;
  readonly confirmation?: ReactNode;
  readonly delivery?: ReactNode;
  readonly reach?: { readonly said: string; readonly when: string | null };
}

export interface RowProps {
  readonly actions?: MailboxActions | undefined;
  readonly m: MailboxRow;
  /** Disabled entries of the same address it stands in front of. */
  readonly superseded: number;
  readonly model: PaneModel;
  readonly verbs: PaneVerbs;
  readonly connect: ConnectWire | None;
  /** The host confirmed the account whose rows these are: an edit's or a reconnect's sign-in by code may run. */
  readonly deviceReady?: boolean;
  readonly factor: FactorSlot | None;
  readonly holdEdit?: ConnectAsk["holdLeave"];
  readonly calendar: CalendarHalfSlot | None;
  readonly filer: "cloud" | "server";
  readonly canAdd: boolean;
  readonly importingSole: boolean;
  /** The way to where this host's mailboxes are changed, if it has one. */
  readonly out:
    { readonly label: string; open(): void } | { readonly label: string; readonly href: string } | null;
  readonly service: HostCapabilities["service"];
  /** This mailbox's form came by itself (the notice, the route's word, the one before it): it comes into sight. */
  readonly pressed: boolean;
  /** Signed in again here, and its first sync since is still to come. */
  readonly syncing: boolean;
  /** The row's connect form ended with a write the server took. */
  onAnswered(m: MailboxRow): void;
  readonly open: boolean;
  onToggle(): void;
  /** The one row whose connect form stands, if any. */
  readonly editing: readonly [string | null, Dispatch<SetStateAction<string | null>>];
}

/**
 * ONE MAILBOX: its address, what is true of it now, its provider and how much of its mail ohmail holds; its state as
 * one word; and a released mailbox's one press. A press on the row opens its lines in place and shuts them again.
 */
export function Row(props: RowProps): ReactNode {
  const { m, model, verbs } = props;
  const say = useSay();
  const stamps = useStamps();
  const figure = useFigure();
  const state = rowStateOf(m, {
    now: model.list.now,
    stamps,
    say,
    figure,
    filer: props.filer,
    queued: model.acts.queued.has(m.id),
    importingSole: props.importingSole || props.syncing,
  });
  const standing = standingOf(m);
  const counted = typeof m.messageCount === "number" && !m.erasure;
  const facts = [
    ...(state.kind === "none" || (props.open && (props.actions?.reach || state.kind === "calm"))
      ? []
      : [state.text]),
    ...(counted ? [say({ key: "messageCount", values: { count: m.messageCount! } })] : []),
    ...(!props.actions?.organizer && standing.organizerBlock && !standing.stranded
      ? [say({ key: props.filer === "cloud" ? "organizerNameCloud" : "organizerNameServer" })]
      : []),
  ];
  const released = standing.standDown === "released" && verbs.organize && drawsTakeover(m);
  const name = displayAddress(m.address);
  const stateKey = m.erasure
    ? "status_erasing"
    : m.syncBlockedReason === "mailbox_full"
      ? "status_full"
      : m.syncBlockedReason === "provider_unavailable" && m.status !== "error"
        ? "status_provider"
        : m.status === "error" && (m.errorCode === "auth" || m.errorCode === "imap_auth")
          ? "status_auth"
          : statusKey(m);
  const gate = model.gated.state;
  /* The take-over is under way after its own press; once the server took it, the press is spent until the row's role moves. */
  const running = gate.at === "trying" && gate.act.verb === "organize" && gate.act.id === m.id;
  const takeover = (): void => model.takeover(m.id);
  const offer = running
    ? { label: say({ key: "working" }), onPress: takeover, busy: true }
    : model.takingOver.has(m.id)
      ? { label: say({ key: "organizeHere" }), disabled: true }
      : { label: say({ key: "organizeHere" }), onPress: takeover };
  return (
    <AccountRow
      name={name}
      address={m.address}
      facts={facts}
      state={say({ key: stateKey })}
      {...(released ? { offer } : {})}
      expanded={props.open}
      onToggle={props.onToggle}
    >
      <RowLines {...props} standing={standing} state={state} stateWord={say({ key: stateKey })} />
    </AccountRow>
  );
}

/** A sign-in the mail server refused, or a password this install cannot use: only signing in again mends it. */
export function signInRefused(m: MailboxRow): boolean {
  if (m.syncBlockedReason === "awaiting_credentials") return true;
  return m.status === "error" && isSignInError(mailboxErrorKey(m.errorCode, m.errorDetail).key);
}

/** Whether a row's connect form can stand: an edit the shell can store, or a sign-in the shell can run. */
export function formOf(
  m: MailboxRow,
  verbs: PaneVerbs,
  connect: ConnectWire | None,
): "edit" | "reconnect" | null {
  if (connect === NONE) return null;
  if (m.status === "disabled") return null;
  // A sign-in that ended (an expired or revoked grant is stored as auth) is answered by signing in again.
  if (m.authKind === "oauth") {
    const needsSignIn =
      m.syncBlockedReason === "awaiting_credentials" ||
      (m.status === "error" && (m.errorCode === "auth" || m.errorCode === "imap_auth"));
    if (needsSignIn) return verbs.reconnect ? "reconnect" : null;
  }
  return verbs.edit ? "edit" : null;
}

/**
 * Whether a mailbox's refused sign-in can be answered on this device: in the row's own form, or by the host's own
 * action. The page's notice is named by it: Sign in again where a row can answer, Details where none can.
 */
export function answersSignIn(
  m: MailboxRow,
  verbs: PaneVerbs,
  connect: ConnectWire | None,
  hostSignIn: boolean,
): boolean {
  return hostSignIn || formOf(m, verbs, connect) !== null;
}
