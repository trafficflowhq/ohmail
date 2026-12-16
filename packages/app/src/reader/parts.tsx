/** The parts a shell handed `readerEntry`, for every view of the reader under it. */
import { createContext, useContext } from "react";
import type { EngineMessage } from "@ohmail/wire";
import { KEY_WRITING } from "@ohmail/app-logic/keys";
import { useWritingIfMounted } from "../write/above.js";
import type { ReaderParts } from "./ports.js";

export const PartsContext = createContext<ReaderParts | null>(null);

export function useParts(): ReaderParts {
  const parts = useContext(PartsContext);
  if (parts === null) throw new Error("a part of the reader was drawn outside its entry");
  return parts;
}

const noReply = (): null => null;

export function useReplyTarget(reply: ReaderParts["reply"]): string | null {
  const useTarget = reply === "none" ? noReply : (reply.useTarget ?? noReply);
  return useTarget();
}

/** Only an explicitly opened reply takes over the reader's landing. */
export function useReplyLandingTarget(reply: ReaderParts["reply"]): string | null {
  const target = useReplyTarget(reply);
  const writing = useWritingIfMounted();
  return writing?.reply?.focusOnOpen === false ? null : target;
}

export function useReplyVerbs(messageId?: string, conversation?: readonly EngineMessage[]) {
  const { reply } = useParts();
  const useVerbs = reply === "none" ? noReply : reply.useVerbs;
  const verbs = useVerbs();
  const target = useReplyTarget(reply);
  const belongsHere =
    messageId === undefined ||
    messageId === target ||
    conversation?.some((message) => message.id === target) === true;
  return belongsHere ? verbs : null;
}

/** The writing surface belongs to the open reply, including when a key is pressed on one of its controls. */
export function InlineReply({
  reply,
  letters,
  keysHere,
  docked,
  newestFirst,
}: {
  reply: ReaderParts["reply"];
  letters: readonly string[];
  keysHere: boolean;
  /** At the reading column's foot (the conversation's reader); left out: in the order of its place (a stream's card). */
  docked?: boolean;
  /** The column's resolved order (`useThreadOrder`): the newest letter at the top. */
  newestFirst?: boolean;
}) {
  return reply === "none" ? null : (
    <div className="rd-reply" {...{ [KEY_WRITING]: "" }}>
      <reply.Sheet letters={letters} keysHere={keysHere} docked={docked} newestFirst={newestFirst} />
    </div>
  );
}

/** The messages on their way, at the conversation's end. */
export function SentReplies({
  reply,
  letters,
  newestFirst,
}: {
  reply: ReaderParts["reply"];
  letters: readonly string[];
  newestFirst?: boolean;
}) {
  return reply === "none" || reply.Sent === undefined ? null : (
    <reply.Sent letters={letters} newestFirst={newestFirst} />
  );
}

const noOutgoingReply = (): boolean => false;

/** A mounted writer can put its status on the outgoing card itself. */
export function useHasOutgoingReply(letters: readonly string[]): boolean {
  const { reply } = useParts();
  const use = reply === "none" ? noOutgoingReply : (reply.useHasOutgoingReply ?? noOutgoingReply);
  return use(letters);
}

const NO_COPIES: ReadonlySet<string> = new Set();
const noCopies = (): ReadonlySet<string> => NO_COPIES;

/** The conversation's own copies of the messages still drawn as on their way: left out while those stand. */
export function useSentCopies(
  reply: ReaderParts["reply"],
  messages: readonly EngineMessage[],
): ReadonlySet<string> {
  const use = reply === "none" ? noCopies : (reply.useSentCopies ?? noCopies);
  return use(messages);
}
