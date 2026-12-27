import { expect, it } from "vitest";
import { codesOf, sessionOf } from "../../../src/account/devices/rows.js";

const DAY = new Date(Date.UTC(2026, 10, 3, 9)).toISOString();
const said = (iso: string) => `day ${iso.slice(8, 10)}`;

it.each([
  ["web", "web"],
  ["macos", "mac"],
  ["desktop-macos", "mac"],
  ["desktop-linux", "linux"],
  ["desktop-windows", "windows"],
  ["mobile-android", "android"],
  ["mobile-ios", "ios"],
  ["watch", "other"],
  [undefined, "other"],
] as const)("names the server's kind %s as %s", (kind, shown) => {
  expect(sessionOf({ id: "a", kind }, said).kind).toBe(shown);
});

it("tells the person's name for a device from the one it was given and from none", () => {
  const name = (kind: string, label?: string | null) => sessionOf({ id: "a", kind, label }, said).name;
  expect(name("desktop-linux", "ohmail for Linux")).toEqual({ by: "ohmail" });
  expect(name("desktop-linux", "ohmail for Mac")).toEqual({ by: "person", said: "ohmail for Mac" });
  expect(name("mobile-ios", "Travel phone")).toEqual({ by: "person", said: "Travel phone" });
  for (const none of ["", null, undefined]) expect(name("web", none)).toEqual({ by: "nobody" });
});

it("says a day only where the server named one, and a plain browser only where the server said so", () => {
  const whole = sessionOf(
    { id: "a", kind: "web", named: false, current: true, createdAt: DAY, lastSeenAt: DAY },
    said,
  );
  expect(whole).toMatchObject({ plainWeb: true, current: true, added: "day 03", seen: "day 03" });
  const bare = sessionOf({ id: "b", kind: "web", lastSeenAt: "soon" }, said);
  expect(bare).toMatchObject({ plainWeb: false, current: false, added: "", seen: "" });
});

it("lists the pairing codes that still work, and no invite", () => {
  const row = (id: string, grant: string, status: string, label: string | null = null) => ({
    id,
    grant,
    status,
    label,
    expiresAt: DAY,
  });
  const rows = [
    row("live", "device-pair", "live", "Kitchen"),
    row("bare", "device-pair", "live"),
    row("spent", "device-pair", "used"),
    row("guest", "invite", "live"),
  ];
  expect(codesOf(rows, () => "09:05")).toEqual([
    { id: "live", name: "Kitchen", until: "09:05" },
    { id: "bare", name: null, until: "09:05" },
  ]);
});
