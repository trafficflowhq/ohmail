/** @vitest-environment jsdom */
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { TextProvider, type Messages } from "@ohmail/app/text";
import frame from "../../../packages/app/messages/frame.en.json" with { type: "json" };
import phone from "../../../packages/app/messages/phone.en.json" with { type: "json" };
import type { ShellEvent } from "../src/shell/bridge-kinds";
import { companionSwitch } from "../web/src/companion-switch";
import { otherAppDoor } from "../web/src/other-app";
import type { Bridge } from "../web/src/bridge";
import type { PhoneSignals } from "../web/src/signals";

afterEach(cleanup);

const mail = { name: "Mail" };
const store = { name: "Open Google Play" };

function world() {
  const listeners = new Set<(e: ShellEvent) => void>();
  let release: (answer: { went: "opened" | "absent" }) => void = () => {};
  const answers = new Promise<{ went: "opened" | "absent" }>((resolve) => {
    release = resolve;
  });
  const bridge = {
    request: () => answers,
    on: (handle: (e: ShellEvent) => void) => (listeners.add(handle), () => listeners.delete(handle)),
  } as unknown as Bridge;
  const door = otherAppDoor(bridge, { app: "ohcal", other: "here" });
  const get = vi.spyOn(door, "get").mockResolvedValue(true);
  const signals = {
    wake: { subscribe: () => () => undefined },
    online: { subscribe: () => () => undefined, read: () => true },
  } as unknown as PhoneSignals;
  const Switch = companionSwitch(door, "android", signals, async () => null);
  render(
    <TextProvider locale="en" timeZone="UTC" messages={{ ...frame, ...phone } as Messages}>
      <Switch kind="round" />
    </TextProvider>,
  );
  const send = (e: ShellEvent) => {
    for (const l of listeners) l(e);
  };
  return { door, get, send, resolve: (went: "opened" | "absent") => release({ went }) };
}

it("keeps the store question closed when the app confirms itself installed during the switch", async () => {
  const { door, get, send, resolve } = world();
  await act(async () => {
    fireEvent.click(screen.getByRole("button", mail));
    send({ type: "other", state: "here" });
    resolve("absent");
  });
  expect(door.state.read()).toBe("here");
  expect(screen.queryByRole("button", store)).toBeNull();
  expect(get).not.toHaveBeenCalled();
});

it("still opens the store question when the app never confirms during the switch", async () => {
  const { door, resolve } = world();
  await act(async () => {
    fireEvent.click(screen.getByRole("button", mail));
    resolve("absent");
  });
  expect(door.state.read()).toBe("absent");
  expect(await screen.findByRole("button", store)).not.toBeNull();
});