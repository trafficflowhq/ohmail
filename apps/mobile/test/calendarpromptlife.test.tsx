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

type OpenAnswer = { went: "opened" | "absent" };

function stand(offered: () => Promise<boolean | null>) {
  let answer: (r: OpenAnswer) => void = () => {};
  let foreground = () => {};
  const request = vi.fn((_kind: string) => new Promise<OpenAnswer>((res) => { answer = res; }));
  const bridge = { on: () => () => undefined, request } as unknown as Bridge;
  const door = otherAppDoor(bridge, { app: "ohmail", other: "unknown" });
  const signals = {
    wake: { subscribe: (listener: (reason: "foreground") => void) => {
      foreground = () => listener("foreground");
      return () => undefined;
    } },
    online: { subscribe: () => () => undefined, read: () => true },
  } as unknown as PhoneSignals;
  const Switch = companionSwitch(door, "android", signals, offered);
  render(
    <TextProvider locale="en" timeZone="UTC" messages={{ ...frame, ...phone } as Messages}>
      <Switch kind="round" />
    </TextProvider>,
  );
  return {
    press: () => fireEvent.click(screen.getByRole("button", { name: "Calendar" })),
    resolve: (went: OpenAnswer["went"]) => act(() => { answer({ went }); }),
    toForeground: () => act(async () => foreground()),
    opens: () => request.mock.calls.filter(([kind]) => kind === "switch.open").length,
  };
}

it("keeps the store question closed when the offer returns while a press is still pending", async () => {
  const offered = vi.fn().mockResolvedValueOnce(true)
    .mockResolvedValueOnce(false)
    .mockResolvedValueOnce(true)
    .mockResolvedValue(null);
  const w = stand(offered);
  await screen.findByRole("button", { name: "Calendar" });
  w.press();
  await w.toForeground();
  expect(screen.queryByRole("button", { name: "Calendar" })).toBeNull();
  w.resolve("absent");
  await w.toForeground();
  expect(screen.queryByRole("button", { name: "Calendar" })).not.toBeNull();
  expect(screen.queryByRole("button", { name: "Cancel" })).toBeNull();
  expect(w.opens()).toBe(1);
});

it("shows Cancel again on a press while Android still holds absent, and a null refresh keeps it", async () => {
  const offered = vi.fn().mockResolvedValue(true);
  const w = stand(offered);
  await screen.findByRole("button", { name: "Calendar" });
  w.press();
  w.resolve("absent");
  fireEvent.click(await screen.findByRole("button", { name: "Cancel" }));
  w.press();
  expect(await screen.findByRole("button", { name: "Cancel" })).not.toBeNull();
  await w.toForeground();
  expect(screen.queryByRole("button", { name: "Cancel" })).not.toBeNull();
});