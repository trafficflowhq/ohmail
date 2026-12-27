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

const signals = {
  wake: { subscribe: () => () => undefined },
  online: { subscribe: () => () => undefined, read: () => true },
} as unknown as PhoneSignals;

function mount(request: ReturnType<typeof vi.fn>) {
  const bridge = { on: () => () => undefined, request } as unknown as Bridge;
  const door = otherAppDoor(bridge, { app: "ohcal", other: "unknown" });
  const Switch = companionSwitch(door, "ios", signals, async () => true);
  render(
    <TextProvider locale="en" timeZone="UTC" messages={{ ...frame, ...phone } as Messages}>
      <Switch kind="round" />
    </TextProvider>,
  );
}

const opens = (request: ReturnType<typeof vi.fn>) =>
  request.mock.calls.filter(([kind]) => kind === "switch.open");

it("lets a press after cancel make its own request while the old retry is still pending", async () => {
  let retrySettle!: (value: { went: string }) => void;
  const retryHeld = new Promise<{ went: string }>((resolve) => { retrySettle = resolve; });
  const request = vi.fn()
    .mockResolvedValueOnce({ went: "absent" })
    .mockReturnValueOnce(retryHeld)
    .mockResolvedValueOnce({ went: "absent" });
  mount(request);
  fireEvent.click(await screen.findByRole("button", { name: "Mail" }));
  fireEvent.click(await screen.findByRole("button", { name: "Try again" }));
  fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
  fireEvent.click(screen.getByRole("button", { name: "Mail" }));
  expect(opens(request)).toHaveLength(3);
  expect(await screen.findByRole("button", { name: "Try again" })).toBeTruthy();
  await act(async () => {
    retrySettle({ went: "opened" });
    await retryHeld;
  });
  expect(screen.getByRole("button", { name: "Cancel" })).toBeTruthy();
});

it("ignores a second tap while the very first open is still pending", async () => {
  let settle!: (value: { went: string }) => void;
  const held = new Promise<{ went: string }>((resolve) => { settle = resolve; });
  const request = vi.fn().mockReturnValueOnce(held).mockResolvedValue({ went: "opened" });
  mount(request);
  fireEvent.click(await screen.findByRole("button", { name: "Mail" }));
  fireEvent.click(screen.getByRole("button", { name: "Mail" }));
  expect(opens(request)).toHaveLength(1);
  await act(async () => {
    settle({ went: "opened" });
    await held;
  });
  expect(screen.queryByRole("dialog")).toBeNull();
});