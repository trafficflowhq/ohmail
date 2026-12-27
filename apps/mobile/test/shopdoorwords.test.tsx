/** @vitest-environment jsdom */
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { TextProvider, type Messages } from "@ohmail/app/text";
import frameEn from "../../../packages/app/messages/frame.en.json" with { type: "json" };
import phoneEn from "../../../packages/app/messages/phone.en.json" with { type: "json" };
import frameDe from "../../../packages/app/messages/frame.de.json" with { type: "json" };
import phoneDe from "../../../packages/app/messages/phone.de.json" with { type: "json" };
import { companionSwitch } from "../web/src/companion-switch";
import { otherAppDoor } from "../web/src/other-app";
import type { Bridge } from "../web/src/bridge";
import type { PhoneSignals } from "../web/src/signals";

afterEach(cleanup);

const signals = {
  wake: { subscribe: () => () => undefined },
  online: { subscribe: () => () => undefined, read: () => true },
} as unknown as PhoneSignals;

function mount(request: ReturnType<typeof vi.fn>, os: "ios" | "android", locale: "en" | "de") {
  const bridge = { on: () => () => undefined, request } as unknown as Bridge;
  const door = otherAppDoor(bridge, { app: "ohcal", other: "absent" });
  const Switch = companionSwitch(door, os, signals, async () => true);
  render(
    <TextProvider locale={locale} timeZone="UTC"
      messages={{ ...(locale === "de" ? frameDe : frameEn), ...(locale === "de" ? phoneDe : phoneEn) } as Messages}>
      <Switch kind="round" />
    </TextProvider>,
  );
}

it("on an english iPhone the store failure names the App Store, not the app", async () => {
  const request = vi.fn()
    .mockResolvedValueOnce({ went: "absent" })
    .mockResolvedValueOnce({ opened: false });
  mount(request, "ios", "en");
  fireEvent.click(screen.getByRole("button", { name: "Mail" }));
  expect(await screen.findByText("This phone could not open the app.")).not.toBeNull();
  fireEvent.click(await screen.findByRole("button", { name: "Open the App Store" }));
  expect(await screen.findByText("The App Store could not be opened.")).not.toBeNull();
  expect(screen.queryByText("This phone could not open the app.")).toBeNull();
  expect(request.mock.calls.filter(([kind]) => kind === "switch.store")).toHaveLength(1);
});

it("on a german Android the store failure names Google Play, and a later success closes the question", async () => {
  let refuse!: (reason: Error) => void;
  const held = new Promise<{ opened: boolean }>((_, reject) => {
    refuse = reject;
  });
  const request = vi.fn().mockReturnValueOnce(held).mockResolvedValueOnce({ opened: true });
  mount(request, "android", "de");
  fireEvent.click(screen.getByRole("button", { name: "Mail" }));
  expect(await screen.findByRole("dialog")).not.toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "Google Play öffnen" }));
  await act(async () => {
    refuse(new Error("the store call fails"));
    await held.catch(() => undefined);
  });
  expect(screen.getByText("Google Play konnte nicht geöffnet werden.")).not.toBeNull();
  expect(screen.queryByText("Dieses Handy konnte die App nicht öffnen.")).toBeNull();
  await act(async () => {
    fireEvent.click(screen.getByRole("button", { name: "Google Play öffnen" }));
  });
  expect(screen.queryByRole("dialog")).toBeNull();
  expect(request.mock.calls.filter(([kind]) => kind === "switch.store")).toHaveLength(2);
});