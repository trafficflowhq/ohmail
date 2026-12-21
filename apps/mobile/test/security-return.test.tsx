/** @vitest-environment jsdom */
import { act, cleanup, renderHook } from "@testing-library/react";
import { afterEach, expect, it } from "vitest";
import { TextProvider } from "@ohmail/app/text";
import { SessionFactors } from "@ohmail/app/settings";
import { mailPanes, NO_PANE_PARTS } from "@ohmail/app/mail";
import { NONE } from "@ohmail/app/host";
import menu from "../../../packages/app/messages/settings-menu.en.json";
import frame from "../../../packages/app/messages/frame.en.json";
import { hostedSettingsPanes } from "../web/src/hosted-settings";
import type { Bridge } from "../web/src/bridge";

afterEach(cleanup);

it("keeps the latest Security read when the phone returns to the menu", async () => {
  let recoveryCount = 3;
  const bridge = {
    request: async () => ({
      status: 200, headers: [], body: { as: "text", text: JSON.stringify({
        scope: "full", user: { accountId: "birch", twofaEnrolled: {
          totp: true, webauthn: false, recoveryCodes: true, recoveryCount,
        } },
      }) },
    }),
  } as unknown as Bridge;
  const parts = hostedSettingsPanes(bridge, { scope: "birch", accountId: "birch", setting: "managed", serverName: "Birch" });
  const { security } = parts;
  const pane = mailPanes({ ...NO_PANE_PARTS, ...parts }).security;
  if (pane === NONE || typeof security !== "object" || !("useDoor" in security)) throw new Error("Missing Security");
  const wrapper = ({ children }: { children: React.ReactNode }) => (
    <TextProvider locale="en" messages={{ ...frame, ...menu }} timeZone="UTC">
      <SessionFactors.Provider value={{ totp: false, webauthn: false }}>{children}</SessionFactors.Provider>
    </TextProvider>
  );
  const row = renderHook(() => pane.useSummary?.(), { wrapper });
  expect(row.result.current?.value).toBe("Two-factor off");
  const door = renderHook(security.useDoor, { wrapper });
  await act(async () => { expect((await door.result.current.read()).ok).toBe(true); });
  expect(row.result.current?.value).toBe("Two-factor on");
  recoveryCount = 2;
  await act(async () => { await door.result.current.read(); });
  door.unmount();
  row.unmount();
  expect(renderHook(() => pane.useSummary?.(), { wrapper }).result.current?.detail).toBe("2 recovery codes left");
});
