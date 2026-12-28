"use client";

/**
 * THE MAILBOXES' TWO NOTICES, for the notice slot: what changed about who organizes a mailbox and has not been
 * acknowledged, and the letters that arrived while nothing organized it. Both are derived from the mailbox facts and
 * answered through the shell's two wires; each is withheld where nothing can answer it, since it would stand for ever.
 * Held for the Mailboxes entry's `notice()`: the old shell's feeds of the same two kinds leave in the commit that
 * registers it, so that one kind is never drawn twice.
 */
import { useEffect, useRef, useState } from "react";
import {
  gapOffers,
  organizerNotices,
  type GapOffer,
  type OrganizerNotice,
  type OrganizerNoticeKind,
} from "../../mail-state/mail-state.js";
import { NONE, type None } from "./calls.js";
import type { PaneSaid } from "./organizer.js";

type Facts = Parameters<typeof organizerNotices>[0];

export const MAX_NOTICE_MAILBOXES = 3;

export interface PaneNoticeAct {
  readonly label: PaneSaid;
  press(): void;
}

/** A notice as the slot shows it, its words still keys: the shell's own words fill them. */
export interface PaneNotice {
  readonly kind: "organizingStopped" | "organizedElsewhere" | "gap";
  readonly id?: string;
  /** The title; `markup` says it carries the catalogue's emphasis marks, drawn as plain words in the slot. */
  readonly title: PaneSaid & { readonly markup?: true };
  readonly hot?: true;
  readonly line?: PaneSaid;
  readonly mailboxes?: readonly OrganizerNotice[];
  readonly afterInspect?: PaneNoticeAct;
  readonly acts: readonly PaneNoticeAct[];
}

type Refused = "noticeDismissOffline" | "noticeDismissInactive" | "noticeDismissFailed";

/** The two codes that mean this install reached nothing; 402 is the account's own refusal; anything else is plain. */
const OFFLINE_CODES: ReadonlySet<unknown> = new Set(["offline_read_only", "network_unreachable"]);
export function noticeRefusalOf(err: unknown): Refused {
  const e = (err ?? {}) as { status?: unknown; code?: unknown };
  if (err instanceof TypeError || OFFLINE_CODES.has(e.code)) return "noticeDismissOffline";
  if (e.status === 402) return "noticeDismissInactive";
  return "noticeDismissFailed";
}

export interface OrganizerNoticesInput {
  readonly facts: Facts;
  /** Acknowledges one mailbox's change; `none`: the notice is withheld entirely. */
  readonly acknowledge: ((mailboxId: string) => Promise<unknown>) | None;
  /** The facts are read again on every answer, so the line leaves on it. */
  refresh(): void;
  /** To the full Mailboxes list, or none where this host has no list to open. */
  readonly open: (() => void) | None;
}

export function elsewhereNoticeTitle(one: OrganizerNotice) {
  const values: Record<string, string> = { address: one.address };
  if (one.name) {
    values.name = one.name;
    return { key: "noticeElsewhere" as const, values };
  }
  return { key: "noticeElsewhereUnknown" as const, values };
}

function titleOf(kind: OrganizerNoticeKind, rows: readonly OrganizerNotice[]): PaneNotice["title"] {
  const one = rows.length === 1 ? rows[0]! : null;
  if (one === null)
    return {
      key: kind === "stopped" ? "noticeStoppedMany" : "noticeElsewhereMany",
      values: { count: rows.length },
      markup: true,
    };
  if (kind === "stopped")
    return one.name
      ? { key: "noticeStopped", values: { name: one.name, address: one.address }, markup: true }
      : { key: "noticeStoppedUnknown", values: { address: one.address }, markup: true };
  return elsewhereNoticeTitle(one);
}

function changeKey(notice: OrganizerNotice): string {
  return `${notice.id}@${notice.at}`;
}

function withoutKeys<T>(m: ReadonlyMap<string, T>, keys: Iterable<string>): ReadonlyMap<string, T> {
  let next: Map<string, T> | null = null;
  for (const key of keys) {
    if (m.has(key)) (next ??= new Map(m)).delete(key);
  }
  return next ?? m;
}

export function useOrganizerNotices(input: OrganizerNoticesInput): PaneNotice[] {
  const [acknowledged, setAcknowledged] = useState<ReadonlySet<string>>(() => new Set());
  const [refused, setRefused] = useState<ReadonlyMap<string, Refused>>(() => new Map());
  const { acknowledge, open } = input;
  // One object per press; only the newest press's answers still match, so a late earlier press cannot overwrite.
  const pressOf = useRef(new Map<string, object>());
  const changes = organizerNotices(input.facts);
  if (acknowledge === NONE || changes.length === 0) return [];
  const live = changes.filter((n) => !acknowledged.has(changeKey(n)));
  const dismiss = (rows: readonly OrganizerNotice[]): void => {
    const press: object = {};
    for (const n of rows) pressOf.current.set(changeKey(n), press);
    /* A retried dismissal drops the earlier refusal at once, so the stale offline word does not stand over it. */
    setRefused((m) => withoutKeys(m, rows.map(changeKey)));
    const settle = (key: string, why: Refused | null): void => {
      if (pressOf.current.get(key) !== press) return;
      pressOf.current.delete(key);
      setRefused((m) => {
        const before = m.get(key);
        if (why === null ? before === undefined : before === why) return m;
        const next = new Map(m);
        if (why === null) next.delete(key);
        else next.set(key, why);
        return next;
      });
    };
    void Promise.all(
      rows.map((n) => {
        const key = changeKey(n);
        return acknowledge(n.id).then(
          () => {
            setAcknowledged((s) => new Set([...s, key]));
            settle(key, null);
          },
          (err: unknown) => settle(key, noticeRefusalOf(err)),
        );
      }),
    ).then(() => input.refresh());
  };
  return (["stopped", "elsewhere"] as const).flatMap((kind): PaneNotice[] => {
    const rows = live.filter((n) => n.kind === kind).sort((x, y) => x.order - y.order);
    if (rows.length === 0) return [];
    const why = rows.map((row) => refused.get(changeKey(row))).find((reason) => reason !== undefined);
    const acts: PaneNoticeAct[] = [];
    if (open !== NONE && rows.length === 1) {
      acts.push({ label: { key: "noticeOpenMailboxes" }, press: open });
    }
    const dismissAct: PaneNoticeAct = { label: { key: "noticeDismiss" }, press: () => dismiss(rows) };
    const needsInspection = open === NONE && rows.length > MAX_NOTICE_MAILBOXES;
    if (!needsInspection) acts.push(dismissAct);
    return [
      {
        kind: kind === "stopped" ? "organizingStopped" : "organizedElsewhere",
        /* The id names the sorted changes that made this notice, even when one stands alone, so a press kept
           from a former post cannot answer a later change that took its place. */
        id: JSON.stringify(rows.map(({ id, at }) => [id, at])),
        title: titleOf(kind, rows),
        ...(kind === "stopped" ? { hot: true as const } : {}),
        ...(why ? { line: { key: why } } : {}),
        ...(rows.length > 1 ? { mailboxes: rows } : {}),
        ...(needsInspection ? { afterInspect: dismissAct } : {}),
        acts,
      },
    ];
  });
}

export interface GapNoticesInput {
  readonly facts: Facts;
  /** Answers one mailbox's offer; `none`: the offer is withheld. */
  readonly answer:
    | ((mailboxId: string, answer: { file: boolean; count: number; strangers: number }) => Promise<unknown>)
    | None;
  refresh(): void;
}

type GapSaid = "gapChanged" | "gapOffline" | "gapFailed";

export function useGapNotices(input: GapNoticesInput): PaneNotice[] {
  // By mailbox, holding the latest answered count pair: an answer covers that pair only, so a
  // different pair is a new offer.
  const [answered, setAnswered] = useState<ReadonlyMap<string, string>>(() => new Map());
  // By mailbox, not by the counts: what changed in the meantime is the reason for the word.
  const [said, setSaid] = useState<ReadonlyMap<string, GapSaid>>(() => new Map());
  // One object per mailbox's pending answer; a settlement counts only while its object is still current.
  const lifetimes = useRef<Map<string, object>>(new Map());
  // A row that reports no offer (gapLetters null) retires its mailbox's answers, so the
  // offer can be shown again when the counts return; other mailboxes and missing facts keep their answers.
  useEffect(() => {
    const retired = new Set<string>();
    for (const m of input.facts ?? []) {
      if (m.status === "connected" && m.organizerRole === "organizer" && m.gapLetters === null) {
        retired.add(m.id ?? "");
      }
    }
    for (const id of retired) lifetimes.current.delete(id);
    if (retired.size === 0) return;
    setSaid((m) => withoutKeys(m, retired));
    setAnswered((m) => withoutKeys(m, retired));
  }, [input.facts]);
  const { answer } = input;
  const offers = gapOffers(input.facts);
  if (answer === NONE || offers.length === 0) return [];
  const pairOf = (o: GapOffer): string => `${o.count}+${o.strangers}`;
  const reply = (o: GapOffer, file: boolean): void => {
    const life: object = {};
    lifetimes.current.set(o.id, life);
    /* A retried answer drops the mailbox's earlier word at once, so the stale offline warning does not stand over it. */
    setSaid((m) => withoutKeys(m, [o.id]));
    void answer(o.id, { file, count: o.count, strangers: o.strangers })
      .then(
        () => {
          if (lifetimes.current.get(o.id) !== life) return;
          setAnswered((m) => new Map(m).set(o.id, pairOf(o)));
        },
        (err: unknown) => {
          if (lifetimes.current.get(o.id) !== life) return;
          const word: GapSaid =
            (err as { status?: unknown } | null)?.status === 409
              ? "gapChanged"
              : noticeRefusalOf(err) === "noticeDismissOffline"
                ? "gapOffline"
                : "gapFailed";
          setSaid((m) => {
            const next = new Map(m);
            next.set(o.id, word);
            return next;
          });
        },
      )
      .finally(() => input.refresh());
  };
  return offers
    .filter((o) => answered.get(o.id) !== pairOf(o))
    .map((o): PaneNotice => {
      const why = said.get(o.id);
      return {
        kind: "gap",
        id: o.id,
        title:
          o.strangers === 0
            ? { key: "gapLetters", values: { count: o.count, address: o.address } }
            : o.count === 0
              ? { key: "gapStrangers", values: { count: o.strangers, address: o.address } }
              : {
                  key: "gapBoth",
                  values: { letters: o.count, strangers: o.strangers, address: o.address },
                },
        ...(why ? { line: { key: why } } : {}),
        acts: [
          {
            label:
              o.count === 0
                ? { key: "gapScreen", values: { count: o.strangers } }
                : { key: "gapFile", values: { count: o.count + o.strangers } },
            press: () => reply(o, true),
          },
          {
            label: { key: "gapLeave", values: { count: o.count + o.strangers } },
            press: () => reply(o, false),
          },
        ],
      };
    });
}
