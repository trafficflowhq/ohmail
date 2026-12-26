/** @vitest-environment jsdom */
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { TextProvider, type Messages } from "@ohmail/app/text";
import frame from "../../../packages/app/messages/frame.en.json" with { type: "json" };
import phone from "../../../packages/app/messages/phone.en.json" with { type: "json" };
import { companionSwitch } from "../web/src/companion-switch";
import { cell } from "../web/src/cells";
import type { OtherAppDoor } from "../web/src/other-app";
import type { PhoneSignals } from "../web/src/signals";
import type { OtherAppState } from "../src/shell/bridge-kinds";

afterEach(cleanup);

const mail = { name: "Mail" };
const store = { name: "Open Google Play" };

function world(start: OtherAppState) {
  const state = cell<OtherAppState>(start);
  const door: OtherAppDoor = {
    product: "ohmail",
    state,
    open: vi.fn().mockResolvedValue("opened"),
    get: vi.fn().mockResolvedValue(true),
  };
  const signals = {
    wake: { subscribe: () => () => undefined },
    online: { subscribe: () => () => undefined, read: () => true },
  } as unknown as PhoneSignals;
  const Switch = companionSwitch(door, "android", signals, async () => true);
  render(
    <TextProvider locale="en" timeZone="UTC" messages={{ ...frame, ...phone } as Messages}>
      <Switch kind="round" />
    </TextProvider>,
  );
  return { door, state };
}

it("dismisses the store question once the other app reports itself installed", async () => {
  const { door, state } = world("absent");
  fireEvent.click(await screen.findByRole("button", mail));
  expect(await screen.findByRole("button", store)).not.toBeNull();
  expect(door.open).not.toHaveBeenCalled();
  expect(door.get).not.toHaveBeenCalled();
  await act(async () => state.set("here"));
  expect(screen.queryByRole("button", store)).toBeNull();
  expect(door.open).not.toHaveBeenCalled();
  expect(door.get).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole("button", mail));
  await vi.waitFor(() => expect(door.open).toHaveBeenCalledTimes(1));
  expect(door.open).toHaveBeenCalledWith({ to: "last" });
  expect(screen.queryByRole("button", store)).toBeNull();
});

it("keeps the question closed while absent again and offers the store on the next press", async () => {
  const { door, state } = world("absent");
  fireEvent.click(await screen.findByRole("button", mail));
  expect(await screen.findByRole("button", store)).not.toBeNull();
  await act(async () => state.set("here"));
  expect(screen.queryByRole("button", store)).toBeNull();
  await act(async () => state.set("absent"));
  expect(screen.queryByRole("button", store)).toBeNull();
  expect(door.open).not.toHaveBeenCalled();
  expect(door.get).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole("button", mail));
  expect(await screen.findByRole("button", store)).not.toBeNull();
  expect(door.open).not.toHaveBeenCalled();
});