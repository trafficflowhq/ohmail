/** @vitest-environment jsdom */
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import type { ScreenerLearningView } from "@ohmail/wire";
import { LearningControls } from "../../src/settings/screener/LearningControls.js";
import { TextProvider } from "../../src/text/index.js";
import en from "../../messages/settings-screener.en.json" with { type: "json" };
import { WORDS } from "../screener/screener-world.js";

const view = (mailboxId: string): ScreenerLearningView => ({
  enabled: false,
  aiEnabled: true,
  notice: false,
  text: mailboxId,
  updatedAt: null,
  lessons: [],
});
const read = vi.fn(async (_mailboxId: string) => view("pine"));
const change = vi.fn(async () => view("pine"));
const trees = (
  mailboxes: readonly { id: string; label: string }[],
  reads: (mailboxId: string) => Promise<ScreenerLearningView>,
) => (
  <TextProvider locale="en" messages={{ ...WORDS.en, ...en }} timeZone="UTC">
    <LearningControls learning={{ metered: false, mailboxes, read: reads, change }} />
  </TextProvider>
);
const pine = [{ id: "pine", label: "Pine" }];
afterEach(() => {
  cleanup();
  read.mockClear();
  change.mockClear();
});

it("warns when the read gives an incomplete view", async () => {
  const incomplete = { enabled: true } as unknown as ScreenerLearningView;
  const incompleteRead = vi.fn(async () => Promise.resolve(incomplete));
  render(trees(pine, incompleteRead));
  expect(await screen.findByText(en.settingsScreener.learning.failed)).toBeTruthy();
  expect(screen.queryByRole("switch")).toBeNull();
  expect(change).not.toHaveBeenCalled();
});

it("shows an unchecked switch without a warning for a valid disabled view", async () => {
  const settled = vi.fn(async () => Promise.resolve(view("pine")));
  render(trees(pine, settled));
  const control = await screen.findByRole("switch");
  expect(control.getAttribute("aria-checked")).toBe("false");
  expect(screen.queryByText(en.settingsScreener.learning.failed)).toBeNull();
});
