import type { SearchHit } from "@ohmail/client-engine";
import type { EngineMessage } from "@ohmail/wire";
import type { PlaceLiveArgs } from "../lists/place-live.js";
import { useStableCallback } from "../press/stable-callback.js";
import { readerMessageFor } from "./open-target.js";

/** Open the selected result in Search. A preview walk updates the same browser history entry. */
export function useSearchOpen(
  args: PlaceLiveArgs,
  fromMirror: (id: string) => EngineMessage | undefined,
  isGone: (id: string) => boolean,
  carry: (message: EngineMessage) => void,
  /** Told the words before the address takes them. */
  wrote?: (words: PlaceLiveArgs["route"]["words"]) => void,
): (hit: SearchHit, words: Readonly<Record<string, string>>, entered?: boolean) => void {
  return useStableCallback((hit, words, entered = true) => {
    const message = readerMessageFor(hit.message.id, fromMirror, hit.message, isGone);
    if (message === null || message === "gone") return;
    wrote?.(words);
    // The result returns to the query that opened it, including after a reload of that list entry.
    if (args.route.open === null) args.commands.go({ ...args.route, words }, { replace: true });
    carry(message);
    args.commands.go(
      // The target is built by hand: spreading the runtime route would leak wholeThread, which PlaceLiveRoute omits.
      { place: args.route.place, sub: args.route.sub, open: message.id, words },
      {
        entered: entered ? true : undefined,
        replace: args.route.open === null ? undefined : true,
        history: "preview",
      },
    );
  });
}
