/** @vitest-environment jsdom */
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { LearningControls } from "../../src/settings/screener/LearningControls.js";
import { TextProvider } from "../../src/text/index.js";
import en from "../../messages/settings-screener.en.json" with { type: "json" };
import { WORDS, modelOf, mountPlace } from "./screener-world.js";

const state = { enabled: true, aiEnabled: true, notice: true, text: "", updatedAt: null, lessons: [] };
const learning = {
  metered: false,
  mailboxes: [
    { id: "pine", label: "Pine" },
    { id: "oak", label: "Oak" },
  ],
  read: vi.fn(async () => state),
  change: vi.fn(async () => state),
};
vi.mock("../../src/settings/screener/useLearningSettings.js", () => ({
  useScreenerLearningSettings: () => learning,
}));
afterEach(cleanup);

it("clears a mailbox's learning error when another mailbox loads", async () => {
  learning.read.mockRejectedValueOnce(new Error("offline"));
  render(
    <TextProvider locale="en" messages={{ ...WORDS.en, ...en }} timeZone="UTC">
      <LearningControls learning={learning} />
    </TextProvider>,
  );
  const error = en.settingsScreener.learning.failed;
  expect(await screen.findByText(error)).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "Pine · Mailbox" }));
  fireEvent.click(screen.getByRole("menuitemradio", { name: "Oak" }));
  expect(await screen.findByRole("switch")).toBeTruthy();
  expect(screen.queryByText(error)).toBeNull();
});

it("keeps the learning notice on Waiting when switching to Spam", async () => {
  Object.assign(WORDS.en, en);
  mountPlace(modelOf({ flushes: 0 }));
  expect(await screen.findByRole("button", { name: "OK" })).toBeTruthy();
  const sections = screen.getByRole("group", { name: "Screener sections" });
  fireEvent.click(within(sections).getByRole("button", { name: /^Spam/ }));
  expect(screen.queryByRole("button", { name: "OK" })).toBeNull();
});

it("reports a failed learning acknowledgement and retries only the outstanding mailbox", async () => {
  Object.assign(WORDS.en, en);
  learning.change.mockRejectedValueOnce(new Error("offline"));
  mountPlace(modelOf({ flushes: 0 }));
  fireEvent.click(await screen.findByRole("button", { name: "OK" }));
  expect(await screen.findByText("We couldn’t save your acknowledgement. Try again.")).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "OK" }));
  expect(learning.change.mock.calls).toHaveLength(3);
  expect(learning.change).toHaveBeenLastCalledWith("pine", { kind: "notice" });
});

it("keeps a delayed acknowledgement failure and its retry across a return to Waiting", async () => {
  Object.assign(WORDS.en, en);
  learning.change.mockClear();
  learning.read.mockClear();
  let fail!: () => void;
  learning.change.mockImplementationOnce(
    () =>
      new Promise((_, reject) => {
        fail = () => reject(new Error("offline"));
      }),
  );
  mountPlace(modelOf({ flushes: 0 }));
  fireEvent.click(await screen.findByRole("button", { name: "OK" }));
  const sections = within(screen.getByRole("group", { name: "Screener sections" }));
  fireEvent.click(sections.getByRole("button", { name: /^Spam/ }));
  await act(async () => fireEvent.click(sections.getByRole("button", { name: /^Waiting/ })));
  expect(learning.read).toHaveBeenCalledTimes(4);
  await act(async () => fail());
  expect(screen.getByText("We couldn’t save your acknowledgement. Try again.")).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "OK" }));
  expect(learning.change.mock.calls).toHaveLength(3);
  expect(learning.change).toHaveBeenLastCalledWith("pine", { kind: "notice" });
});
