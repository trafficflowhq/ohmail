/**
 * ACTION'S MODEL: the letters a real sender needs the person to act on, one row a letter, in two groups as the Ohbox
 * keeps them: New (unread) and Earlier (read). A letter read in place keeps its row under New while it stays open and
 * files under Earlier once it is left; marked unread again it stands under New.
 */
import { countWhen, saysEmpty } from "@ohmail/client-engine";
import type { EngineMessage } from "@ohmail/wire";
import { createContext, useContext } from "react";
import type { PlaceList } from "../place-list/place-list.js";

export interface ActionModel {
  readonly list: PlaceList;
  readonly fresh: readonly EngineMessage[];
  readonly earlier: readonly EngineMessage[];
  /** The one count, where it may be stated. */
  readonly unread: number | undefined;
  readonly loading: boolean;
  readonly empty: boolean;
  readonly stamp: (iso: string) => string;
  /** The place a letter came from, as a word ("News"). */
  readonly origin: (m: EngineMessage) => string;
  /** A letter can stay under New after Done is confirmed. */
  readonly doneOffered: (m: EngineMessage) => boolean;
  readonly done: (m: EngineMessage) => void;
  readonly notAction: (m: EngineMessage) => void;
  readonly toOhbox: (m: EngineMessage) => void;
  /** Verbs that answer: the host carries Action's wire. */
  readonly answers: boolean;
}

export const countOf = (input: { settled: boolean; owed: boolean; count: number }, unread: number) =>
  countWhen({ settled: input.settled, count: input.count, pending: input.owed }, unread);

export const isEmpty = saysEmpty;

export const ActionModelContext = createContext<ActionModel | null>(null);

export function useActionModel(): ActionModel {
  const model = useContext(ActionModelContext);
  if (model === null) throw new Error("Action was drawn with no model above it (ActionModelContext)");
  return model;
}
