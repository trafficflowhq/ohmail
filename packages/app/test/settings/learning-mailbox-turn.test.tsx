/** @vitest-environment jsdom */
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import type { ScreenerLearningView } from "@ohmail/wire";
import { LearningControls } from "../../src/settings/screener/LearningControls.js";
import { TextProvider } from "../../src/text/index.js";
import en from "../../messages/settings-screener.en.json" with { type: "json" };
import { WORDS } from "../screener/screener-world.js";

const view = (mailboxId: string): ScreenerLearningView => ({
  enabled: true,
  aiEnabled: true,
  notice: true,
  text: mailboxId,
  updatedAt: null,
  lessons: [],
});
const read = vi.fn(async (mailboxId: string) => view(mailboxId));
let settle!: (fresh: ScreenerLearningView) => void;
let refuse!: (why: Error) => void;
const change = vi.fn(
  () =>
    new Promise<ScreenerLearningView>((yes, no) => {
      settle = yes;
      refuse = no;
    }),
);
const trees = (mailboxes: readonly { id: string; label: string }[]) => (
  <TextProvider locale="en" messages={{ ...WORDS.en, ...en }} timeZone="UTC">
    <LearningControls learning={{ metered: false, mailboxes, read, change }} />
  </TextProvider>
);
const pine = [{ id: "pine", label: "Pine" }];
const oak = [{ id: "oak", label: "Oak" }];
afterEach(cleanup);

function okButton(): HTMLButtonElement {
  return screen.getByRole("button", { name: en.settingsScreener.learning.ok }) as HTMLButtonElement;
}

it.each(["kept", "refused"])("keeps Oak's controls when Pine's late acknowledgement is %s", async (way) => {
  const first = render(trees(pine));
  expect(await screen.findByText("pine")).toBeTruthy();
  const pressed = okButton();
  expect(pressed.disabled).toBe(false);
  fireEvent.click(pressed);
  first.rerender(trees(oak));
  expect(await screen.findByText("oak")).toBeTruthy();
  expect(okButton().disabled).toBe(false);
  await act(async () => {
    if (way === "kept") settle(view("pine"));
    else refuse(new Error("late"));
  });
  expect(screen.getByText("oak")).toBeTruthy();
  expect(okButton().disabled).toBe(false);
  expect(screen.queryByText(en.settingsScreener.learning.failed)).toBeNull();
});

it("keeps the failure and Pine when its acknowledgement is refused", async () => {
  render(trees(pine));
  expect(await screen.findByText("pine")).toBeTruthy();
  fireEvent.click(okButton());
  await act(async () => refuse(new Error("offline")));
  expect(screen.getByText("pine")).toBeTruthy();
  expect(screen.getByText(en.settingsScreener.learning.failed)).toBeTruthy();
  expect(okButton().disabled).toBe(false);
});
