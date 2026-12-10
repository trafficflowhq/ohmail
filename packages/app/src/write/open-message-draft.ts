import { useContext, useEffect, useLayoutEffect, useRef } from "react";
import type { EngineDraft, EngineMessage } from "@ohmail/wire";
import { ComposerContext } from "@ohmail/app-logic/writing/composer-record";
import { useFrame, useReaderOpen } from "../frame/commands.js";
import { useWritingIfMounted } from "./above.js";

const NO_MESSAGES: readonly EngineMessage[] = [];

/** Restore once per visit, retrying when the draft changes after an unsuccessful read. */
export function useOpenMessageDraft(
  opened: EngineMessage | null,
  messages: readonly EngineMessage[] = NO_MESSAGES,
): void {
  const { route } = useFrame();
  const opening = useReaderOpen();
  const id = opened?.id;
  const composer = useContext(ComposerContext);
  const drafts = composer?.drafts;
  const restore = composer?.restoreMessageDraft;
  const replyTo = useWritingIfMounted()?.replyTo;
  const visit = useRef<{ handled: boolean; attempted: EngineDraft | null } | null>(null);
  useLayoutEffect(() => {
    visit.current = { handled: false, attempted: null };
    return () => {
      visit.current = null;
    };
  }, [id, opening, route.place, route.sub, route.wholeThread]);

  useEffect(() => {
    const here = visit.current;
    if (opened === null || !restore || !here || here.handled) return;
    // Let the change of place finish closing the previous editor first.
    const current = () => visit.current === here;
    queueMicrotask(() => {
      if (!current() || here.handled) return;
      restore(opened, messages, {
        current,
        tryDraft: (row) => {
          const last = here.attempted;
          if (
            last?.id === row.id &&
            last.contentRevision === row.contentRevision &&
            last.updatedAt === row.updatedAt &&
            last.body === row.body
          )
            return false;
          here.attempted = row;
          return true;
        },
        opened: () => {
          here.handled = true;
        },
      });
    });
  }, [drafts, messages, opened, opening, replyTo, restore, route.place, route.sub, route.wholeThread]);
}
