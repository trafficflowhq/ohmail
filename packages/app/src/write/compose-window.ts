import { useEffect, useRef, type RefObject } from "react";
import { mintDetachedComposer } from "@ohmail/app-logic/writing/compose";
import { useOptionalKeyBindings } from "@ohmail/app-logic/keys";
import { useOptionalReport } from "../frame/commands.js";
import { OPEN_WINDOW_CHORD, useOpenWindow, useWindowHost } from "../frame/windows.js";
import { useText } from "../text/index.js";
import type { Writing } from "./ports.js";

export function useDetachCompose(
  w: Writing,
  keysHere: boolean,
  attaching: boolean,
  sheet: RefObject<HTMLDivElement | null>,
) {
  const windows = useOpenWindow();
  const host = useWindowHost();
  const current = host?.current;
  const title = useText("write")("letter");
  useEffect(() => {
    if (current?.kind === "compose") host?.title(title);
  }, [current, host, title]);
  const t = useText("frame");
  const report = useOptionalReport();
  const pending = useRef(false);
  const detach = w.detachCompose;
  const allowed = windows !== null && detach !== undefined && current?.kind !== "compose";
  const press = () => {
    if (!windows || !detach || pending.current) return;
    if (attaching) {
      report?.(t("windows.draftStayed"));
      return;
    }
    const id = mintDetachedComposer();
    const opening = windows.reserve({ kind: "compose", id });
    if (!opening) return;
    pending.current = true;
    const stayed = () => {
      opening.cancel();
      report?.(t("windows.draftStayed"));
    };
    void detach(id, opening.open)
      .then((ok) => {
        if (!ok) stayed();
      }, stayed)
      .finally(() => {
        pending.current = false;
      });
  };
  useOptionalKeyBindings(
    allowed && keysHere
      ? [
          {
            chord: OPEN_WINDOW_CHORD,
            label: windows.label,
            group: "navigate",
            inWriting: true,
            inInput: true,
            when: (event) => event.target instanceof Node && sheet.current?.contains(event.target) === true,
            run: press,
          },
        ]
      : [],
    "view",
  );
  return allowed
    ? { label: windows.label, shortcut: windows.shortcut, keyHint: windows.keyHint, onPress: press }
    : undefined;
}
