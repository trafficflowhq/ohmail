/**
 * THE REPLY YOU SENT, BROUGHT INTO VIEW in the reading column, as today's reader brings it (`sent-reveal.ts`): a send
 * pressed while the column's reply is open (whichever door pressed it: the shell's one send door notes the press)
 * arms it; once the reply has closed and the sent copy has joined the conversation at its foot, one eased scroll puts
 * the copy on screen if the outgoing card did not already land there. Nothing moves when the person scrolled since the press, past the window, or for a copy that is
 * not their own. What it answers: whether the visit's own reply has joined, for which the open's anchor stands down,
 * and whether the reveal owes or makes its move, while which the column holds no letter of its own in place.
 */
import type { EngineMessage } from "@ohmail/wire";
import { useMemo, type RefObject } from "react";
import { useSentReveal, type SentReveal } from "@ohmail/app-logic/writing/sent-reveal";
import { scrollerOf } from "./read-dom.js";

export function useSentInView(
  openId: string,
  messages: readonly EngineMessage[],
  replying: boolean,
  optimistic: boolean,
  column: RefObject<HTMLElement | null>,
): SentReveal {
  const scroller = useMemo(
    () => ({
      get current() {
        return scrollerOf(column.current);
      },
    }),
    [column],
  );
  return useSentReveal({
    visit: openId,
    members: messages,
    replying: replying,
    enabled: !optimistic,
    pane: () => column.current,
    scroller,
  });
}
