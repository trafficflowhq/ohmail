/**
 * THE SCREEN'S ENTRY: a shell imports it, hands it its editor, and registers the answer: `Letter` as the place
 * `write`'s reading column, `reply` in the reader's parts. Made once per shell (at module scope), so neither
 * component changes identity and neither mounts again.
 */
import { useEffect } from "react";
import type { PaneProps } from "../frame/contract.js";
import { useForwardOpener, useReplyVerbs, useWriting } from "./above.js";
import { lazyView } from "../frame/lazy-view.js";
import type { EngineMessage } from "@ohmail/wire";
import { COMPOSE_SEND_KEY, inlineForwardKey } from "@ohmail/app-logic/writing/mail-send";
import { copiesOfPressed } from "@ohmail/app-logic/writing/shell-compose";
import { Outgoing } from "./send/Outgoing.js";
import { ForwardAsk } from "./ForwardAsk.js";
import { ReplySent, ReplySheet } from "./reply-views.js";
import { WritePartsContext } from "./parts.js";
import type { WriteEntry, WriteParts } from "./ports.js";

const loadLetter = () => import("./Letter.js").then(({ Letter }) => ({ default: Letter }));
const LetterView = lazyView(loadLetter);
export const preloadLetter = LetterView.preload;

export function prepareReply(editor: WriteParts["editor"]) {
  void ReplySheet.preload().catch(() => {});
  void editor?.preload?.().catch(() => {});
}

function useSendPhase() {
  const writing = useWriting();
  return (lane: string) => writing.replySendState(lane).phase;
}

export function writeEntry(parts: WriteParts): WriteEntry {
  const warmReply = () => prepareReply(parts.editor);
  function Letter(pane: PaneProps) {
    useEffect(() => {
      void parts.editor.preload?.().catch(() => {});
    }, []);
    return (
      <WritePartsContext.Provider value={parts}>
        <LetterView {...pane} />
      </WritePartsContext.Provider>
    );
  }
  function Sheet(props: {
    readonly letters: readonly string[];
    readonly keysHere?: boolean;
    readonly docked?: boolean;
  }) {
    // This slot mounts with the reader, before a Reply press.
    useEffect(warmReply, []);
    const { reply, forwardAsk } = useWriting();
    if (!reply || !props.letters.includes(reply.messageId)) return null;
    if (reply.mode === "forward" && forwardAsk !== null) return <ForwardAsk ask={forwardAsk} />;
    return (
      <WritePartsContext.Provider value={parts}>
        <ReplySheet {...props} />
      </WritePartsContext.Provider>
    );
  }
  function Sent(props: { readonly letters: readonly string[]; readonly newestFirst?: boolean }) {
    if (!useHasOutgoingReply(props.letters)) return null;
    return (
      <WritePartsContext.Provider value={parts}>
        <ReplySent {...props} />
      </WritePartsContext.Provider>
    );
  }
  function useHasOutgoingReply(letters: readonly string[]): boolean {
    const writing = useWriting();
    return letters.some(
      (id) => writing.outgoing(id) !== null || writing.outgoing(inlineForwardKey(id)) !== null,
    );
  }
  /** The conversation's own copies of the messages still drawn as on their way. */
  function useSentCopies(messages: readonly EngineMessage[]): ReadonlySet<string> {
    const writing = useWriting();
    const copies = new Set<string>();
    for (const m of messages) {
      for (const lane of [m.id, inlineForwardKey(m.id)]) {
        const out = writing.outgoing(lane);
        if (out !== null) for (const id of copiesOfPressed(messages, out.at)) copies.add(id);
      }
    }
    return copies;
  }
  /** Reply, Reply all and Forward open the one composition's reply on that letter. */
  function useOpen() {
    const writing = useWriting();
    const forwardOpener = useForwardOpener();
    return (
      messageId: string,
      how: "reply" | "reply_all" | "forward",
      _from?: "menu",
      opener?: HTMLElement,
    ): void => {
      warmReply();
      if (how === "forward") {
        forwardOpener.current = opener ?? null;
        writing.openForward(messageId);
      } else writing.openReply(messageId, how === "reply_all");
    };
  }
  /**
   * Draft reply opens the reply on that letter (keeping the audience its editor already holds) and asks the drafter,
   * as a list's row answers it (`answerThrough`); null where the composition has no drafter.
   */
  function useDraft() {
    const writing = useWriting();
    if (!writing.draftReply.offered) return null;
    return (messageId: string): void => {
      warmReply();
      writing.openReply(messageId, writing.replyTo === messageId && writing.replyAll);
      writing.draftReply.open(messageId);
    };
  }
  /**
   * The letter the open reply answers, while it is being written. Once pressed, the reply is a message of the
   * thread and the panel is the letter's again.
   */
  function useTarget() {
    const writing = useWriting();
    const reply = writing.reply;
    if (!reply) return null;
    const lane = reply.mode === "forward" ? inlineForwardKey(reply.messageId) : reply.messageId;
    return writing.outgoing(lane) !== null ? null : reply.messageId;
  }
  return {
    Letter,
    reply: {
      ComposeSent: ({ showSubject, detailsState }) => (
        <Outgoing
          lane={COMPOSE_SEND_KEY}
          messageId={null}
          showSubject={showSubject}
          detailsState={detailsState}
        />
      ),
      Sheet,
      Sent,
      useHasOutgoingReply,
      useSentCopies,
      useTarget,
      useSendPhase,
      useOpen,
      useVerbs: useReplyVerbs,
      useDraft,
    },
  };
}
