"use client";
import { useDisplayChoice } from "../consent/consent-row.js";

/**
 * THE NOTE ON NEWS AND RECEIPTS: how many letters in the pile came from senders nobody let in, and
 * the press that sends them to the Screener (owner report 2026-11-02). Asked of the door each time
 * the pile is shown and after a press: the deciding fact is the arrival gate's answer,
 * as for the Ohbox's offer. Absent while unanswered, at zero, on a failed read and on a door with
 * no such route. Nothing moves without the press, and the press writes intents only.
 */

import { usePersistedChoice } from "../storage/persisted-ui.js";
import { screenerIntentsArmed } from "../screener/screener-intents.js";
import type { StorageScope } from "../storage/scope.js";
import type { MailboxFacts } from "../mail-state/mail-state.js";
import type { UnscreenedPileWire } from "@ohmail/wire";
import { createContext, useCallback, useEffect, useRef, useState } from "react";

/** What News or Receipts draws: the count, whether it is a floor, and the press. */
export interface PileNoteOffer {
  count: number;
  atLeast: boolean;
  screening: boolean;
  screen: () => void;
  dismiss: () => void;
}

/** The currently shown pile's offer, supplied by the account-scoped mail ground. */
export const PileNoteContext = createContext<PileNoteOffer | null>(null);

/** The engine's two pile calls, and what tells a pile that decisions changed. */
export interface PileNoteDoor {
  pileUnscreened(pile: UnscreenedPileWire): Promise<{ total: number; atLeast: boolean } | null>;
  screenPileUnscreened(pile: UnscreenedPileWire): Promise<number>;
  subscribe?(listener: () => void): () => void;
  read?(): { list<T>(type: string): readonly T[] };
  waitingOnOrganizer?(): ReadonlyArray<{ state: string }>;
}

/** The rules as this device holds them, as one word that changes when a decision lands. */
function rulesWord(door: PileNoteDoor): string {
  const rules = door.read?.().list<{ id: string; updatedAt?: string }>("rule") ?? [];
  let newest = "";
  for (const r of rules) if ((r.updatedAt ?? "") > newest) newest = r.updatedAt ?? "";
  return `${rules.length}:${newest}`;
}

/** A decision taken on this device that the server has not carried out yet: its count is about to change. */
function decisionsOnTheirWay(door: PileNoteDoor, scope: StorageScope): boolean {
  return (scope !== null && screenerIntentsArmed(scope))
    || (door.waitingOnOrganizer?.() ?? []).some((w) => w.state !== "refused");
}

/** How long a pile waits after the rules change before it asks again. */
const PILE_REASK_MS = 1000;

/** What a press says afterwards: the count the server screened, none, or a failure. */
export type PileNoteSaid = { kind: "moved"; count: number } | { kind: "none" } | { kind: "failed" };

export const isPileNoteCount = (raw: string): raw is `${number}` => /^(0|[1-9]\d*)$/.test(raw) && Number.isSafeInteger(Number(raw));

/** Keep a dismissal only until the count grows from the latest lower count. */
export function usePileNoteDismissal(
  total: number | undefined,
  dismissed: `${number}` | null,
  keep: (count: `${number}`) => void,
): (() => void) | null {
  useEffect(() => {
    if (total !== undefined && dismissed !== null && total < Number(dismissed)) keep(`${total}`);
  }, [total, dismissed, keep]);
  if (total === undefined || dismissed === null || total <= Number(dismissed)) return null;
  return () => keep(`${total}`);
}

/** The account-scoped dismissal count, keyed separately for each pile. */
export function pileNoteNotNowKey(pile: UnscreenedPileWire, scope: StorageScope): string {
  if (typeof scope !== "string" || scope === "") throw new Error("ohmail: a pile note key was asked for with no owner");
  return `ohmail.ui.pileNote.notNow.${pile}.${scope}`;
}

export function usePileNote(
  door: PileNoteDoor, pile: UnscreenedPileWire, shown: boolean, say: (said: PileNoteSaid) => void, scope: StorageScope,
): PileNoteOffer | null {
  const dismissKey = scope === null ? null : pileNoteNotNowKey(pile, scope);
  const [localCount, storeCount] = usePersistedChoice(dismissKey, isPileNoteCount, "0");
  const [count, save] = useDisplayChoice(
    pile === "news" ? "newsNote" : "receiptsNote",
    Number(localCount),
    (n) => storeCount(`${n}`),
  );
  const dismissedCount = `${count}` as const;
  const setDismissedCount = (v: string) => save(Number(v));
  const [answer, setAnswer] = useState<{ total: number; atLeast: boolean } | null>(null);
  const [screening, setScreening] = useState(false);
  const alive = useRef(true);
  const reading = useRef(0);
  const pressing = useRef(false);
  const visible = useRef(shown);
  visible.current = shown;
  useEffect(() => {
    alive.current = true;
    return () => { alive.current = false; };
  }, []);

  const ask = useCallback(async () => {
    const request = ++reading.current;
    try {
      const next = await door.pileUnscreened(pile);
      if (alive.current && reading.current === request) setAnswer(next);
    } catch {
      // A note, not a surface: a door that will not answer has none to make.
      if (alive.current && reading.current === request) setAnswer(null);
    }
  }, [door, pile]);
  useEffect(() => {
    if (shown) void ask();
    else if (!pressing.current) setAnswer(null);
    return () => { reading.current += 1; };
  }, [shown, ask]);

  /* A DECISION CHANGES THE COUNT. While one taken here is on its way the note says nothing (its press
     would send the fresh decision back to the Screener), and once its rule lands the pile asks again. */
  const [held, setHeld] = useState(() => decisionsOnTheirWay(door, scope));
  useEffect(() => {
    if (!shown || !door.subscribe) return;
    let word = rulesWord(door);
    let waits = decisionsOnTheirWay(door, scope);
    let timer: ReturnType<typeof setTimeout> | null = null;
    const look = () => {
      const now = rulesWord(door);
      const still = decisionsOnTheirWay(door, scope);
      setHeld(still);
      if (now === word && (still || !waits)) { waits = still; return; }
      // The count read while a decision was on its way is not this one's: nothing until the new answer.
      if (waits && !still) {
        // The wait ended before the read landed: retire it too, so it cannot answer over the gap.
        reading.current += 1;
        setAnswer(null);
      }
      word = now;
      waits = still;
      if (timer !== null) clearTimeout(timer);
      timer = setTimeout(() => { timer = null; void ask(); }, PILE_REASK_MS);
    };
    look();
    const stop = door.subscribe(look);
    return () => {
      stop();
      if (timer !== null) clearTimeout(timer);
    };
  }, [shown, door, scope, ask]);

  const screen = (): void => {
    if (!alive.current || !visible.current || pressing.current) return;
    pressing.current = true;
    setScreening(true);
    void door.screenPileUnscreened(pile)
      .then((count) => {
        if (!alive.current) return;
        reading.current += 1;
        setAnswer(null);
        say(count > 0 ? { kind: "moved", count } : { kind: "none" });
      })
      .catch(() => { if (alive.current) say({ kind: "failed" }); })
      .finally(() => {
        if (!alive.current) return;
        pressing.current = false;
        if (!visible.current) setAnswer(null);
        setScreening(false);
        if (visible.current) void ask();
      });
  };

  const dismiss = usePileNoteDismissal(answer?.total, dismissedCount, setDismissedCount);
  if (answer === null || dismiss === null || held) return null;
  return {
    count: answer.total,
    atLeast: answer.atLeast,
    screening,
    screen,
    dismiss,
  };
}

/** Name a shared, known organizer. A pile can cover more than one mailbox. */
export function pileOrganizer(
  mailboxes:
    readonly Pick<MailboxFacts, "status" | "organizerRole" | "organizerState" | "organizedBy">[] | null,
  cloud: boolean,
): string | null {
  const live =
    mailboxes?.filter(
      (mailbox) =>
        mailbox.status !== "disabled" &&
        mailbox.organizerRole === "organizer" &&
        mailbox.organizerState !== "stopped",
    ) ?? [];
  const name = live[0]?.organizedBy?.name?.trim();
  if (name && live.every((mailbox) => mailbox.organizedBy?.name?.trim() === name)) return name;
  return cloud && live.every((mailbox) => !mailbox.organizedBy?.kind || mailbox.organizedBy.kind === "cloud")
    ? "Cloud"
    : null;
}
