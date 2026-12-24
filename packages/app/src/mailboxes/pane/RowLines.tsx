import { useEffect, useRef, type ReactNode } from "react";
import { Button, EndDot } from "@ohmail/ui/base";
import { Gloss } from "@ohmail/ui/body-parts";
import { SettingActs, SettingLine, SettingNote } from "@ohmail/ui/mail";
import { filerKey } from "@ohmail/app-logic/mail-state/mail-state";
import { mailboxCheckedAt } from "@ohmail/app-logic/mailboxes/pane/rows";
import {
  notCheckedOf,
  providerName,
  quietSaid,
  type RowState,
  type Standing,
} from "@ohmail/app-logic/mailboxes/pane/said";
import { useText } from "../../text/index.js";
import { NONE } from "../../host/index.js";
import { ConnectForm } from "../connect/index.js";
import type { ConnectResult, ConnectSubject } from "../connect/contract.js";
import { Checks, RowActs, WaitingFilings } from "./Checks.js";
import { Organizing, StandDown } from "./Organizer.js";
import { formOf, signInRefused, type RowProps } from "./Row.js";
import { useFigure, useSay, useStamps } from "./say.js";

/** Where a refused sign-in is answered, for a host that keeps a copy and changes no mailbox itself. */
const SIGN_IN_AT = {
  managed: "signInAtWeb",
  self: "signInAtServer",
  ownComputer: "signInAtComputer",
} as const;

type Opened = RowProps & {
  readonly standing: Standing;
  readonly state: RowState;
  readonly stateWord: string;
};

/**
 * THE OPENED MAILBOX'S STATUS, said once: its word ending in the dot, since when or when it last synced, and the one
 * press that answers it at the right; the cause on its own line under them. While the service itself is not fetching
 * (the account's note says so above the rows) the mailbox keeps its last sync and says when it is checked again.
 */
function Status(props: Opened): ReactNode {
  const { m, model, verbs, state, stateWord } = props;
  const say = useSay();
  const stamps = useStamps();
  const now = model.list.now;
  const [editing, setEditing] = props.editing;
  const checkedAt = mailboxCheckedAt(m);
  const full = m.syncBlockedReason === "mailbox_full";
  /* The one press that answers a mailbox's own trouble: a full one is tried again, the others are fixed in its form. */
  const fixLabel = full
    ? say({ key: "tryAgain" })
    : formOf(m, verbs, props.connect) !== "edit" || editing === m.id
      ? null
      : m.errorCode === "auth" || m.errorCode === "imap_auth"
        ? say({ key: "signInAgainAction" })
        : m.errorCode === "connect" || m.errorCode === "tls"
          ? say({ key: "serverSettingsAction" })
          : null;
  const canSync = verbs.resync && m.status !== "disabled" && !m.erasure;
  const ours =
    m.service?.state === "updating"
      ? "checksAfterUpdate"
      : m.service?.state === "catching_up" || m.service?.state === "delayed"
        ? "checksWhenCaughtUp"
        : null;
  const troubled = state.kind === "bad" || (state.kind === "calm" && Boolean(m.syncBlockedSince));
  const said =
    state.kind === "none"
      ? checkedAt
        ? say({ key: "syncedAgo", values: { when: stamps.when(checkedAt, now) } })
        : ""
      : troubled
        ? ("title" in state && state.title) || ""
        : state.text;
  const reach = props.actions?.reach;
  const word = reach
    ? null
    : troubled
      ? stateWord
      : state.kind === "ok" && ours === null
        ? say({ key: "upToDate" })
        : null;
  const when =
    reach && state.kind === "wait"
      ? ""
      : state.kind === "ok" && ours !== null
        ? `${said} · ${say({ key: ours })}`
        : said;
  const fix = fixLabel !== null && (!full || canSync);
  const elsewhere = signInRefused(m) && !props.actions?.signIn && formOf(m, verbs, props.connect) === null;
  const act =
    elsewhere && props.out ? (
      <Button kind="ink" size="s" icon="go" onPress={props.out.open}>
        {props.out.label}
      </Button>
    ) : fix ? (
      <Button
        kind={state.kind === "bad" ? "ink" : "two"}
        size="s"
        disabled={full && model.acts.queued.has(m.id)}
        onPress={() => {
          if (full) return model.acts.resync(m.id);
          model.removal.close();
          setEditing(m.id);
        }}
      >
        {fixLabel}
      </Button>
    ) : canSync ? (
      <Button
        kind="quiet"
        size="s"
        disabled={model.acts.queued.has(m.id)}
        onPress={() => model.acts.resync(m.id)}
      >
        {say({ key: "syncNow" })}
      </Button>
    ) : null;
  if (!reach && word === null && when === "" && act === null) return null;
  return (
    <div className="mbx-status" data-fix={fix ? "" : undefined}>
      <p className="mbx-status-said">
        {reach ? (
          <>
            <span data-reach="" role="status">
              {reach.said}
            </span>
            {reach.when ? (
              <>
                {" "}
                · <span role="note">{reach.when}</span>
              </>
            ) : null}
          </>
        ) : null}
        {word !== null ? (
          <b className="mbx-status-word" data-reach="" role="status">
            <EndDot kind={state.kind === "bad" ? "hot" : "ink"}>{word}</EndDot>
          </b>
        ) : null}
        {when !== "" ? <span className="mbx-status-when">{when}</span> : null}
      </p>
      {act !== null ? <span className="mbx-status-act">{act}</span> : null}
      {troubled && !reach ? <p className="mbx-status-line">{state.text}</p> : null}
      {elsewhere ? <p className="mbx-status-line">{say({ key: SIGN_IN_AT[props.service] })}</p> : null}
    </div>
  );
}

/** The opened mailbox's presses: its server check first where the shell has one, then Edit, the removal apart. */
function Presses(props: Opened): ReactNode {
  const { m, model, verbs } = props;
  const say = useSay();
  const [editing, setEditing] = props.editing;
  const live = m.status !== "disabled" && !m.erasure;
  const local = live ? props.actions : undefined;
  const organize = props.actions?.organize;
  const edit =
    local?.signIn || local?.setup || organize ? (
      <>
        {local?.signIn ? (
          <Button kind="two" size="s" onPress={local.signIn}>
            {say({ key: "signInAgainAction" })}
          </Button>
        ) : null}
        {local?.setup ? (
          <Button kind="two" size="s" onPress={local.setup}>
            {say({ key: "setupAgainAction" })}
          </Button>
        ) : null}
        {organize ? (
          <SettingActs>
            <Button kind="quiet" size="s" onPress={organize.press}>
              {organize.label}
            </Button>
            {organize.hint ? <Gloss placement="chip" text={organize.hint} /> : null}
          </SettingActs>
        ) : null}
      </>
    ) : live && formOf(m, verbs, props.connect) === "edit" && editing !== m.id ? (
      <Button
        kind="two"
        size="s"
        onPress={() => {
          // One form at a time, as the shipped pane's stages were: the edit closes the removal.
          model.removal.close();
          setEditing(m.id);
        }}
      >
        {say({ key: "edit" })}
      </Button>
    ) : null;
  const remove = local?.remove ? (
    <Button kind="quiet" size="s" onPress={(event) => local.remove?.(event.currentTarget)}>
      {say({ key: "remove" })}
    </Button>
  ) : live && verbs.remove && model.removal.removing?.id !== m.id ? (
    <Button
      kind="quiet"
      size="s"
      onPress={() => {
        setEditing(null);
        model.removal.open(m);
      }}
    >
      {say({ key: "remove" })}
    </Button>
  ) : null;
  return verbs.check && live ? (
    <Checks {...props} edit={edit} remove={remove} />
  ) : (
    <RowActs remove={remove}>{edit}</RowActs>
  );
}

/**
 * AN OPENED ROW'S LINES, in groups: its status with the one press that answers it; its details (provider, messages,
 * an earlier entry it stands in front of, who holds it and who organizes it, the quiet facts, its last server check);
 * then its presses in one row under a rule, the removal apart; the connect form for an edit or a reconnect, its
 * filings that wait, and the calendar's half where a shell has one. The removal's confirmation is the pane's dialog
 * over the window.
 */
export function RowLines(props: Opened): ReactNode {
  const { m, model, verbs, standing, filer } = props;
  const say = useSay();
  const stamps = useStamps();
  const picker = useText("providerPicker");
  const figure = useFigure();
  const now = model.list.now;
  const quiet = verbs.dismissQuiet ? quietSaid(m, { now, stamps }) : null;
  const late = notCheckedOf(m, { now, stamps });
  const [editing, setEditing] = props.editing;
  const form = formOf(m, verbs, props.connect);
  const erasing = Boolean(m.erasure);
  return (
    <div className="mbx-row-lines" data-mailbox="" role="group" aria-label={m.address}>
      <Status {...props} />
      <p className="mbx-section-label">{say({ key: "details" })}</p>
      <SettingLine label={say({ key: "lineProvider" })} value={providerName(m) ?? picker("otherLabel")} />
      {typeof m.messageCount === "number" && !erasing ? (
        <SettingLine label={say({ key: "lineMessages" })} value={figure(m.messageCount)} />
      ) : null}
      {props.superseded > 0 ? <SettingNote>{say({ key: "superseded" })}</SettingNote> : null}
      {props.actions?.sender
        ? (props.actions.sender.form ?? (
            <SettingLine
              label={say({ key: "senderNameLabel" })}
              description={m.displayName ?? say({ key: "senderNameUnset" })}
            >
              <Button kind="quiet" size="s" onPress={props.actions.sender.edit}>
                {say({ key: "edit" })}
              </Button>
            </SettingLine>
          ))
        : null}
      {props.actions?.delivery}
      {props.actions?.organizer ?? (
        <>
          <StandDown {...props} />
          {standing.organizerBlock ? <Organizing {...props} /> : null}
        </>
      )}
      {quiet !== null ? (
        <div className="mbx-pane-acts">
          <SettingNote>{say(quiet)}</SettingNote>
          <Button
            kind="two"
            size="s"
            disabled={model.acts.dismissing.has(m.id)}
            onPress={() => model.acts.dismissQuiet(m.id)}
          >
            {say({ key: "inboundQuietDismiss" })}
          </Button>
        </div>
      ) : null}
      {late.on && !props.actions?.onComputer ? (
        <SettingNote>{say({ key: filerKey("notChecked", filer), values: late.values })}</SettingNote>
      ) : null}
      {(m.setAside ?? 0) > 0 ? (
        <div data-set-aside="" role="note">
          <SettingNote>{say({ key: "desktopSetAside", values: { n: m.setAside! } })}</SettingNote>
        </div>
      ) : null}
      {m.status === "disabled" && !erasing && props.canAdd ? (
        <SettingNote>{say({ key: "reconnectWithSameAddress" })}</SettingNote>
      ) : null}
      <Presses {...props} />
      {form !== null && props.connect !== NONE && (form === "reconnect" || editing === m.id) ? (
        <InSight when={props.pressed}>
          <ConnectForm
            ask={{
              purpose: { kind: form, mailbox: subjectOf(m) },
              deviceReady: props.deviceReady,
              holdLeave: props.holdEdit,
              onDone: (result) => done(result, props, () => setEditing((e) => (e === m.id ? null : e))),
            }}
            door={props.connect}
            factor={props.factor}
          />
        </InSight>
      ) : null}
      {props.actions?.confirmation}
      {verbs.filings ? <WaitingFilings {...props} /> : null}
      {props.calendar !== NONE ? props.calendar({ mailboxId: m.id, provider: m.provider }) : null}
    </div>
  );
}

/** The form a notice's press opened comes into sight: on a phone the row's own lines fill the window above it. */
function InSight({ when, children }: { readonly when: boolean; readonly children: ReactNode }): ReactNode {
  const at = useRef<HTMLDivElement | null>(null);
  useEffect(() => {
    if (!when) return;
    const field = at.current?.querySelector('input[type="password"]') ?? at.current;
    field?.scrollIntoView?.({ block: "center" });
  }, [when]);
  return <div ref={at}>{children}</div>;
}

/** The mailbox an edit or a reconnect is about: its own row's id, never a word of the route. */
function subjectOf(m: RowProps["m"]): ConnectSubject {
  return {
    id: m.id,
    address: m.address,
    provider: m.provider,
    displayName: m.displayName ?? null,
    signsIn: m.authKind === "oauth" ? "provider" : "password",
  };
}

/** The connect form in a row ended: a write the server took is read back and told; the form leaves. */
function done(result: ConnectResult, props: RowProps, close: () => void): void {
  const { model } = props;
  if (result.kind === "connected") {
    const address = result.address ?? props.m.address;
    model.lines.tell({
      said: { key: result.created ? "oauthConnected" : "oauthReconnected", values: { address } },
    });
  }
  if (result.kind !== "left") model.wrote();
  close();
}
