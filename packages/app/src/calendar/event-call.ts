import { useRef } from "react";
import type { CalendarRecord } from "@ohmail/app-logic/calendar";
import { useFrame, useReport } from "../frame/commands.js";
import { copyOnce } from "../host/clipboard.js";
import { NONE } from "../host/index.js";
import { useText } from "../text/index.js";
import { useResultText } from "../text/use-result-text.js";
import type { CalendarEventFace } from "./faces.js";

import { verifiedCallLink } from "@ohmail/app-logic/calendar";
export { verifiedCallLink } from "@ohmail/app-logic/calendar";

export function useEventCall(event: CalendarEventFace) {
  const { host } = useFrame();
  const report = useReport();
  const t = useText("calendar");
  const words = useResultText(t);
  const pendingCopy = useRef<{ text: string } | null>(null);
  const port = host.wires.calendar;
  if (port === NONE || event.letter?.cancelled) return null;
  const record = port.events().find(({ record }) => record.id === event.recordId)?.record;
  if (!record || record.heldBack || record.status === "cancelled") return null;
  const readable = host.engine.store
    .entries<CalendarRecord>("calendar")
    .some(({ entity }) => entity?.id === record.calendarId && entity.shown && entity.access !== "busy");
  const href = readable ? verifiedCallLink(record.callLink) : null;
  if (!href) return null;
  const reader = host.features.reader;
  const clipboard = reader === NONE ? undefined : reader.copy;
  return {
    label: t("call.label"),
    join: { label: t("call.join"), href },
    address: href.slice("https://".length),
    copy: clipboard
      ? {
          label: t("call.copy"),
          onPress: () => {
            void copyOnce(pendingCopy, href, clipboard, (copied) => {
              report(words.current(copied ? "call.copied" : "call.copyFailed"));
            });
          },
        }
      : undefined,
  };
}
