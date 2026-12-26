import { useState } from "react";
import { Field, Menu, MenuItem } from "@ohmail/ui/base";
import { useText } from "../text/index.js";
import { knownZones, zoneForCity, zoneName } from "./zone-names.js";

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
  const zones = [...new Set([zone, "UTC", ...knownZones()])];
  // Spacing like the names, so a pasted id matches too.
  const term = zoneName(query.trim()).toLowerCase();
  // The same term without accent marks, so an accented fragment still matches.
  const bare = term.normalize("NFD").replace(/\p{M}/gu, "");
  const city = term && zoneForCity(term);
  const matches = zones
    .filter(
      (name) =>
        name === city ||
        zoneName(name).toLowerCase().includes(term) ||
        (bare && bare !== term && zoneName(name).toLowerCase().includes(bare)),
    )
    .slice(0, 8);
  return (
    <Menu open portal kind="card" anchor={anchor} label={t("create.timeZone")} onClose={close}>
      <Field label={t("create.findZone")} value={query} onChange={setQuery} bare sign="search" />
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
