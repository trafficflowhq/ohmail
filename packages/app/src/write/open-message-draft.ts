import { useContext, useEffect, useLayoutEffect, useRef, useState } from "react";
import type { EngineDraft, EngineMessage } from "@ohmail/wire";
import { ComposerContext } from "@ohmail/app-logic/writing/composer-record";
import { inlineForwardKey } from "@ohmail/app-logic/writing/mail-send";
import { isRichEmpty } from "@ohmail/app-logic/writing/rich-text";
import { fragmentOf } from "../frame/route.js";
import { useFrame, useReaderOpen } from "../frame/commands.js";
import { useWritingIfMounted } from "./above.js";

const NO_MESSAGES: readonly EngineMessage[] = [];

/** The reader entry keeps the editor identity for this tab. The words stay in the draft. */
export function useEditingReply(messages: readonly EngineMessage[]): string | undefined {
  const { host } = useFrame();
  const writing = useWritingIfMounted();
  if (!writing || isRichEmpty(writing.replyBody)) return undefined;
  const target = writing.reply;
  if (host.device.build.surface !== "web" || !target || !messages.some((m) => m.id === target.messageId))
    return undefined;
  const key = target.mode === "forward" ? inlineForwardKey(target.messageId) : target.messageId;
  return writing.outgoing(key) === null ? key : undefined;
}

/** Restore once per visit, retrying when the draft changes after an unsuccessful read. */
export function useOpenMessageDraft(
  opened: EngineMessage | null,
  messages: readonly EngineMessage[] = NO_MESSAGES,
): void {
  const { host, route } = useFrame();
  const fragment = fragmentOf(route);
  const [entry] = useState(() => {
    const { scope } = host.session;
    if (scope === null || host.device.build.surface !== "web") return null;
    const navigation = performance.getEntriesByType?.("navigation")[0] as
      PerformanceNavigationTiming | undefined;
    if (navigation?.type !== "reload") return null;
    const reply = host.device.address.readReaderPosition?.(scope, fragment)?.reply;
    return { fragment, reply };
  });
  const reloadedReply = entry?.fragment === fragment ? entry.reply : undefined;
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
        reloadedReply,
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
  }, [
    drafts,
    messages,
    opened,
    opening,
    reloadedReply,
    replyTo,
    restore,
    route.place,
    route.sub,
    route.wholeThread,
  ]);
}
