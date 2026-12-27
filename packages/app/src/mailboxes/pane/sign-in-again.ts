import { useCallback, useEffect, useRef, useState, type SetStateAction } from "react";
import { mailboxCheckedAt } from "@ohmail/app-logic/mailboxes/pane/rows";
import type { MailboxRow } from "@ohmail/app-logic/mailboxes/pane/types";
import type { PaneModel } from "@ohmail/app-logic/mailboxes/pane/use-pane";
import type { PaneVerbs } from "@ohmail/app-logic/mailboxes/pane/verbs";
import type { SignInReturn } from "@ohmail/app-logic/mailboxes/connect/types";
import { NONE, type ConnectWire, type HostContract, type None } from "../../host/index.js";
import { answersSignIn, formOf, signInRefused, type MailboxActions, type RowProps } from "./Row.js";

/**
 * A mailbox's own form on the web, for a copy of a managed account, which changes no mailbox itself. Through the
 * sign-in page, which continues there at once where the browser is signed in.
 */
export function mailboxOnTheWeb(id: string): string {
  /* The page is added to the origin here: a packaged app names the origin alone, as its list of addresses says. */
  const page = new URL("/login", "https://ohmail.app");
  page.hash = `/settings/mailboxes?mailbox=${encodeURIComponent(id)}`;
  return page.href;
}

/** Whether this host's rows link there: a copy of a managed account, on a device that opens links. */
export function signInOnWebOf({ capabilities, device }: HostContract): typeof mailboxOnTheWeb | undefined {
  const copied = capabilities.service === "managed" && capabilities.mailboxes !== "here";
  return copied && device.openLink !== NONE ? mailboxOnTheWeb : undefined;
}

/** What the walk reads of the pane it stands in. */
export interface SignInAgainInput {
  readonly model: Pick<PaneModel, "list" | "back">;
  readonly verbs: PaneVerbs;
  readonly connect: ConnectWire | None;
  /** The row the route's word names, by its own id, and the setter of the open rows. */
  readonly open: {
    readonly named: string | null;
    set(change: SetStateAction<ReadonlySet<string>>): void;
  };
  /** A press of the page's notice: each hands a new object, so the same mailbox can follow. */
  readonly pressed: { readonly mailbox: string } | null | undefined;
  /** A host with a form of its own for a row opens that one. */
  readonly controls: { row(m: MailboxRow): MailboxActions } | undefined;
}

export interface SignInAgain {
  /** The one row whose connect form stands, if any. */
  readonly editing: string | null;
  /** That form came by itself. */
  readonly stands: boolean;
  /** What a row is handed: that form's place, whether its own came by itself, and whom it tells when it was answered. */
  row(m: MailboxRow): Pick<RowProps, "editing" | "pressed" | "syncing" | "onAnswered">;
}

/**
 * WHOSE FORM STANDS OPEN, AND HOW ONE FOLLOWS ANOTHER. A form opens by the person's press, by the notice's, and by the
 * route's word where that mailbox's sign-in is refused or its provider's sign-in came back with nothing. A mailbox
 * signed in again steps back and the next refused one opens; one left with Cancel is followed by none.
 */
export function useSignInAgain(input: SignInAgainInput): SignInAgain {
  const { model, verbs, connect, open, pressed, controls } = input;
  const { rows } = model.list;
  const { back } = model;
  const { named, set: setOpen } = open;
  const editing = useState<string | null>(null);
  const [, setEditing] = editing;
  /** The mailbox whose form came by itself. */
  const [brought, setBrought] = useState<string | null>(null);
  /** Each mailbox signed in again here, with the last check it had then. */
  const [mended, setMended] = useState<ReadonlyMap<string, string | null>>(() => new Map());

  /** This row's sign-in is refused, and a form here can answer it. */
  const asks = useCallback(
    (m: MailboxRow): boolean =>
      signInRefused(m) && answersSignIn(m, verbs, connect, Boolean(controls?.row(m).signIn)),
    [connect, controls, verbs],
  );
  /** The walk as it stands when a host's own form is answered, long after it was opened. */
  const latest = useRef<(m: MailboxRow) => void>(() => undefined);
  const bring = useCallback(
    (m: MailboxRow): void => {
      if (controls) return controls.row(m).signIn?.(() => latest.current(m));
      setBrought(m.id);
      setEditing(m.id);
    },
    [controls, setEditing],
  );

  const answered = useCallback(
    (m: MailboxRow): void => {
      if (!asks(m) && back?.mailbox !== m.id) return;
      const done = new Map(mended).set(m.id, mailboxCheckedAt(m));
      setMended(done);
      const next = rows?.find((other) => !done.has(other.id) && asks(other));
      if (next === undefined) return;
      setOpen((open) => new Set([...open].filter((id) => id !== m.id)).add(next.id));
      bring(next);
    },
    [asks, back, bring, mended, rows, setOpen],
  );

  useEffect(() => {
    latest.current = answered;
  }, [answered]);

  const heard = useRef<object | null>(null);
  const opened = useRef<string | null>(null);
  useEffect(() => {
    if (!pressed || heard.current === pressed || rows === null) return;
    heard.current = pressed;
    // The press leads to the row's own address too: the word that follows opens nothing twice.
    opened.current = pressed.mailbox;
    const row = rows.find((m) => m.id === pressed.mailbox);
    if (row) bring(row);
  }, [bring, pressed, rows]);

  const followed = useRef<SignInReturn | null>(null);
  useEffect(() => {
    if (rows === null || back?.kind === "running") return;
    if (back?.kind === "connected" && back.mailbox !== undefined && followed.current !== back) {
      followed.current = back;
      opened.current = back.mailbox;
      const row = rows.find((m) => m.id === back.mailbox);
      if (row) answered(row);
      return;
    }
    if (named === null || opened.current === named) return;
    const row = rows.find((m) => m.id === named);
    if (!row) return;
    opened.current = named;
    if (asks(row) || (back?.mailbox === named && formOf(row, verbs, connect) !== null)) bring(row);
  }, [answered, asks, back, bring, connect, named, rows, verbs]);

  return {
    editing: editing[0],
    stands: brought !== null && brought === editing[0],
    row: (m) => ({
      editing,
      pressed: brought === m.id,
      syncing: m.status === "connected" && mended.has(m.id) && mended.get(m.id) === mailboxCheckedAt(m),
      onAnswered: answered,
    }),
  };
}
