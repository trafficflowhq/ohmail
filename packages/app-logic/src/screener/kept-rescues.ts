"use client";

/**
 * "NOT JUNK", ON DISK WHILE ITS UNDO STANDS. The command is asked only once Undo is gone, and until then the press was
 * a timer of this page alone: a reload, a closed window or a phone that put the app away took it along, after the
 * toast had said the letter moves and the sender is let in. So each press is one record from the moment it is made,
 * until Undo takes it off or the server has answered; another page of the account, open beside it or opened later,
 * finds it and asks once the page that made it cannot be counting it down any more.
 *
 * Under the decision journal's own prefix, and with nothing in the name that an account's sweeps read as another
 * scope, so every sweep of its decisions takes these too. Without `v: 2` the journal reads none of them as its own.
 */

import { useEffect, useRef } from "react";
import { durableRemove, durableSet, localStorageDoor, onLocalStorageChanged } from "../storage/durable.js";
import type { StorageScope } from "../storage/scope.js";
import { useStableCallback } from "../press/stable-callback.js";
import { INTENT_TTL_MS, screenerIntentsKey } from "./screener-intents.js";

/** Past the page's own Undo and this, no page that lives is still counting: another one asks. */
const OTHER_PAGE_MS = 5_000;
/** A page that began to ask and has neither an answer nor a refusal after this is taken for gone. */
const ANSWER_MS = 20_000;
/** How long a refused ask's record stands on: a page being left has its request cut off and lives a while yet. */
const CUT_OFF_MS = 10_000;

/** One press: the letter by its place on the mail server, and the sender it also lets in, or null. */
export interface KeptRescue {
  readonly v: "rescue";
  readonly mailboxId: string;
  readonly uid: number;
  readonly uidValidity: string;
  readonly allow: string | null;
  /** Epoch ms of the press. */
  readonly at: number;
  /** Epoch ms at which a page began to ask; Undo is over then. */
  readonly asked?: number;
}

type Letter = Pick<KeptRescue, "mailboxId" | "uid" | "uidValidity">;

const prefixOf = (scope: StorageScope): string => `${screenerIntentsKey(scope)}.rescue-`;
/** The name of a letter's record. */
export const keptRescueKey = (l: Letter, scope: StorageScope): string =>
  prefixOf(scope) + [l.mailboxId, l.uidValidity, l.uid].join("-").replace(/[.:]/g, "-");

function isKept(x: unknown): x is KeptRescue {
  if (typeof x !== "object" || x === null) return false;
  const r = x as Record<string, unknown>;
  return (
    r.v === "rescue" &&
    typeof r.mailboxId === "string" &&
    typeof r.uid === "number" &&
    typeof r.uidValidity === "string" &&
    (r.allow === null || typeof r.allow === "string") &&
    typeof r.at === "number" &&
    (r.asked === undefined || typeof r.asked === "number")
  );
}

function read(key: string): KeptRescue | null {
  try {
    const press: unknown = JSON.parse(localStorageDoor("screener.intents").get(key) ?? "null");
    return isKept(press) ? press : null;
  } catch {
    return null;
  }
}

/** Every press on disk a page may still carry out, and how many were too old for it and never asked: taken off. */
function pressesLeft(scope: StorageScope, now: number): { left: KeptRescue[]; expired: number } {
  const left: KeptRescue[] = [];
  let expired = 0;
  for (const key of localStorageDoor("screener.intents").keys()) {
    if (!key.startsWith(prefixOf(scope))) continue;
    const press = read(key);
    if (press !== null && now - press.at <= INTENT_TTL_MS) {
      left.push(press);
      continue;
    }
    durableRemove(key, "screener.intents");
    if (press !== null && press.asked === undefined) expired += 1;
  }
  return { left, expired };
}

export interface KeptRescuesOptions {
  /** Whose presses; without one they live in this page alone. */
  scope: StorageScope | undefined;
  /** The window can ask: what other pages left is looked for. */
  on: boolean;
  /** How long after its press a page sends one of its own. */
  undoMs: number;
  /** Another page's press stands for this letter: its row is off the list. */
  onHeld(press: KeptRescue): void;
  /** Carry out another page's press. */
  onAsk(press: KeptRescue): void;
  /** A press another page held is done with there: asked and answered, or taken back. */
  onGone(press: KeptRescue): void;
  /** Presses past a day were dropped unasked. */
  onExpired(): void;
}

export interface KeptRescues {
  /** Writes a press of this page down. */
  keep(press: KeptRescue): void;
  /** Whether this page's press may still be taken back: no other page has asked it. */
  stands(press: KeptRescue): boolean;
  /** Called before asking; false when another page has the press by now. */
  claim(press: KeptRescue): boolean;
  /** Takes the record off: answered, or taken back. Refused, it stands on for a moment. */
  done(press: KeptRescue, refused?: boolean): void;
}

export function useKeptRescues(options: KeptRescuesOptions): KeptRescues {
  const { scope, on, undoMs } = options;
  /** The presses made or asked here, and whether the disk took them. Never carried out a second time by this page. */
  const own = useRef(new Map<string, boolean>());
  const idOf = (press: KeptRescue): string =>
    `${press.mailboxId}:${press.uidValidity}:${press.uid}@${press.at}`;
  /** Other pages' presses, each with the timer that carries it out; none while the window cannot ask. */
  const others = useRef(
    new Map<string, { press: KeptRescue; timer: ReturnType<typeof setTimeout> | null }>(),
  );

  /** The record as it stands, or "none" for a press the disk never took. */
  const standing = (press: KeptRescue): KeptRescue | "none" | null => {
    if (scope === undefined || own.current.get(idOf(press)) === false) return "none";
    const kept = read(keptRescueKey(press, scope));
    return kept?.at === press.at ? kept : null;
  };

  const keep = useStableCallback((press: KeptRescue): void => {
    const stored =
      scope !== undefined &&
      durableSet(keptRescueKey(press, scope), JSON.stringify(press), "screener.intents") === "stored";
    own.current.set(idOf(press), stored);
  });

  const stands = useStableCallback((press: KeptRescue): boolean => {
    const kept = standing(press);
    return kept === "none" || (kept !== null && kept.asked === undefined);
  });

  const claim = useStableCallback((press: KeptRescue): boolean => {
    const kept = standing(press);
    const now = Date.now();
    if (
      kept === null ||
      (kept !== "none" && kept.asked !== undefined && Math.abs(now - kept.asked) < ANSWER_MS)
    )
      return false;
    if (kept !== "none" && scope !== undefined) {
      own.current.set(idOf(press), true);
      durableSet(keptRescueKey(press, scope), JSON.stringify({ ...kept, asked: now }), "screener.intents");
    }
    return true;
  });

  const done = useStableCallback((press: KeptRescue, refused = false): void => {
    const off = (): void => {
      const kept = standing(press);
      if (kept !== null && kept !== "none" && scope !== undefined)
        durableRemove(keptRescueKey(press, scope), "screener.intents");
    };
    if (refused) setTimeout(off, CUT_OFF_MS);
    else off();
  });

  const look = useStableCallback((): void => {
    if (!on || scope === undefined) return;
    const now = Date.now();
    const { left, expired } = pressesLeft(scope, now);
    const found = new Map(
      left.filter((press) => !own.current.has(idOf(press))).map((press) => [idOf(press), press]),
    );
    for (const [id, { press, timer }] of others.current) {
      const still = found.get(id);
      if (timer !== null && still !== undefined && still.asked === press.asked) continue;
      if (timer !== null) clearTimeout(timer);
      others.current.delete(id);
      if (still === undefined) options.onGone(press);
    }
    for (const [id, press] of found) {
      if (others.current.has(id)) continue;
      options.onHeld(press);
      const longest = press.asked === undefined ? undoMs + OTHER_PAGE_MS : ANSWER_MS;
      const wait = Math.min(longest, (press.asked ?? press.at) + longest - now);
      const timer = setTimeout(
        () => {
          others.current.delete(id);
          if (claim(press)) options.onAsk(press);
          else options.onGone(press);
        },
        Math.max(0, wait),
      );
      others.current.set(id, { press, timer });
    }
    if (expired > 0) options.onExpired();
  });

  useEffect(() => {
    if (!on || scope === undefined) return;
    look();
    const held = others.current;
    const stop = onLocalStorageChanged((key) => {
      if (key === null || key.startsWith(prefixOf(scope))) look();
    });
    return () => {
      stop();
      for (const one of held.values()) {
        if (one.timer !== null) clearTimeout(one.timer);
        one.timer = null;
      }
    };
  }, [on, scope, look]);

  return { keep, stands, claim, done };
}
