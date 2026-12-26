/** The Ohbox's own part of a selection: the visit it outlives, the verbs over it, and what their bar has open. */
import type { EngineMessage } from "@ohmail/wire";
import {
  useCallback,
  useLayoutEffect,
  useRef,
  useState,
  type Dispatch,
  type MutableRefObject,
  type RefObject,
  type SetStateAction,
} from "react";
import {
  awaitsReplyCopy,
  isOwnSent,
  messageIdKey,
  type OhboxRow as OhboxRowGroup,
} from "@ohmail/client-engine";
import { useListSelection, type ListSelection, type SelectableRow } from "../lists/selection.js";
import type { BulkAction, BulkActionOptions } from "../press/actions.js";
import { useStableCallback } from "../press/stable-callback.js";
import { scopeMayMount } from "../storage/scope.js";
import type { OhboxListInput, OhboxListModel, PickPanel } from "./types.js";

/** The list's selection, and the bar's open sub-row, which closes with it. */
export interface PickSet extends ListSelection {
  pickPanel: PickPanel | null;
  setPickPanel: Dispatch<SetStateAction<PickPanel | null>>;
}

export function usePickSet(
  navRows: readonly OhboxRowGroup[],
  scope: string | null | undefined,
  cursorOf: () => string | null,
): PickSet {
  const [pickPanel, setPickPanel] = useState<PickPanel | null>(null);
  const selection = useListSelection(navRows, { scope, cursorOf, successor: landedSentPick });
  const clearPicked = useStableCallback(() => {
    selection.clearPicked();
    setPickPanel(null);
  });
  return { ...selection, clearPicked, pickPanel, setPickPanel };
}

/** The model's fields the verbs over the picks answer. */
export type PickVerbs = Pick<
  OhboxListModel,
  | "pickedReplyCopyPending"
  | "runBulk"
  | "markPicked"
  | "deletePicked"
  | "requestDeletePicked"
  | "confirmDeletePicked"
  | "pickState"
>;

/** A picked provisional Sent copy passes its pick to the matching mailbox copy. */
function landedSentPick(
  previous: EngineMessage,
  rows: readonly SelectableRow<EngineMessage>[],
): string | undefined {
  if (!previous.local || !previous.messageIdHeader) return;
  const header = messageIdKey(previous.messageIdHeader);
  if (!header) return;
  return rows
    .flatMap(({ members }) => members)
    .find(
      (message) =>
        !message.local &&
        message.accountId === previous.accountId &&
        message.mailboxId === previous.mailboxId &&
        isOwnSent(message) &&
        message.messageIdHeader &&
        messageIdKey(message.messageIdHeader) === header,
    )?.id;
}

export function ohboxPicksKey(scope: string): string {
  if (!scopeMayMount(scope)) throw new Error("Ohbox picks have no owner");
  return `ohmail.ohbox.picks.${scope}`;
}

/** Wait for the list to settle before restoring and pruning the IDs saved by this tab. */
export function useVisitPicks(
  input: OhboxListInput,
  scroller: RefObject<HTMLDivElement | null>,
  shown: readonly EngineMessage[],
  { picked, pickedIds, restorePicked }: PickSet,
) {
  const scope = input.pickScope;
  const ready = input.settled && !input.owed;
  const read = useRef(false);
  useLayoutEffect(() => {
    if (!scope || (!ready && !read.current && picked.size === 0)) return;
    try {
      const key = ohboxPicksKey(scope);
      const storage = scroller.current?.ownerDocument.defaultView?.sessionStorage;
      if (!storage) return;
      if (!read.current) {
        read.current = true;
        if (picked.size === 0) {
          const value: unknown = JSON.parse(storage.getItem(key) ?? "null");
          if (Array.isArray(value)) {
            const saved = new Set(value);
            const restored = shown.filter(({ id }) => saved.has(id)).map(({ id }) => id);
            if (restored.length) {
              restorePicked(restored);
              return;
            }
          }
        }
      }
      if (pickedIds.length) storage.setItem(key, JSON.stringify(pickedIds));
      else storage.removeItem(key);
    } catch {
      // Selection remains available when session storage is blocked.
    }
  }, [scope, ready, scroller, shown, picked, pickedIds, restorePicked]);
}

export function usePickVerbs(
  input: OhboxListInput,
  { picked, pickedIds, pickedRowCount, setPickPanel, clearPicked }: PickSet,
  navRows: OhboxRowGroup[],
  returnToNew: (ids: readonly string[]) => void,
  verbTook: MutableRefObject<{ id: string; at: number } | null>,
): PickVerbs {
  const { selectedId, lastActed, bulk } = input;
  const pickedReplyCopyPending = pickedIds.some((id) => awaitsReplyCopy(input.replyStore, id));

  /**
   * Run a bulk verb and drop the selection.
   *
   * Clearing afterwards is the rule `markPicked` has always had: the verb has been applied
   * to exactly these messages, so a set that survived would invite a second application of
   * a verb that has already happened — and after a move or a screening the rows are not
   * even in this list any more.
   */
  const runBulk = useCallback(
    (action: BulkAction, options?: Pick<BulkActionOptions, "resurfaceAt">) => {
      if (pickedReplyCopyPending && (action === "later" || action === "aside")) return false;
      // The selection's `unread` direction is the same explicit act `u` is, over more rows, so it
      // returns them to New the same way — see `returnToNew`. Only the direction, never the toggle:
      // `read` has nothing to return and `move`/the horizons take the rows out of this list.
      if (action === "unread") returnToNew(pickedIds);
      /* A set holding the open row takes it from under the cursor like a single verb does. */
      if (selectedId != null && pickedIds.includes(selectedId)) {
        verbTook.current = { id: selectedId, at: Date.now() };
        // …and the cursor moves on as it does after a single verb, never left on a row the set took.
        if (lastActed) lastActed.current = { id: selectedId, at: Date.now() };
      }
      /* A REFUSAL KEEPS THE SELECTION. Clearing afterwards is right for a verb that HAPPENED —
         the rows have been dealt with, and a set that survived would invite a second
         application of it. A reader's Move, Screening or Delete does not happen: `run` answers
         `false` at the press, nothing was dispatched, and throwing the set away would make the
         person rebuild it before trying a verb that works. */
      const conversationIds = action.startsWith("move:")
        ? new Set(
            navRows.flatMap(({ members }) =>
              members.length > 1 && members.every(({ id }) => picked.has(id))
                ? members.map(({ id }) => id)
                : [],
            ),
          )
        : undefined;
      const done = bulk.run(action, pickedIds, { ...options, conversationIds, rows: pickedRowCount });
      if (done) clearPicked();
      else setPickPanel(null);
      return done;
    },
    [
      bulk,
      picked,
      pickedIds,
      pickedReplyCopyPending,
      pickedRowCount,
      navRows,
      clearPicked,
      returnToNew,
      selectedId,
      lastActed,
      setPickPanel,
      verbTook,
    ],
  );

  /**
   * Mark everything picked read, in ONE mutation — one request, one transaction, one intent.
   *
   * `⇧U` and the bar's Read button are THE SAME CALL, which is the action bar's own rule
   * about the read switch applied to the selection: two paths to one verb is how a button and its key drift
   * into meaning different things. It used to call `onMarkSeen` directly, so the key marked
   * mail read and said nothing while every other bulk verb reported what it had done.
   */
  const markPicked = useCallback(() => runBulk("read"), [runBulk]);

  /**
   * DELETE THE SELECTION — one press, one window, one toast, one Undo for the whole set. It goes through
   * `BulkAction`'s `delete` arm, which hands the ids to the SAME `delete-undo.ts` window a single ⌫ opens. Nothing is
   * dispatched here and nothing is dispatched by the shell's arm either: the window holds the ids and sends one
   * `message_delete` per id only when it closes, so Undo inside it cancels a delete that never happened. That is the
   * only undo this wire can honour — there is no un-delete on it. The pick clears on the press, like every verb that
   * ran: the rows leave every pile at once (`hideMessages` over the held ids), so a set that survived would be
   * pointing at rows that are not on screen.
   */
  const deletion = usePickedDeletion(input.trashConfirmation, setPickPanel, runBulk);

  /**
   * WHAT THE ROW PUBLISHES AS ITS SELECTION, and it is not always the pick.
   *
   * The Ohbox is the one multi-selectable list, and a multi-selectable listbox's `aria-selected`
   * is set MEMBERSHIP — so while the set is empty the reader's cursor had nothing to be published
   * as. `undefined` hands the row back to its cursor (`MessageRow`'s selection block) and changes
   * nothing that is drawn: the `picked` class is off for `false` and `undefined` alike.
   */
  const pickState = (on: boolean): boolean | undefined => (picked.size > 0 ? on : undefined);
  return { pickedReplyCopyPending, runBulk, markPicked, ...deletion, pickState };
}

function usePickedDeletion(
  confirmation: OhboxListInput["trashConfirmation"],
  setPickPanel: PickSet["setPickPanel"],
  runBulk: PickVerbs["runBulk"],
) {
  const deletePicked = useCallback(() => runBulk("delete"), [runBulk]);
  const requestDeletePicked = () => {
    if (confirmation?.acknowledged) deletePicked();
    else setPickPanel({ kind: "delete" });
  };
  const confirmDeletePicked = () => {
    confirmation?.remember();
    deletePicked();
  };
  return { deletePicked, requestDeletePicked, confirmDeletePicked };
}
