/**
 * What the Ohbox's key table reads, moved out of `keys.ts` when that file reached its size limit —
 * the declarations are as they were, and the choose-all chord beside the extend chords is why the
 * table grew.
 */
import type { EngineMessage } from "@ohmail/wire";
import type { BulkAction } from "../press/actions.js";
import type { Translator } from "../text/translator.js";
import type { BulkVerbs, OhboxListInput, OhboxStep, PickPanel } from "./types.js";

/** What the key table reads. */
export interface KeyParts {
  t: Translator;
  input: OhboxListInput;
  selected: EngineMessage | null;
  order: string[];
  stepDown: OhboxStep;
  stepUp: OhboxStep;
  open: (m: EngineMessage) => void;
  extendPick: (dir: 1 | -1) => void;
  /** Choose every row the list shows now; pressed again over the whole set, clear it. */
  chooseAll: () => void;
  bulk: BulkVerbs;
  picked: ReadonlySet<string>;
  pickedIds: string[];
  pickPanel: PickPanel | null;
  setPickPanel: (next: PickPanel | null) => void;
  runBulk: (action: BulkAction) => void;
  deletePicked: () => void;
  requestDeletePicked: () => void;
  onAddTag: OhboxListInput["onAddTag"];
  togglePick: (id: string) => void;
  markUnread: (m: EngineMessage) => void;
  markConversationRead: (m: EngineMessage) => void;
  markPicked: () => void;
  clearPicked: () => void;
}

/** What a cursor's key carries when there is no cursor: its own reason. */
export type NoCursor = { disabledReason?: "no_cursor" };
