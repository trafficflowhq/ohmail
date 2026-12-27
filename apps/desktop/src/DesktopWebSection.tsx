import { useMemo } from "react";
import { clock, dateStamp } from "@ohmail/app-logic/text/format";
import { codesOf, DevicesInBrowser, sessionOf } from "@ohmail/app/account/devices";
import type { WayOutDoor } from "@ohmail/app/account/way-out";
import type { PaneSheet } from "@ohmail/app/settings";
import { useLocale, useTimeZone } from "@ohmail/app/text";
import { useAccountDevices } from "./account-devices.js";

/** The account's Devices in this window: what is signed in, read here; every change is made in the browser. */
export function DesktopWebSection({ door, onServer, sheet }: {
  door: WayOutDoor; onServer: boolean; sheet: PaneSheet;
}) {
  const held = useAccountDevices();
  const locale = useLocale();
  const zone = useTimeZone();
  const lists = useMemo(() => held && {
    sessions: held.sessions.map((row) => sessionOf(row, (iso) => dateStamp(new Date(iso), zone, locale))),
    codes: codesOf(held.codes ?? [], (iso) => clock(new Date(iso), zone)),
  }, [held, zone, locale]);
  return <DevicesInBrowser lists={lists} door={door} onServer={onServer} sheet={sheet} />;
}
