/** The walk j/k and the arrows share, and the zone model's three parts (rail ← list → open message). */
import type { EngineMessage } from "@ohmail/wire";
import { useMemo, type RefObject } from "react";
import type { OhboxRow as OhboxRowGroup } from "@ohmail/client-engine";
import { useBodiesAhead } from "../lists/bodies-ahead.js";
import type { UnreadHold } from "../reading/reader-seen.js";
import type { Translator } from "../text/translator.js";
import type { StagedCursor, Step } from "./staged-cursor.js";
import type { OhboxListModel, OhboxStep } from "./types.js";

/** Where the cursor stands in the walk, and the walk's stops. */
export interface WalkOrder {
  order: string[];
  at: number;
}

export function walkOrder(
  navRows: OhboxRowGroup[],
  rowIndexOf: (id: string | null) => number,
  selected: EngineMessage | null,
): WalkOrder {
  /**
   * j/k WALK ROWS, NOT MESSAGES. `order` holds each row's OPEN TARGET — for a conversation,
   * its newest letter — so landing on a grouped row selects the message the row leads with,
   * and a folded member is never a keyboard stop. `at` resolves through row MEMBERSHIP, so a
   * selection standing on a member that stopped leading its row (a newer reply arrived) still
   * knows which row it is on.
   */
  const order = navRows.map((g) => g.openTarget.id);
  /** Where the cursor stands in that walk, by row MEMBERSHIP: a selection on a member that stopped leading its row
   * still knows which row it is on. */
  const at = rowIndexOf(selected?.id ?? null);
  return { order, at };
}

/** The walk's order and place, and the letters beside its cursor read ahead (`bodies-ahead.ts`). */
export function useWalkOrder(
  navRows: OhboxRowGroup[],
  rowIndexOf: (id: string | null) => number,
  selected: EngineMessage | null,
): WalkOrder {
  const walk = useMemo(() => walkOrder(navRows, rowIndexOf, selected), [navRows, rowIndexOf, selected]);
  useBodiesAhead(walk.order, walk.at < 0 ? null : (walk.order[walk.at] ?? null));
  return walk;
}

/** What a walk step does: the cursor moved by the person, landed on until rested on. */
export interface WalkParts extends WalkOrder {
  t: Translator;
  selectByUser: (id: string) => void;
  setLandedOn: (id: string | null) => void;
  /** The cursor shown ahead of the selection: a step walks on from it, and lands there first. */
  staged?: StagedCursor;
  rowIndexOf?: (id: string | null) => number;
  /** The list's scroller: a step in from no cursor can hand the keyboard to the list with it. */
  listScrollerRef?: RefObject<HTMLDivElement | null>;
}

/** What has the keyboard in this list, itself or a part of it. */
function heldIn(scroller: HTMLElement | null): Element | null {
  const held = scroller?.ownerDocument.activeElement ?? null;
  return scroller !== null && held !== null && scroller.contains(held) ? held : null;
}

/** The control of each list a step already went on from: the next step there goes on from the selection. */
const steppedFrom = new WeakMap<HTMLElement, Element>();

/** The letter of the row a control stands in. */
function rowAt(held: Element | null): string | null {
  if (held === null) return null;
  const row =
    held.closest(".oh-row[data-id]") ?? held.closest(".oh-row-slot")?.querySelector(".oh-row[data-id]");
  return row?.getAttribute("data-id") ?? null;
}

/** The letter whose row holds the keyboard, itself or one of its small buttons: the first stop a placed cursor takes. */
export function keyboardRow(scroller: HTMLElement | null): string | null {
  return rowAt(heldIn(scroller));
}

export function walkSteps({
  order,
  at,
  t,
  selectByUser,
  setLandedOn,
  staged,
  rowIndexOf,
  listScrollerRef,
}: WalkParts): Pick<OhboxListModel, "stepUp" | "stepDown"> {
  /**
   * A step in from no cursor gives the keyboard to the list, but only while the page body still holds it: any other
   * control keeps its focus. The row the cursor landed on takes it from here (the seat's focus follower).
   */
  const listTakesIt = (): void => {
    const scroller = listScrollerRef?.current;
    if (scroller == null || scroller.ownerDocument.activeElement !== scroller.ownerDocument.body) return;
    scroller.focus({ preventScroll: true });
  };
  const rowOf = (id: string | null): number => (id === null ? -1 : (rowIndexOf?.(id) ?? -1));
  const land = (id: string): void => {
    selectByUser(id);
    setLandedOn(id);
  };
  const landByKey = (id: string, step: Step): void => {
    const scroller = listScrollerRef?.current ?? null;
    const held = heldIn(scroller);
    if (scroller !== null && held !== null) steppedFrom.set(scroller, held);
    if (staged) staged.stage(id, () => land(id), step);
    else land(id);
  };
  /* Where the walk stands now: on the row a step staged ahead of the selection shows, else on the row that has the
   * keyboard (itself or one of its small buttons), else on the selection. A row a refresh took away is none of them,
   * and a control the walk already went on from holds it no second time, whether the keyboard followed or not.
   * The first row with nothing open is where Tab and the search field come in: the walk has not begun. */
  const here = (): number => {
    const ahead = rowOf(staged?.read() ?? null);
    if (ahead >= 0) return ahead;
    const scroller = listScrollerRef?.current ?? null;
    const control = heldIn(scroller);
    if (at >= 0 && scroller !== null && control !== null && steppedFrom.get(scroller) === control) return at;
    const held = rowOf(rowAt(control));
    return held > 0 || (held === 0 && at >= 0) ? held : at;
  };
  /**
   * ONE WALK, FOUR KEYCAPS. ↓/↑ are `j`/`k` — same steps, same entry moves, same
   * `landByKey`: a preview, which reads nothing while passed and is entered once rested on.
   * Extracted so the letter bindings below and the zone hook's arrow bindings dispatch ONE
   * pair of closures — a second copy is how two keys presented as aliases drift apart.
   */
  const stepDown = {
    // `at < 0` — no cursor, or a cursor on something these rows do not contain — is ENTRY,
    // and this expression already treats it as one: `-1 >= order.length - 1` is false for any
    // non-empty list, so the step comes in at the top. See `stepUp` for the other half.
    disabled: at >= order.length - 1,
    run: () => {
      const from = here();
      if (from < order.length - 1) {
        landByKey(order[from + 1]!, 1);
        if (from < 0) listTakesIt();
      }
    },
    label: t("keyNext"),
  };
  const stepUp = {
    disabled: order.length === 0 || at === 0,
    run: () => {
      const from = here();
      if (from < 0) {
        landByKey(order[order.length - 1]!, -1);
        listTakesIt();
      } else if (from > 0) landByKey(order[from - 1]!, -1);
    },
    label: t("keyPrev"),
  };
  return { stepUp, stepDown };
}

/** What the zone model reads. */
export interface ZoneParts {
  stepUp: OhboxStep;
  stepDown: OhboxStep;
  selected: EngineMessage | null;
  engage: (m: EngineMessage) => void;
  open: (m: EngineMessage) => void;
  unreadHold: UnreadHold;
  readColRef: RefObject<HTMLDivElement | null>;
}

export function ohboxZone({
  stepUp,
  stepDown,
  selected,
  engage,
  open,
  unreadHold,
  readColRef,
}: ZoneParts): OhboxListModel["zone"] {
  /**
   * THE ZONE MODEL — rail ← list → open message (`zone-nav.tsx`). ↓/↑ in the list are
   * `stepDown`/`stepUp`, the same closures `j`/`k` dispatch: previews under four keycaps.
   * → into the pane is `engage` (it enters the conversation), and so is ↑/↓ scrolling it unless it
   * shows a message marked unread this visit (`unreadHold`); at widths where the column is hidden →
   * is `open`, the deliberate open the sheet answers.
   */
  const zone = {
    list: { up: stepUp, down: stepDown, followId: selected?.id ?? null },
    reader: {
      disabled: selected == null,
      onEnter: () => selected && engage(selected),
      onScrollKey: () => {
        if (selected && !unreadHold.shows(readColRef.current)) engage(selected);
      },
      onHiddenEnter: () => selected && open(selected),
    },
  };
  return zone;
}
