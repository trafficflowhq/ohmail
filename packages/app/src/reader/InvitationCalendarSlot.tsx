import { useMemo, useState } from "react";
import { Menu, MenuItem, Slot } from "@ohmail/ui/base";
import { CalendarSquare } from "@ohmail/ui/calendar";
import { labelKey } from "@ohmail/app-logic/text";
import { useText } from "../text/index.js";
import type { LetterView } from "./invitation-letter-view.js";

export function InvitationCalendarSlot({ view }: { view: LetterView }) {
  const [anchor, show] = useState<HTMLElement | null>(null);
  const t = useText("calendar");
  const { target, calendars, choose, sources } = view;
  // Two accounts can hold a calendar of the same name; where the names collide, the
  // connection's label says which is which.
  const context = useMemo(() => {
    const counts = new Map<string, number>();
    for (const calendar of calendars) {
      const key = labelKey(calendar.name);
      counts.set(key, (counts.get(key) ?? 0) + 1);
    }
    const spoken = new Map<string, string>();
    for (const calendar of calendars) {
      const key = labelKey(calendar.name);
      if ((counts.get(key) ?? 0) < 2) continue;
      const label = sources.connections.get(calendar.connectionId)?.label.trim();
      if (label && labelKey(label) !== key) spoken.set(calendar.id, label);
    }
    return spoken;
  }, [calendars, sources.connections]);
  if (!target) return null;
  return (
    <>
      <Slot
        expanded={!!anchor}
        onPress={(event) => show(event.currentTarget)}
        description={context.get(target.id)}
      >
        {target.name}
      </Slot>
      {anchor && (
        <Menu open anchor={anchor} label={t("create.calendar")} onClose={() => show(null)}>
          {calendars.map((calendar) => (
            <MenuItem
              key={calendar.id}
              checked={calendar.id === target.id}
              leading={<CalendarSquare tone={sources.tones.get(calendar.id) ?? "neutral"} />}
              onPress={() => {
                choose(calendar.id);
                show(null);
              }}
              note={context.get(calendar.id)}
              label={context.has(calendar.id) ? `${calendar.name} · ${context.get(calendar.id)}` : undefined}
            >
              {calendar.name}
            </MenuItem>
          ))}
        </Menu>
      )}
    </>
  );
}
