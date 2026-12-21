import { useState } from "react";
import { Menu, MenuItem, Slot } from "@ohmail/ui/base";
import { CalendarSquare } from "@ohmail/ui/calendar";
import { useText } from "../text/index.js";
import type { LetterView } from "./invitation-letter-view.js";

export function InvitationCalendarSlot({ view }: { view: LetterView }) {
  const [anchor, show] = useState<HTMLElement | null>(null);
  const t = useText("calendar");
  const { target, calendars, choose, sources } = view;
  if (!target) return null;
  return (
    <>
      <Slot expanded={!!anchor} onPress={(event) => show(event.currentTarget)}>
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
            >
              {calendar.name}
            </MenuItem>
          ))}
        </Menu>
      )}
    </>
  );
}
