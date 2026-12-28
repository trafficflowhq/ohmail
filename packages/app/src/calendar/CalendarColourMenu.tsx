import type { RefObject } from "react";
import { Menu, MenuItem, type Point } from "@ohmail/ui/base";
import { CalendarSquare } from "@ohmail/ui/calendar";
import { hueOf, type CalendarRecord } from "@ohmail/app-logic/calendar";
import { useText } from "../text/index.js";

const CALENDAR_COLOURS = [
  ["rose", "#b8452e"],
  ["amber", "#b8b82e"],
  ["lime", "#50b82e"],
  ["green", "#2eb873"],
  ["teal", "#2e95b8"],
  ["blue", "#2e2eb8"],
  ["violet", "#952eb8"],
  ["plum", "#b82e73"],
  ["grey", "#737373"],
] as const;

/** The ohcal calendar colour picker, shared by the rail and Calendar accounts settings. */
export function CalendarColourMenu({
  calendar,
  anchor,
  at,
  close,
  onChange,
}: {
  readonly calendar: CalendarRecord;
  readonly anchor: RefObject<HTMLButtonElement | null>;
  readonly at?: Point | Element;
  readonly close: () => void;
  readonly onChange: (color: string | null) => void;
}) {
  const t = useText("calsettings");
  // Providers may answer hex digits in any case; the palette below is lowercase.
  const current = calendar.color?.toLowerCase();
  const choose = (color: string | null) => {
    close();
    onChange(color);
  };
  return (
    <Menu
      open
      anchor={at ?? anchor}
      returnFocus={anchor}
      label={t("accounts.colour")}
      fit="whole"
      avoidReport
      onClose={close}
    >
      {CALENDAR_COLOURS.map(([name, color]) => (
        <MenuItem
          key={name}
          leading={<CalendarSquare tone={hueOf(color)} />}
          checkmark
          checked={current === color}
          onPress={() => choose(color)}
        >
          {t(`accounts.palette.${name}`)}
        </MenuItem>
      ))}
      <MenuItem icon="pull" onPress={() => choose(null)}>
        {t("accounts.providerColour")}
      </MenuItem>
    </Menu>
  );
}
