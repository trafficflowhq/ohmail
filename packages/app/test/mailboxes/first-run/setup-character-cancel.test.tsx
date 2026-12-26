/** @vitest-environment jsdom */
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { FirstRunAbout, FirstRunGround } from "@ohmail/app-logic/mailboxes/first-run/ground";
import type { FrameHost } from "../../../src/frame/contract.js";
import { Frame } from "../../../src/frame/Frame.js";
import { NONE, type FirstRunWire } from "../../../src/host/index.js";
import { firstRunStage, type FirstRunSlots } from "../../../src/mailboxes/first-run/index.js";
import { TextProvider } from "../../../src/text/index.js";
import frame from "../../../messages/frame.en.json" with { type: "json" };
import screener from "../../../messages/screener.en.json" with { type: "json" };
import { fakeHost, NO_ENGINE } from "../../support/fake-host.js";
import { fakeAddress } from "../../support/fake-window.js";
import { O, WORDS, fakeDoor } from "../connect/support.js";

/** An Escape that ends a character candidate belongs to the input method, not to the run; an ordinary one still asks. */
const MESSAGES = { ...WORDS, ...frame, ...screener } as never;
const settle = (): Promise<void> => act(async () => {});
const setup = () => screen.getByRole("button", { name: O.setupMenu });
const press = (name: RegExp): void => {
  const button = screen.queryByRole("button", { name });
  if (button) return fireEvent.click(button);
  fireEvent.click(setup());
  fireEvent.click(screen.getByRole("menuitem", { name }));
};
const words = (text: string): RegExp => new RegExp(`^${text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}`);
const ABOUT: FirstRunAbout = {
  queuedSenders: 0,
  pull: { screened: 0, history: 0, pulled: 0, whole: false },
  sender: null,
  queueSettling: false,
  rereadQueue: async () => {},
};
const GROUND: FirstRunGround = {
  rows: [],
  account: { onboardingCompletedAt: null },
  accountOrganizer: null,
  about: () => ABOUT,
  refresh: async () => {},
  drawn: () => {},
};
beforeEach(() => {
  sessionStorage.clear();
  Element.prototype.animate ??= () => ({ cancel() {} }) as unknown as Animation;
});
afterEach(cleanup);

it("leaves the address field to its composing keys and asks only on an ordinary Escape", async () => {
  const verbs: FirstRunWire = {
    ai: "unset",
    probeMessage: () => null,
    organize: vi.fn(async () => "stored"),
    complete: vi.fn(async () => {}),
    setAiEnabled: vi.fn(async () => {}),
  };
  const slots: FirstRunSlots = {
    factor: NONE,
    pair: NONE,
    aiProvider: NONE,
    calendar: NONE,
    ground: () => GROUND,
  };
  const made = fakeHost({
    engine: NO_ENGINE,
    service: "self",
    scope: "acct-1",
    stages: { firstRun: firstRunStage(slots) },
    address: fakeAddress("#/first-run"),
  });
  const host: FrameHost = {
    ...made.host,
    capabilities: { ...made.host.capabilities, firstRunDoor: "selfhost" },
    wires: { ...made.host.wires, firstRun: verbs, connect: fakeDoor().door },
  };
  render(
    <TextProvider locale="en" messages={MESSAGES} timeZone="UTC">
      <Frame host={host} />
    </TextProvider>,
  );
  press(words(O.welcomeStart));
  await settle();
  fireEvent.click(screen.getByRole("button", { name: "Gmail" }));
  const box = screen.getByRole("textbox", { name: O.address });
  box.focus();
  /* A character candidate ending: the run stays open, the keys stay in the field. */
  fireEvent.keyDown(box, { key: "Escape", isComposing: true });
  await settle();
  expect(screen.queryByRole("dialog", { name: O.cancel })).toBeNull();
  expect(document.activeElement).toBe(box);
  fireEvent.keyDown(box, { key: "Escape", keyCode: 229 });
  await settle();
  expect(screen.queryByRole("dialog", { name: O.cancel })).toBeNull();
  expect(document.activeElement).toBe(box);

  /* An ordinary Escape in the field still asks, as everywhere else. */
  fireEvent.keyDown(box, { key: "Escape", keyCode: 27 });
  await settle();
  expect(screen.getAllByRole("dialog", { name: O.cancel })).toHaveLength(1);
});
