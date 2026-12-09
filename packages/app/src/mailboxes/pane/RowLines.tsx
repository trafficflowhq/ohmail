import type { ReactNode } from "react";
import { Button, EndDot } from "@ohmail/ui/base";
import { SettingLine, SettingNote } from "@ohmail/ui/mail";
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
import { Checks, RowActs } from "./Checks.js";
import { Organizing, StandDown } from "./Organizer.js";
import { formOf, type RowProps } from "./Row.js";
import { useFigure, useSay, useStamps } from "./say.js";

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
  const word = troubled ? stateWord : state.kind === "ok" && ours === null ? say({ key: "upToDate" }) : null;
  const when = state.kind === "ok" && ours !== null ? `${said} · ${say({ key: ours })}` : said;
  const fix = fixLabel !== null && (!full || canSync);
  const act = fix ? (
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
  if (word === null && when === "" && act === null) return null;
  return (
    <div className="mbx-status" data-fix={fix ? "" : undefined}>
      <p className="mbx-status-said">
        {word !== null ? (
          <b className="mbx-status-word">
            <EndDot kind={state.kind === "bad" ? "hot" : "ink"}>{word}</EndDot>
          </b>
        ) : null}
        {when !== "" ? <span className="mbx-status-when">{when}</span> : null}
      </p>
      {act !== null ? <span className="mbx-status-act">{act}</span> : null}
      {troubled ? <p className="mbx-status-line">{state.text}</p> : null}
    </div>
  );
}

/** The opened mailbox's presses: its server check first where the shell has one, then Edit, the removal apart. */
function Presses(props: Opened): ReactNode {
  const { m, model, verbs } = props;
  const say = useSay();
  const [editing, setEditing] = props.editing;
  const live = m.status !== "disabled" && !m.erasure;
  const edit =
    live && formOf(m, verbs, props.connect) === "edit" && editing !== m.id ? (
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
  const remove =
    live && verbs.remove && model.removal.removing?.id !== m.id ? (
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
    <div className="mbx-row-lines">
      <Status {...props} />
      <p className="mbx-section-label">{say({ key: "details" })}</p>
      <SettingLine label={say({ key: "lineProvider" })} value={providerName(m) ?? picker("otherLabel")} />
      {typeof m.messageCount === "number" && !erasing ? (
        <SettingLine label={say({ key: "lineMessages" })} value={figure(m.messageCount)} />
      ) : null}
      {props.superseded > 0 ? <SettingNote>{say({ key: "superseded" })}</SettingNote> : null}
      <StandDown {...props} />
      {standing.organizerBlock ? <Organizing {...props} /> : null}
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
      {late.on ? (
        <SettingNote>{say({ key: filerKey("notChecked", filer), values: late.values })}</SettingNote>
      ) : null}
      {(m.setAside ?? 0) > 0 ? (
        <SettingNote>{say({ key: "desktopSetAside", values: { n: m.setAside! } })}</SettingNote>
      ) : null}
      {m.status === "disabled" && !erasing && props.canAdd ? (
        <SettingNote>{say({ key: "reconnectWithSameAddress" })}</SettingNote>
      ) : null}
      <Presses {...props} />
      {form !== null && props.connect !== NONE && (form === "reconnect" || editing === m.id) ? (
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
      ) : null}
      {props.calendar !== NONE ? props.calendar({ mailboxId: m.id, provider: m.provider }) : null}
    </div>
  );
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
