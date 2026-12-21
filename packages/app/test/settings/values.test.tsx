/** @vitest-environment jsdom */
import { cleanup, renderHook } from "@testing-library/react";
import { afterEach, expect, it } from "vitest";
import type { ReactNode } from "react";
import * as values from "../../src/settings/index.js";
import { TextProvider } from "../../src/text/index.js";
import en from "../../messages/settings-menu.en.json";
import de from "../../messages/settings-menu.de.json";
import { ConsentContext, type ConsentRow } from "@ohmail/app-logic/consent";
afterEach(cleanup);
function read<T>(hook: () => T, locale: "en" | "de" = "en", faultReports?: boolean) {
  return renderHook(hook, {
    wrapper: ({ children }: { children: ReactNode }) => (
      <TextProvider locale={locale} timeZone="UTC" messages={locale === "en" ? en : de}>
        <ConsentContext.Provider value={{ faultReports } as ConsentRow}>{children}</ConsentContext.Provider>
      </TextProvider>
    ),
  }).result.current;
}
it("shows the current device first and only three names", () => {
  expect(
    read(() =>
      values.useDeviceLine([
        { label: "Birch" },
        { label: "Hazel" },
        { label: "Oak" },
        { current: true, kind: "mac" },
      ]),
    ),
  ).toMatchObject({ value: "4 devices", detail: "This Mac, Birch, Hazel" });
  expect(read(() => values.useDeviceLine(null))).toBeNull();
});
it("shows factor status, remaining codes and passkey enrollment", () => {
  expect(
    read(() => values.useSecurityLine({ totp: true, webauthn: true, recoveryCodes: true, recoveryCount: 3 })),
  ).toEqual({ value: "Two-factor on", detail: "3 recovery codes left · Passkey" });
  expect(
    read(() => values.useSecurityLine({ totp: false, webauthn: false, recoveryCodes: false }), "de"),
  ).toEqual({ value: "Zwei-Faktor aus" });
  expect(
    read(() => values.useSecurityLine({ totp: true, webauthn: false, recoveryCodes: false }), "de"),
  ).toEqual({ value: "Zwei-Faktor an", detail: "0 Wiederherstellungscodes übrig" });
  expect(read(() => values.useSecurityLine(undefined))).toBeNull();
});
it("uses the current plan and interval, trial days or self-hosting", () => {
  expect(read(() => values.usePlanLine({ plan: "plus", interval: "year", state: "active" }))).toMatchObject({
    value: "Plus",
    detail: "Yearly",
  });
  expect(
    read(() => values.usePlanLine({ state: "trialing", trialProgress: { day: 2, total: 14 } }), "de"),
  ).toMatchObject({ value: "Testphase", detail: "Noch 13 Tage" });
  expect(read(() => values.usePlanLine({ self: true }))).toEqual({ value: "Self-hosted" });
  expect(read(() => values.usePlanLine({ state: "active" }))).toBeNull();
});
it("reports only known fault report choices", () => {
  expect(read(values.useHelpLine, "de", true)).toEqual({ value: "Fehlerberichte an" });
  expect(read(values.useHelpLine, "en", false)).toEqual({ value: "Fault reports off" });
  expect(read(values.useHelpLine)).toBeNull();
});
it("counts open invitations only after the read", () => {
  expect(read(() => values.useInviteLine(2))).toEqual({ value: "2 open invitations" });
  expect(read(() => values.useInviteLine(null))).toBeNull();
});

it("keeps personal names and replaces automatic desktop labels in German", () => {
  const devices = [
    { kind: "desktop-macos", label: "ohmail for Mac" },
    { kind: "desktop-linux", label: "ohmail for Linux" },
    { kind: "desktop-windows", label: "ohmail for Windows" },
  ];
  expect(read(() => values.useDeviceLine(devices), "de")?.detail).toBe("Mac, Linux, Windows");
  const sessions = [
    { kind: "web", named: false, label: "Unnamed" },
    { kind: "macos", label: "ohmail for Mac" },
    { kind: "desktop-linux", named: true, label: "Birke" },
  ];
  expect(read(() => values.useDeviceLine(sessions), "de")?.detail).toBe("Browser, Mac, Birke");
});
