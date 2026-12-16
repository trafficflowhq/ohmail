import { useEffect } from "react";
import { useFrame } from "../../frame/index.js";
import type { Route } from "../../frame/contract.js";
import { useWritingIfMounted } from "../above.js";

/** A selection that only the sending window can resolve until its Sent copy arrives. */
export const PENDING_LETTER = "pending-send-";

/** Replace a live selection when it is filed, or clear it after a reload lost the local letter. */
export function usePendingLetter(route: Route) {
  const landing = useWritingIfMounted()?.composeLanding;
  const expired =
    route.place === "ohbox" && route.open?.startsWith(PENDING_LETTER) && route.open !== landing?.id;
  const { commands } = useFrame();
  useEffect(() => {
    if (expired) commands.open(null, "replace");
    else if (landing && !landing.message.local && route.open === landing.id)
      commands.go({ place: "ohbox", open: landing.message.id }, { replace: true });
  }, [commands, expired, landing, route.open]);
  return { landing, expired };
}
