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
const retry = { name: /try again/i };
const play = { name: "Open Google Play" };
const couldNotOpen = /could not open the app/i;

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

it("offers to try again when opening the installed app is refused, and the second try closes the dialog", async () => {
  const { door, state } = world("here");
  vi.mocked(door.open).mockRejectedValueOnce(new Error("tooMany"));
  fireEvent.click(await screen.findByRole("button", mail));
  expect(await screen.findByText(couldNotOpen)).not.toBeNull();
  expect(screen.getByRole("button", retry)).not.toBeNull();
  expect(screen.queryByRole("button", play)).toBeNull();
  await act(async () => fireEvent.click(screen.getByRole("button", retry)));
  expect(door.open).toHaveBeenCalledTimes(2);
  expect(door.open).toHaveBeenLastCalledWith({ to: "last" });
  expect(door.get).not.toHaveBeenCalled();
  expect(screen.queryByText(couldNotOpen)).toBeNull();
  expect(screen.queryByRole("dialog")).toBeNull();
  void state;
});

it("keeps the Google Play offer when the installed app is absent", async () => {
  const { door } = world("absent");
  fireEvent.click(await screen.findByRole("button", mail));
  expect(await screen.findByRole("button", play)).not.toBeNull();
  expect(door.open).not.toHaveBeenCalled();
  expect(screen.queryByRole("button", retry)).toBeNull();
});