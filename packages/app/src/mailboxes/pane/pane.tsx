import { confirmedAccountForScope } from "../../host/session.js";
import { useEffect, useMemo, useState, type ComponentType, type ReactNode } from "react";
import { statusKey } from "@ohmail/app-logic/mailboxes/pane/rows";
import { useEngine } from "@ohmail/app-logic/engine";
import { documentHidden } from "@ohmail/app-logic/session/document-hidden";
import { useSetupPort } from "../../calsetup/use-setup-port.js";
import { useFrame } from "../../frame/index.js";
import { NONE, panesOf, type None } from "../../host/index.js";
import type { PaneBodyProps, PaneSummary, SettingsPane } from "../../settings/contract.js";
import { useLocale, useText } from "../../text/index.js";
import type { CalendarHalfSlot, FactorSlot } from "../connect/contract.js";
import { MailConnectionDetails } from "../connection.js";
import type { MailboxesPaneProps, OpenRows } from "./MailboxesPane.js";
import { signInOnWebOf } from "./web-form.js";
import { lazyView } from "../../frame/lazy-view.js";

const MailboxesPane = lazyView(() =>
  import("./MailboxesPane.js").then((m) => ({ default: m.MailboxesPane })),
);

/**
 * The ground's mail state, as the pane reads it where it is mounted: its sentence's key, its re-read and the facts it
 * holds. The seat hands the ground's own `useMailState`; nothing here reads the old shell.
 */
export interface PaneMailState {
  readonly state: { readonly key: string };
  refresh(): unknown;
  readonly rosterFailed?: boolean;
  readonly mailboxes?:
    | readonly {
        readonly status: string;
        readonly lastSyncAt?: string | null;
        readonly hostedLastSyncAt?: string | null;
        readonly displayName?: string | null;
        readonly address?: string;
        readonly syncBlockedReason?: string | null;
        readonly syncBlockedSince?: string | null;
      }[]
    | null;
}

/** A host that already watches the mailbox list supplies the snapshot and local operations.
 * The registration always renders the same pane, with the current frame's wire and capabilities. */
export interface MailboxOperations {
  goToSetup(how: "add" | "again", mailbox?: string): void;
  render(
    controls: NonNullable<MailboxesPaneProps["controls"]>,
    roster: NonNullable<MailboxesPaneProps["ground"]["roster"]>,
  ): ReactNode;
}

/** What a shell fills the pane's registration with: each a function, or `none` where it has none. */
export interface MailboxesSlots {
  /** The doors' second-factor dialog. */
  readonly factor: FactorSlot | None;
  /** The calendar's half of a mailbox. */
  readonly calendar: CalendarHalfSlot | None;
  /** Recovery of a saved settings copy, on a host that offers it. */
  readonly savedSettings?: ComponentType;
  /** A device's own status at the head of the mailbox list. */
  readonly head?: ComponentType;
  readonly holdEdit?: boolean;
  readonly useLimit?: () => number | null;
  readonly operations?: ComponentType<MailboxOperations>;
  readonly mailState: () => PaneMailState;
}

/** What a host alone can hand the pane: the slots but the ground's, which the mail's panes record names. */
export type MailboxesParts = Omit<MailboxesSlots, "mailState">;

/**
 * THE MAILBOXES PANE'S REGISTRATION: its body and what the menu says beside its name, from what is in memory alone.
 * Made once by a shell (module scope or a memo), never inline: a registered entry is never a component made in render.
 * The body reads the frame's host, route and commands, and the ground's mail state through its slot.
 */
export function mailboxesPane(
  slots: MailboxesSlots,
): Pick<SettingsPane, "Body" | "useSummary" | "preload" | "hasFoot"> {
  const { savedSettings: SavedSettings, head: Head, operations: Operations } = slots;
  function Rows({
    signIn,
    openRows,
    onAnswerable,
    foot,
  }: {
    signIn: MailboxesPaneProps["signIn"];
    openRows: OpenRows;
    onAnswerable: (answerable: ReadonlySet<string>) => void;
    foot: HTMLElement | null | undefined;
  }): ReactNode {
    const { host, route, commands } = useFrame();
    const engine = useEngine();
    const setup = useSetupPort();
    const links = setup === NONE ? undefined : setup.linkedMailboxIds;
    const calendarReuse = useMemo(
      () => links && (async (id: string) => (await links()).includes(id)),
      [links],
    );
    const mail = slots.mailState();
    const { refresh } = mail;
    const importing = mail.state.key === "importing";
    // The list on screen reads on its own: a failed read of the facts the menu's line says is asked again.
    const unread = mail.rosterFailed === true && mail.mailboxes == null;
    useEffect(() => {
      if (unread) void refresh();
    }, [unread, refresh]);
    const ground = useMemo(
      () => ({
        importing,
        refresh: () => void refresh(),
        sync: () => void engine.syncOnce().catch(() => undefined),
      }),
      [engine, importing, refresh],
    );
    const here = route.place === "settings" && route.sub === "mailboxes";
    const draw = (
      controls?: MailboxesPaneProps["controls"],
      roster?: MailboxesPaneProps["ground"]["roster"],
    ) => (
      <>
        <MailboxesPane
          {...(controls ? { controls } : {})}
          wire={host.wires.mailboxes}
          connect={controls ? NONE : host.wires.connect}
          deviceReady={confirmedAccountForScope(host) !== null}
          capability={host.capabilities.mailboxes}
          service={host.capabilities.service}
          factor={slots.factor}
          holdEdit={
            slots.holdEdit ? (ask) => host.device.address.holdLeave(ask, "#/settings/mailboxes") : undefined
          }
          calendar={slots.calendar}
          calendarReuse={calendarReuse}
          opened={here ? (route.words.mailbox ?? null) : null}
          openRows={openRows}
          onAnswerable={onAnswerable}
          foot={foot}
          signIn={signIn}
          signInOnWeb={signInOnWebOf(host)}
          stage={!controls && host.features.stages.firstRun !== NONE}
          subscriptionPane={panesOf(host).billing}
          openPlans={() => commands.go({ place: "settings", sub: "billing" })}
          go={(how) => commands.go({ place: route.place, stage: { id: "firstRun", words: { how } } })}
          ground={roster ? { ...ground, roster } : ground}
          hidden={documentHidden}
        />
        {SavedSettings ? <SavedSettings /> : null}
      </>
    );
    return Operations ? (
      <Operations
        render={draw}
        goToSetup={(how, mailbox) =>
          commands.go({
            place: route.place,
            sub: route.sub,
            stage: { id: "firstRun", words: mailbox === undefined ? { how } : { how, mailbox } },
          })
        }
      />
    ) : (
      draw()
    );
  }
  const useSummary = (): PaneSummary | null => useMailboxSummary(slots);
  function Body({ sheet }: PaneBodyProps): ReactNode {
    const [signIn, onSignIn] = useSignIn(Operations !== undefined);
    // The rows that stand open, held above the pane: the page's notice yields only while the row it is about stands
    // open. And which rows can answer a refused sign-in here, as the pane's own rows answer it: the notice's press
    // is named by them.
    const [openRows, setOpenRows] = useState<ReadonlySet<string>>(() => new Set());
    const [answerable, setAnswerable] = useState<ReadonlySet<string> | null>(null);
    // The rows load after the page and may stand inside a host's own part: they hand their verbs to its foot.
    const [foot, setFoot] = useState<HTMLElement | null>(null);
    const body = (
      <>
        {Head ? <Head /> : null}
        <MailConnectionDetails
          {...(onSignIn ? { onSignIn } : {})}
          openRows={openRows}
          answerable={answerable}
        />
        <Rows
          signIn={signIn}
          openRows={{ rows: openRows, setOpen: setOpenRows }}
          onAnswerable={setAnswerable}
          foot={sheet ? foot : undefined}
        />
      </>
    );
    return sheet ? sheet(body, <div className="mbx-pane-foot" ref={setFoot} />) : body;
  }
  return { Body, useSummary, preload: MailboxesPane.preload, hasFoot: true };
}

/** What the menu says beside the pane's name, from the facts in memory alone. */
function useMailboxSummary(slots: MailboxesSlots): PaneSummary | null {
  const t = useText("settingsMenu");
  const failureText = useText("viewError");
  const locale = useLocale();
  const limit = slots.useLimit?.();
  const { mailboxes: facts, rosterFailed } = slots.mailState();
  if (facts == null) return rosterFailed ? { value: failureText("loadFailed") } : null;
  const live = facts.filter((m) => m.status !== "disabled");
  const full = live.some((m) => m.syncBlockedReason === "mailbox_full");
  const statuses = live.map((m) =>
    m.syncBlockedReason || m.syncBlockedSince || (!("hostedLastSyncAt" in m) && m.lastSyncAt === undefined)
      ? null
      : statusKey(m),
  );
  const names = mailboxNames(live);
  const connecting = statuses.includes("status_connecting");
  const connected = statuses.length > 0 && statuses.every((status) => status === "status_connected");
  return {
    count:
      limit == null
        ? new Intl.NumberFormat(locale).format(live.length)
        : t("mailboxCount", { count: live.length, limit }),
    value: full
      ? t("mailboxFull")
      : connecting
        ? t("mailboxConnecting")
        : connected
          ? t("mailboxConnected")
          : names
            ? undefined
            : t("folderMailboxes", { count: live.length }),
    detail: names || undefined,
    hot: full,
  };
}

/**
 * The mailbox whose sign-in the page's notice was pressed for, and that press; `null` where a refused password cannot be
 * answered on this page, neither in a host's own form nor in a row's.
 */
function useSignIn(ownForm: boolean) {
  const { host } = useFrame();
  const [signIn, setSignIn] = useState<MailboxesPaneProps["signIn"]>(null);
  const { connect } = host.wires;
  const inRow = connect !== NONE && (connect.edit !== NONE || connect.signIn !== NONE);
  const here = host.capabilities.mailboxes === "here" && (ownForm || inRow);
  return [signIn, here ? (mailbox: string) => setSignIn({ mailbox }) : null] as const;
}

function mailboxNames(live: NonNullable<PaneMailState["mailboxes"]>) {
  return live
    .map((m) => m.displayName)
    .filter((name) => name && !name.includes("@"))
    .join(" · ");
}
