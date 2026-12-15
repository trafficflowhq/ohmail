/** @vitest-environment jsdom */
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { LearningControls } from "../../../packages/app/src/settings/screener/LearningControls.js";
import { TextProvider } from "@ohmail/app/text";
import en from "../messages/en.json";

afterEach(cleanup);

it("explains the unavailable model for each mailbox and enables learning when configured", async () => {
  let configured = false;
  let aiEnabled = true;
  const read = vi.fn(async () => ({
    aiEnabled,
    aiUnavailable: configured ? null : ("no_model" as const),
    enabled: false,
    notice: false,
    text: "",
    updatedAt: null,
    lessons: [],
  }));
  const openAiSettings = vi.fn();
  const learning = {
    read,
    change: read,
    metered: false,
    openAiSettings,
    mailboxes: [{ id: "cedar", label: "Cedar" }, { id: "maple", label: "Maple" }],
  };
  const controls = () => render(
    <TextProvider locale="en" messages={en} timeZone="UTC">
      <LearningControls learning={learning} />
    </TextProvider>,
  );
  const view = controls();
  const switchName = "Learn from my choices";
  const reason = "Ask your server administrator to connect an AI model so the Screener can learn from your choices.";
  const choose = (label: string) => {
    fireEvent.click(screen.getByRole("button", { name: "Cedar · Mailbox" }));
    const menu = screen.getByRole("menu", { name: "Mailbox" });
    fireEvent.click(within(menu).getByRole("menuitemradio", { name: label }));
  };
  expect(await screen.findByRole("switch", { name: switchName })).toHaveProperty("disabled", true);
  expect(screen.getByText(reason)).toBeTruthy();
  expect(screen.queryByRole("button", { name: "Open AI settings." })).toBeNull();

  choose("Maple");
  expect(await screen.findByRole("switch", { name: switchName })).toHaveProperty("disabled", true);
  expect(screen.getByText(reason)).toBeTruthy();
  expect(read).toHaveBeenLastCalledWith("maple");

  configured = true;
  view.unmount();
  const configuredView = controls();
  expect(await screen.findByRole("switch", { name: switchName })).toHaveProperty("disabled", false);
  expect(screen.queryByText(reason)).toBeNull();
  choose("Maple");
  expect(await screen.findByRole("switch", { name: switchName })).toHaveProperty("disabled", false);

  aiEnabled = false;
  configuredView.unmount();
  controls();
  expect(await screen.findByRole("switch", { name: switchName })).toHaveProperty("disabled", true);
  expect(screen.getByText("Turn on AI to let the Screener learn from your choices.")).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "Open AI settings." }));
  expect(openAiSettings).toHaveBeenCalledOnce();
});
