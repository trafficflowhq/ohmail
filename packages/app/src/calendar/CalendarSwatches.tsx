import { useEffect, useId, useRef, useState } from "react";
import { Menu, MenuGroup, MenuItem } from "@ohmail/ui/base";
import { CalendarSquare, type CalendarRailProps } from "@ohmail/ui/calendar";
import { useText } from "../text/index.js";
import "./calendar-swatches.css";

export function CalendarSwatches({
  short,
  rows,
}: {
  readonly short: boolean;
  readonly rows: CalendarRailProps["calendars"]["accounts"];
}) {
  const t = useText("calendar");
  const warningId = useId();
  const anchor = useRef<HTMLButtonElement>(null);
  const [open, setOpen] = useState(false);
  const hasCalendars = rows.some(({ calendars }) => calendars.length > 0);
  /* Losing the last calendar closes the menu, so a returning row does not re-mount an open button. */
  useEffect(() => {
    if (!hasCalendars) setOpen(false);
  }, [hasCalendars]);
  if (!hasCalendars) return null;
  const label = t("calendars");
  const warnings: string[] = [];
  for (const { warning } of rows) if (warning && !warnings.includes(warning)) warnings.push(warning);
  const outage = warnings.join(" ");
  return (
    <>
      <button
        ref={anchor}
        type="button"
        className="oh-control cal-rail-swatches"
        data-short={short ? "" : undefined}
        aria-label={label}
        aria-haspopup="menu"
        aria-expanded={open}
        aria-describedby={outage ? warningId : undefined}
        data-tip={label}
        onClick={() => setOpen(!open)}
      >
        {rows.flatMap(({ calendars }) =>
          calendars.map((row) => (
            <CalendarSquare key={row.id} size={10} tone={row.tone} hollow={!row.shown} />
          )),
        )}
      </button>
      {outage ? (
        <span
          id={warningId}
          style={{ position: "absolute", width: 1, height: 1, overflow: "hidden", clipPath: "inset(50%)" }}
        >
          {outage}
        </span>
      ) : null}
      <Menu anchor={anchor} label={label} open={open} onClose={() => setOpen(false)} anchored fit="beside">
        {rows.map(({ id, name, calendars }) => (
          <MenuGroup key={id ?? name} title={name}>
            {calendars.map((row) => (
              <MenuItem
                key={row.id}
                label={row.viewOnlyLabel ? row.switchLabel + ", " + row.viewOnlyLabel : row.switchLabel}
                leading={<CalendarSquare tone={row.tone} hollow={!row.shown} />}
                note={row.viewOnlyLabel}
                checked={row.shown}
                many
                stay
                disabled={!row.onToggle}
                onPress={() => row.onToggle?.(!row.shown)}
              >
                {row.name}
              </MenuItem>
            ))}
          </MenuGroup>
        ))}
      </Menu>
    </>
  );
}
