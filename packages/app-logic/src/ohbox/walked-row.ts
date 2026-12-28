/**
 * THE OPEN CONVERSATION'S SQUARES IN ITS LIST ROW (owner 2026-10-24: "I want the focus in the list as well"): the
 * same squares as the column beside the reader, oldest first, with the reader's ring read from the visit's walk
 * channel, so it stands on the same square in both at every moment; a press scrolls the reader exactly as a press
 * on the column does. With no reader on screen (closed, or a phone's list under a put-away sheet) the row keeps its
 * ring where the person stopped, and a press opens the row the row's own way and lands on that message.
 *
 * The squares are the conversation AS IT STANDS (`conversationOf`), never the reader's last picture: closed, a reply
 * that arrives gets its square and a Mark unread turns them, as on the row's own marks. Only the place (the ring) is
 * the walk's. Only the walked row reads anything here: every other row's answer is null and stays null on a step.
 */
import type { EngineMessage } from "@ohmail/wire";
import { useMemo, useRef, useState, useSyncExternalStore } from "react";
import { threadMarkOf, type ThreadMark } from "@ohmail/client-engine";
import type { ThreadWalkChannel, ThreadWalkSnapshot } from "../reading/thread-walk-channel.js";

export interface WalkedSquares {
  /** One mark a message, oldest first: the conversation as it stands. */
  marks: readonly ThreadMark[];
  /** The square the reader is on, counted from 0; null before the reader has measured. */
  here: number | null;
  /** A press on square `index`: the reader on screen jumps there, else the row opens and lands there. */
  jump: (index: number) => void;
}

export interface WalkedRowModel {
  walk: ThreadWalkChannel;
  stripOpen: (target: EngineMessage) => void;
  conversationOf?: (messageId: string) => readonly EngineMessage[];
}

/**
 * The walked conversation's squares for a row, or null when the walk is not this row's (or has fewer than two
 * messages). `marks` are the row's own marks: when they change, the conversation is asked again.
 */
export function useWalkedSquares(
  model: WalkedRowModel,
  row: { members: readonly EngineMessage[]; openTarget: EngineMessage },
  marks?: readonly ThreadMark[],
  newestFirst = false,
): WalkedSquares | null {
  const { walk, stripOpen, conversationOf } = model;
  /* The row's own member ids as a set, kept while the members array stays the same array: an unrelated walk
     asks a few hundred id comparisons, never one scan of the row per message of the walk. */
  const ids = useRef<{ members: readonly EngineMessage[]; set: Set<string> } | null>(null);
  const mine = (): ThreadWalkSnapshot | null => {
    const s = walk.get();
    if (s === null) return null;
    if (row.members.length === 1) {
      const only = row.members[0]!;
      return s.messages.some((m) => m.id === only.id) ? s : null;
    }
    if (ids.current === null || ids.current.members !== row.members) {
      ids.current = { members: row.members, set: new Set(row.members.map((r) => r.id)) };
    }
    const set = ids.current.set;
    return s.messages.some((m) => set.has(m.id)) ? s : null;
  };
  const snap = useSyncExternalStore(walk.subscribe, mine, mine);
  /* The snapshot the squares are drawn from, held until what they draw changes (the conversation the walk is
     anchored on, its members and kinds, the row's marks): a ring step publishes a new snapshot of the same drawing,
     so the whole-conversation read below is made once a change of the drawing, never once a step. */
  const drawing =
    snap === null
      ? null
      : [
          snap.openedId ?? snap.messages[0]?.id ?? "",
          snap.messages.map((m) => `${m.id}:${threadMarkOf(m)}`).join(" "),
          marks?.join(" ") ?? "",
        ].join("\n");
  const [held, setHeld] = useState({ drawing, snap });
  if (held.drawing !== drawing) setHeld({ drawing, snap });
  const messages = useMemo((): readonly EngineMessage[] => {
    const drawn = held.snap;
    if (drawn === null) return [];
    const anchor = drawn.openedId ?? drawn.messages[0]?.id ?? null;
    let now = anchor !== null && conversationOf ? conversationOf(anchor) : [];
    /* The opened letter may have left the mirror (read, then gone): the row's own target still stands in the
       conversation as it is, so ask it once — never a second ask while the first answers. */
    if (now.length === 0 && conversationOf) {
      const target = row.openTarget.id;
      if (target !== anchor) now = conversationOf(target);
    }
    return now.length > 0 ? (newestFirst ? [...now].reverse() : now) : drawn.messages;
  }, [held, conversationOf, newestFirst, row.openTarget.id]);
  const kinds = useMemo(() => messages.map(threadMarkOf), [messages]);
  if (snap === null || messages.length < 2) return null;
  const at = snap.here === null ? -1 : messages.findIndex((m) => m.id === snap.here);
  const target = row.openTarget;
  return {
    marks: kinds,
    here: at < 0 ? null : at,
    jump: (index) => {
      const id = messages[index]?.id;
      if (id === undefined) return;
      if (walk.press(id)) return;
      walk.pending = id;
      stripOpen(target);
    },
  };
}
