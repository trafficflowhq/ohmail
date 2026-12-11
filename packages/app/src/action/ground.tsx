/**
 * ACTION ON THE GROUND: the places the ground hides while Action's switch is off. Mounted once by the mail ground,
 * inside the mirror it reads; the rail, the dock, the phone's More and the place keys read it.
 */
import { useEffect, useMemo, type ReactNode } from "react";
import { HiddenPlaces } from "../frame/hidden-places.js";
import { useFrame } from "../frame/commands.js";
import { useActionVisibility } from "./wire.js";

const HIDDEN: ReadonlySet<string> = new Set(["action"]);
const NONE_HIDDEN: ReadonlySet<string> = new Set();

export function ActionGround({ children }: { readonly children: ReactNode }): ReactNode {
  const { shown, on } = useActionVisibility();
  const { route, commands } = useFrame();
  useEffect(() => {
    if (route.place === "action" && on === false) commands.go({ place: "ohbox" });
  }, [commands, on, route.place]);
  const hidden = useMemo(() => (shown ? NONE_HIDDEN : HIDDEN), [shown]);
  return <HiddenPlaces.Provider value={hidden}>{children}</HiddenPlaces.Provider>;
}
