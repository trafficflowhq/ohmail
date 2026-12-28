/** @vitest-environment jsdom */
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { TextProvider, type Messages } from "@ohmail/app/text";
import frameEn from "../../../packages/app/messages/frame.en.json" with { type: "json" };
import phoneEn from "../../../packages/app/messages/phone.en.json" with { type: "json" };
import { companionSwitch } from "../web/src/companion-switch";
import { otherAppDoor } from "../web/src/other-app";
import type { Bridge } from "../web/src/bridge";
import type { PhoneSignals } from "../web/src/signals";

afterEach(cleanup);

const signals = {
  wake: { subscribe: () => () => undefined },
  online: { subscribe: () => () => undefined, read: () => true },
} as unknown as PhoneSignals;

function mount(request: ReturnType<typeof vi.fn>, os: "ios" | "android") {
  const bridge = { on: () => () => undefined, request } as unknown as Bridge;
  const door = otherAppDoor(bridge, { app: "ohcal", other: "absent" });
  const Switch = companionSwitch(door, os, signals, async () => true);
  render(
    <TextProvider locale="en" timeZone="UTC"
      messages={{ ...frameEn, ...phoneEn } as Messages}>
      <Switch kind="round" />
    </TextProvider>,
  );
}

it("the store failure takes the open failure's own line: the same element stays the dialog's only status, no alert", async () => {
  const request = vi.fn()
    .mockResolvedValueOnce({ went: "absent" })
    .mockResolvedValueOnce({ opened: false });
  mount(request, "ios");
  fireEvent.click(screen.getByRole("button", { name: "Mail" }));
  const first = await screen.findByText("This phone could not open the app.");
  fireEvent.click(screen.getByRole("button", { name: "Open the App Store" }));
  const second = await screen.findByText("The App Store could not be opened.");
  expect(second).toBe(first);
  const dialog = screen.getByRole("dialog");
  expect(dialog.querySelectorAll('[role="status"]')).toHaveLength(1);
  expect(dialog.getAttribute("aria-describedby")).toBe(second.id);
  expect(screen.queryByRole("alert")).toBeNull();
});

it("with no retry place the store refusal stays the separate alert, and no line is a status", async () => {
  const request = vi.fn().mockResolvedValueOnce({ opened: false });
  mount(request, "android");
  fireEvent.click(screen.getByRole("button", { name: "Mail" }));
  expect(await screen.findByRole("dialog")).not.toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "Open Google Play" }));
  expect(await screen.findByText("Google Play could not be opened.")).not.toBeNull();
  const dialog = screen.getByRole("dialog");
  expect(dialog.querySelectorAll('[role="alert"]')).toHaveLength(1);
  expect(dialog.querySelector('[role="status"]')).toBeNull();
});