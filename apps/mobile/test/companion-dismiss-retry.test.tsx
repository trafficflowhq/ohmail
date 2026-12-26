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
  const door = otherAppDoor(bridge, { app: "ohmail", other: "unknown" });
  const Switch = companionSwitch(door, "ios", signals, async () => true);
  render(
    <TextProvider locale="en" timeZone="UTC" messages={{ ...frame, ...phone } as Messages}>
      <Switch kind="round" />
    </TextProvider>,
  );
}

it("keeps a dismissed switch question closed when the late retry finds the app absent", async () => {
  let settle!: (value: { went: string }) => void;
  const held = new Promise<{ went: string }>((resolve) => {
    settle = resolve;
  });
  const request = vi.fn().mockResolvedValueOnce({ went: "absent" }).mockReturnValueOnce(held);
  mount(request);
  const calendar = () => screen.findByRole("button", { name: "Calendar" });
  fireEvent.click(await calendar());
  fireEvent.click(await screen.findByRole("button", { name: "Try again" }));
  fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
  expect(screen.queryByRole("dialog")).toBeNull();
  await act(async () => {
    settle({ went: "absent" });
    await held;
  });
  expect(screen.queryByRole("dialog")).toBeNull();
});

it("keeps a dismissed switch question closed when the late retry fails", async () => {
  let fail!: (reason: Error) => void;
  const held = new Promise<{ went: string }>((_, reject) => {
    fail = reject;
  });
  const request = vi.fn().mockResolvedValueOnce({ went: "absent" }).mockReturnValueOnce(held);
  mount(request);
  const calendar = () => screen.findByRole("button", { name: "Calendar" });
  fireEvent.click(await calendar());
  fireEvent.click(await screen.findByRole("button", { name: "Try again" }));
  fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
  expect(screen.queryByRole("dialog")).toBeNull();
  await act(async () => {
    fail(new Error("the retry arrives too late"));
    await held.catch(() => undefined);
  });
  expect(screen.queryByRole("dialog")).toBeNull();
});

it("shows the switch question again for a later press that still finds no app", async () => {
  const request = vi.fn().mockResolvedValue({ went: "absent" });
  mount(request);
  const calendar = () => screen.findByRole("button", { name: "Calendar" });
  fireEvent.click(await calendar());
  fireEvent.click(await screen.findByRole("button", { name: "Try again" }));
  fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
  expect(screen.queryByRole("dialog")).toBeNull();
  fireEvent.click(await calendar());
  expect(await screen.findByRole("dialog")).not.toBeNull();
  expect(request.mock.calls.filter(([kind]) => kind === "switch.open")).toHaveLength(3);
});