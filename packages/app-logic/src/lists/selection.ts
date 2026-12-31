/**
 * SEVERAL ROWS PICKED IN ONE LIST: the one selection every list has, by pointer and by key. It lives as long as its
 * list and is kept nowhere. What is picked is what the list still holds: a member that leaves, by a filter or a verb,
 * leaves the pick for good, and nothing that arrives joins it. A list that draws only a part of its rows tells which
 * members it holds past the drawn part (`keeps`), and a pick of one of them stands.
 */
import { useCallback, useLayoutEffect, useMemo, useRef, useState } from "react";
import type { KeyBinding } from "../keys/binding.js";
import { computeZone } from "../keys/zone-nav.js";
import { useStableCallback } from "../press/stable-callback.js";
import type { Translator } from "../text/translator.js";

/** One row as drawn: what it stands for (a folded conversation is all its letters), and the id its cursor has. */
export interface SelectableRow<Member extends { readonly id: string }> {
  readonly members: readonly Member[];
  readonly openTarget?: { readonly id: string };
}

/** What a row stands for, where that is not the row itself. Both parts are stable between renders. */
export interface RowMembers<Row, Member extends { readonly id: string }> {
  /** Each is picked by its own name, so one that joins the row later is not. The row's own id is one of theirs. */
  readonly of: (row: Row) => readonly Member[];
  /** What took the place of a picked one the list no longer shows. */
  readonly successor: (gone: Member, rows: readonly SelectableRow<Member>[]) => string | undefined;
}

export interface SelectionInput<Member extends { readonly id: string }> {
  /** The row the person stands on (the open letter, the keyboard's cursor), read at the press. */
  readonly cursorOf?: () => string | null;
  /** Whose list and which list this is: another one starts with nothing picked. */
  readonly scope?: string | null;
  /** What took the place of a member the list no longer shows, where something did. */
  readonly successor?: (gone: Member, rows: readonly SelectableRow<Member>[]) => string | undefined;
  /** Whether the list still holds a member it does not draw: its pick is kept, counted and acted on. */
  readonly keeps?: (id: string) => boolean;
}

export interface ListSelection {
  /** The members picked and still held: also the ones whose row is only out of a drawn part. */
  readonly picked: ReadonlySet<string>;
  /** The same in the list's order, each once: the order every verb acts in. */
  readonly pickedIds: string[];
  /** Does the list show this member now? */
  readonly holds: (id: string) => boolean;
  /** How many rows hold them: a folded conversation is one, a letter under two headings is one. */
  readonly pickedRowCount: number;
  readonly clearPicked: () => void;
  readonly togglePick: (id: string) => void;
  /** A Shift-press on a row: the range from the last row picked, else from the cursor's row. */
  readonly extendPickTo: (id: string) => void;
  /**
   * Shift and an arrow: the cursor's row and the next one, and the cursor goes there by `moveTo`. In a list with no
   * cursor of its own the range's end is where the next step starts.
   */
  readonly extendPick: (dir: 1 | -1, moveTo?: (id: string) => void) => void;
  /** Every row the list shows, the ones out of sight too; pressed again over all of them, none. */
  readonly chooseAll: () => void;
  readonly restorePicked: (ids: readonly string[]) => void;
  /**
   * At a press the picks go, except those that `stay`. What it answers gives them back, for a press that was refused:
   * only in the same list, and only while nobody has picked or let go of a letter since.
   */
  readonly letGo: (stay: readonly string[]) => () => void;
}

const targetOf = (row: SelectableRow<{ readonly id: string }>): string =>
  (row.openTarget ?? row.members[0]!).id;

/** The picked members in the list's order, and the rows they stand on. */
function pickedOf(rows: readonly SelectableRow<{ readonly id: string }>[], picked: ReadonlySet<string>) {
  const live = new Set<string>();
  let count = 0;
  if (picked.size > 0)
    for (const { members } of rows) {
      const before = live.size;
      for (const { id } of members) if (picked.has(id)) live.add(id);
      if (live.size > before) count += 1;
    }
  return { live, ids: [...live], count };
}

/**
 * What a rows change leaves of the picks: the ones the list still holds — drawn, or held past the
 * drawn part — and the heir of each one that left. Null when nothing left: the pick stands as it is.
 */
function prunedPicks<Member extends { readonly id: string }>(
  rows: readonly SelectableRow<Member>[],
  previous: readonly SelectableRow<Member>[],
  indices: ReadonlyMap<string, number>,
  anchor: { current: string | null },
  picked: ReadonlySet<string>,
  drawn: ReadonlySet<string>,
  keeps: SelectionInput<Member>["keeps"],
  successor: SelectionInput<Member>["successor"],
): Set<string> | null {
  const previousAnchor = anchor.current;
  if (previousAnchor !== null && !indices.has(previousAnchor) && !keeps?.(previousAnchor))
    anchor.current = null;
  if (drawn.size === picked.size) return null;
  const gone = new Map<string, Member>();
  if (successor)
    for (const { members } of previous)
      for (const member of members) {
        const { id } = member;
        if (!gone.has(id)) gone.set(id, member);
      }
  let lost = false;
  const kept = [...picked].map((id) => {
    if (drawn.has(id) || keeps?.(id)) return id;
    lost = true;
    const was = gone.get(id);
    const heir = was && successor?.(was, rows);
    /* The range keeps its start where the picked row's replacement stands. */
    if (id === previousAnchor && heir !== undefined && indices.has(heir)) anchor.current = heir;
    return heir;
  });
  if (!lost) return null;
  return new Set(kept.filter((id) => id !== undefined));
}

export function useListSelection<Member extends { readonly id: string }>(
  rows: readonly SelectableRow<Member>[],
  { cursorOf, scope, successor, keeps }: SelectionInput<Member> = {},
): ListSelection {
  const [picked, setPicked] = useState<ReadonlySet<string>>(() => new Set());
  const anchor = useRef<string | null>(null);
  const indices = useMemo(() => {
    const at = new Map<string, number>();
    rows.forEach(({ members }, index) => {
      for (const { id } of members) if (!at.has(id)) at.set(id, index);
    });
    return at;
  }, [rows]);
  const { live, ids, count } = useMemo(() => pickedOf(rows, picked), [rows, picked]);
  /* Picks whose row is only out of the drawn part: the list still holds the member, so the pick
     stands, and the count and the verbs answer it too. */
  const hidden = useMemo(
    () =>
      keeps === undefined || live.size === picked.size
        ? []
        : [...picked].filter((id) => !live.has(id) && keeps(id)),
    [live, picked, keeps],
  );
  const standing = useMemo(
    () => (hidden.length === 0 ? live : new Set([...live, ...hidden])),
    [live, hidden],
  );

  const before = useRef(rows);
  useLayoutEffect(() => {
    const previous = before.current;
    before.current = rows;
    const next = prunedPicks(rows, previous, indices, anchor, picked, live, keeps, successor);
    if (next !== null) setPicked(next);
  }, [rows, indices, picked, live, keeps, successor]);

  const clearPicked = useCallback(() => {
    setPicked((was) => (was.size > 0 ? new Set() : was));
    anchor.current = null;
  }, []);
  const at = useRef(scope);
  useLayoutEffect(() => {
    if (at.current !== scope) clearPicked();
    at.current = scope;
  }, [scope, clearPicked]);

  const indexOf = (id: string | null): number => (id === null ? -1 : (indices.get(id) ?? -1));
  /* A PICK IS A PICK OF THE ROW: a row that says it holds five letters picks five, and one picked in part fills first. */
  const togglePick = useStableCallback((id: string) => {
    const row = rows[indexOf(id)];
    if (!row) return;
    setPicked((was) => {
      const next = new Set(was);
      const whole = row.members.every((member) => was.has(member.id));
      for (const member of row.members) {
        if (whole) next.delete(member.id);
        else next.add(member.id);
      }
      return next;
    });
    anchor.current = id;
  });
  /** A range only ever adds: the rows picked by other means stay, whichever way it runs. */
  const add = (from: number, to: number): void => {
    const range = rows.slice(Math.min(from, to), Math.max(from, to) + 1);
    setPicked((was) => new Set([...was, ...range.flatMap(({ members }) => members.map(({ id }) => id))]));
  };
  const extendPickTo = useStableCallback((id: string) => {
    /* With nothing picked the range starts where the person stands, never at a row picked before. */
    if (standing.size === 0) anchor.current = cursorOf?.() ?? null;
    const from = indexOf(anchor.current);
    const to = indexOf(id);
    if (from < 0 || to < 0) togglePick(id);
    else add(from, to);
  });
  const extendPick = useStableCallback((dir: 1 | -1, moveTo?: (id: string) => void) => {
    const stands = indexOf(cursorOf?.() ?? null);
    const from = stands >= 0 ? stands : standing.size > 0 ? indexOf(anchor.current) : -1;
    const to = from >= 0 ? from + dir : dir === 1 ? 0 : rows.length - 1;
    const row = rows[to];
    if (!row) return;
    const target = targetOf(row);
    moveTo?.(target);
    add(from >= 0 ? from : to, to);
    anchor.current = target;
  });
  const chooseAll = useStableCallback(() => {
    const every = [...indices.keys()];
    if (every.every((id) => standing.has(id))) clearPicked();
    else setPicked(new Set(hidden.length > 0 ? [...every, ...hidden] : every));
  });
  const restorePicked = useCallback((saved: readonly string[]) => setPicked(new Set(saved)), []);
  const letGo = useStableCallback((stay: readonly string[]) => {
    const [had, from, left] = [picked, at.current, new Set(stay)];
    setPicked(left);
    if (left.size === 0) anchor.current = null;
    return () => {
      if (at.current === from) setPicked((now) => (now === left ? had : now));
    };
  });
  return {
    picked: standing,
    pickedIds: hidden.length === 0 ? ids : [...ids, ...hidden],
    holds: (id) => indices.has(id),
    pickedRowCount: count + hidden.length,
    clearPicked,
    togglePick,
    extendPickTo,
    extendPick,
    chooseAll,
    restorePicked,
    letGo,
  };
}

/** What the selection's keys read, and say in the key sheet. */
export interface SelectionKeyParts {
  /** The lists' own words (`ohbox`). */
  readonly t: Translator;
  /** What `x` picks, where the rows are not letters. */
  readonly pickLabel?: string;
  /** The list shows no row to pick. */
  readonly empty: boolean;
  readonly cursor: string | null;
  readonly active: boolean;
  readonly extendPick: (dir: 1 | -1) => void;
  readonly chooseAll: () => void;
  readonly togglePick: (id: string) => void;
  readonly clearPicked: () => void;
}

/** Declared in three parts: a list with verbs of its own on the same keys stands them between. */
export function selectionKeys({
  t,
  pickLabel = t("keyPick"),
  empty,
  cursor,
  active,
  extendPick,
  chooseAll,
  togglePick,
  clearPicked,
}: SelectionKeyParts): { range: KeyBinding[]; pick: KeyBinding; clear: KeyBinding } {
  /* In the letter the browser keeps Shift with an arrow, and select-all, for its text: the press is not taken. */
  const letterOf = (e: KeyboardEvent) => (e.target as Element | null)?.closest?.(".fr-reading") ?? null;
  const inList = (e: KeyboardEvent): boolean => computeZone() === "list" && letterOf(e) === null;
  /* News and Receipts are read in one column with their rows, so a range walks them there too. */
  const onRows = (e: KeyboardEvent): boolean =>
    computeZone() === "list" && letterOf(e)?.querySelector("[data-stream-item]") !== null;
  /* Key repeat is allowed: a held Shift and arrow walks the range down the list. */
  const extend = (chord: string, dir: 1 | -1, label: string): KeyBinding => ({
    chord,
    group: "message",
    place: "lists",
    label,
    disabled: empty,
    when: onRows,
    run: () => extendPick(dir),
  });
  return {
    range: [
      extend("shift+ArrowDown", 1, t("keyExtendDown")),
      extend("shift+j", 1, t("keyExtendDown")),
      extend("shift+ArrowUp", -1, t("keyExtendUp")),
      extend("shift+k", -1, t("keyExtendUp")),
      {
        /* In a field, in the letter and in the rail the browser's own select-all stays: one key later the whole
           list would go. */
        chord: "mod+a",
        group: "message",
        place: "lists",
        label: t("keySelectAll"),
        disabled: empty,
        when: inList,
        // One held press is one choice: a repeat would clear the whole selection again.
        run: (e) => {
          if (!e.repeat) chooseAll();
        },
      },
    ],
    pick: {
      chord: "x",
      group: "message",
      place: "lists",
      label: pickLabel,
      disabled: cursor === null,
      ...(cursor === null ? { disabledReason: "no_cursor" as const } : {}),
      run: (e) => {
        if (!e.repeat && cursor !== null) togglePick(cursor);
      },
    },
    clear: {
      chord: "Escape",
      group: "message",
      place: "lists",
      label: t("keyClear"),
      disabled: !active,
      run: clearPicked,
    },
  };
}
