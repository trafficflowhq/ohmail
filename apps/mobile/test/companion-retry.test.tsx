/** @vitest-environment jsdom */
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { TextProvider, type Messages } from "@ohmail/app/text";
import frame from "../../../packages/app/messages/frame.en.json" with { type: "json" };
import phone from "../../../packages/app/messages/phone.en.json" with { type: "json" };
import { companionSwitch } from "../web/src/companion-switch";
import { otherAppDoor } from "../web/src/other-app";
import type { PhoneSignals } from "../web/src/signals";
import type { Bridge } from "../web/src/bridge";

afterEach(cleanup);

it("tries the calendar link again after an inconclusive first open on iOS", async () => {
  const request = vi.fn().mockResolvedValueOnce({ went: "absent" }).mockResolvedValueOnce({ went: "opened" });
  const bridge = { on: () => () => undefined, request } as unknown as Bridge;
  const door = otherAppDoor(bridge, { app: "ohmail", other: "unknown" });
  const signals = {
    wake: { subscribe: () => () => undefined },
    online: { subscribe: () => () => undefined, read: () => true },
  } as unknown as PhoneSignals;
  const Switch = companionSwitch(door, "ios", signals, async () => true);
  render(
    <TextProvider locale="en" timeZone="UTC" messages={{ ...frame, ...phone } as Messages}>
      <Switch kind="round" />
    </TextProvider>,
  );
  const calendar = () => screen.findByRole("button", { name: "Calendar" });
  fireEvent.click(await calendar());
  fireEvent.click(await screen.findByRole("button", { name: "Cancel" }));
  fireEvent.click(await calendar());
  expect(request.mock.calls.filter(([kind]) => kind === "switch.open")).toHaveLength(2);
});

it("keeps the confirmed Calendar switch through a failed foreground check until a definitive answer", async () => {
  const bridge = { on: () => () => undefined } as unknown as Bridge;
  const door = otherAppDoor(bridge, { app: "ohmail", other: "unknown" });
  let foreground = () => {};
  const signals = {
    wake: { subscribe: (listener: (reason: "foreground") => void) => {
      foreground = () => listener("foreground");
      return () => undefined;
    } },
    online: { subscribe: () => () => undefined, read: () => true },
  } as unknown as PhoneSignals;
  const offered = vi.fn().mockResolvedValueOnce(true)
    .mockRejectedValueOnce(new TypeError("Network request failed"))
    .mockResolvedValueOnce(null)
    .mockResolvedValueOnce(false);
  const Switch = companionSwitch(door, "ios", signals, offered);
  render(
    <TextProvider locale="en" timeZone="UTC" messages={{ ...frame, ...phone } as Messages}>
      <Switch kind="round" />
    </TextProvider>,
  );
  const calendar = { name: "Calendar" };
  await screen.findByRole("button", calendar);
  await act(async () => foreground());
  expect(screen.queryByRole("button", calendar)).not.toBeNull();
  await act(async () => foreground());
  expect(screen.queryByRole("button", calendar)).not.toBeNull();
  await act(async () => foreground());
  expect(screen.queryByRole("button", calendar)).toBeNull();
});
