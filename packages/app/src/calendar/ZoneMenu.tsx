import { useRef, useState } from "react";
import { fold, platformZoneName } from "@ohmail/app-logic/calendar";
import { labelKey } from "@ohmail/app-logic/text";
import { Field, Menu, MenuItem } from "@ohmail/ui/base";
import { useText } from "../text/index.js";
import { platformAlias } from "./platform-alias.js";
import { knownZones, zoneCity, zoneForCity, zoneName } from "./zone-names.js";

export function ZoneMenu({
  anchor,
  zone,
  close,
  pick,
}: {
  anchor: HTMLElement;
  zone: string;
  close: () => void;
  pick: (zone: string) => void;
}) {
  const t = useText("calendar");
  const [query, setQuery] = useState("");
  const searchRef = useRef<HTMLInputElement | HTMLTextAreaElement>(null);
  const zones = [...new Set([zone, "UTC", ...knownZones()])];
  // Spacing like the names, so a pasted id matches too.
  const spaced = labelKey(zoneName(query)).toLowerCase();
  const term = fold(spaced);
  // A pasted Windows name ("Pacific Standard Time") becomes its IANA name first; the shared table owns the aliases.
  const city = term && zoneForCity(platformZoneName(spaced) ?? spaced);
  // A pasted id the table does not hold (US/Eastern, Etc/UTC) still names one zone; ask the platform.
  const alias = !city && query.includes("/") ? platformAlias(query.trim()) : undefined;
  const matches = zones
    .filter((name) => {
      if (name === city || name === alias) return true;
      const german = zoneCity(name, "de");
      const parts = zoneName(name).split("/");
      const spelled = german && parts.at(-1) !== german ? [...parts.slice(0, -1), german].join("/") : "";
      return fold(zoneName(name)).includes(term) || fold(spelled).includes(term);
    })
    .slice(0, 8);
  return (
    <Menu
      open
      portal
      kind="card"
      anchor={anchor}
      label={t("create.timeZone")}
      onClose={close}
      initialFocus={searchRef}
      initialFocusOnTouch={false}
    >
      <Field
        ref={searchRef}
        label={t("create.findZone")}
        value={query}
        onChange={setQuery}
        bare
        sign="search"
      />
      {/* One standing status node, so readers watch changes instead of an absent region. */}
      <p role="status" className={matches.length ? "oh-vh" : "oh-menu-note"}>
        {matches.length ? null : t("create.noZoneMatch")}
      </p>
      {matches.length > 0 && (
        <div role="menu" aria-label={t("create.timeZone")}>
          {matches.map((name) => (
            <MenuItem
              key={name}
              checked={name === zone}
              onPress={() => {
                if (name !== zone) pick(name);
                close();
              }}
            >
              {zoneName(name)}
            </MenuItem>
          ))}
        </div>
      )}
    </Menu>
  );
}
