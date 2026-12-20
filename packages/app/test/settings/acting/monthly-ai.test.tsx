/** @vitest-environment jsdom */
import { cleanup, fireEvent, screen } from "@testing-library/react";
import { afterEach, beforeAll, expect, it, vi } from "vitest";
import { AiPane } from "../../../src/settings/ai/index.js";
import { NeedsActionSheet } from "../../../src/settings/needs-action/index.js";
import { drawn } from "./words.js";

beforeAll(AiPane.preload);
afterEach(cleanup);
const model = { enabled: true, noModel: false, problem: null, toggle: vi.fn() };
const usage = {
  metered: true,
  amounts: { action: 1, actionStreams: 4, actionScreened: 2, draft: 3 },
  setup: 2,
  since: new Date(Date.UTC(2026, 9, 15, 12)).toISOString(),
};
it("keeps screening credits separate and links Action to the breakdown even when off", async () => {
  const openAiSettings = vi.fn();
  const read = async () => ({ on: false, aiEnabled: true, aiUnavailable: null, excluded: [], recent: [] });
  drawn(
    <NeedsActionSheet usage={usage} needsAction={{ read, change: read, metered: true, openAiSettings }} />,
  );
  fireEvent.click(await screen.findByRole("button", { name: /7 credits since .*15/ }));
  expect(openAiSettings).toHaveBeenCalledOnce();
  cleanup();
  drawn(<AiPane model={model} noModelSaid="" usage={usage} credits={{ remaining: 90, total: 100 }} />);
  expect(screen.getByText("10 credits used")).toBeTruthy();
  expect(screen.getByText(/Since .*15/)).toBeTruthy();
  expect(screen.getByText("Action · News and Receipts")).toBeTruthy();
  expect(screen.getByText("Action · Screened out")).toBeTruthy();
  expect(screen.getByText("Action checks")).toBeTruthy();
  expect(screen.getByText("4 · 40%")).toBeTruthy();
  expect(screen.getByText("90 of 100 left")).toBeTruthy();
  expect(screen.getByText("2 credits")).toBeTruthy();
});

it("counts calls without prices on an unmetered server", () => {
  drawn(<AiPane model={model} noModelSaid="" usage={{ metered: false, amounts: { workflow: 3 } }} />);
  expect(screen.getByText("This month")).toBeTruthy();
  expect(screen.getByText("3 calls")).toBeTruthy();
  expect(document.body.textContent).not.toMatch(/credit/i);
});

it("shows the empty period and a dated renewal in German", () => {
  const renewsAt = new Date(Date.UTC(2027, 0, 1)).toISOString();
  drawn(
    <AiPane
      model={model}
      noModelSaid=""
      usage={{ metered: true, amounts: {}, since: usage.since, renewsAt }}
    />,
    "de",
  );
  expect(screen.getByText("Keine KI genutzt.")).toBeTruthy();
  expect(screen.getByText(/Neue Credits am/)).toBeTruthy();
});

it("keeps older Action checks combined and dates only metered checks", async () => {
  const read = async () => ({ on: false, aiEnabled: true, aiUnavailable: null, excluded: [], recent: [] });
  const needsAction = { read, change: read, metered: false, openAiSettings: vi.fn() };
  const monthly = { metered: false, amounts: { action: 2 } };
  drawn(<AiPane model={model} noModelSaid="" usage={monthly} />);
  expect(screen.getByText("Action checks")).toBeTruthy();
  expect(screen.queryByText(/Action ·/)).toBeNull();
  cleanup();
  drawn(<NeedsActionSheet usage={monthly} needsAction={needsAction} />);
  expect(await screen.findByRole("button", { name: /2 checks this month/ })).toBeTruthy();
  cleanup();
  drawn(<NeedsActionSheet usage={usage} needsAction={{ ...needsAction, metered: true }} />, "de");
  expect(await screen.findByRole("button", { name: /7 Credits seit 15/ })).toBeTruthy();
});

it("splits whole percentages across functions and keeps screening setup outside the total", () => {
  const amounts = { workflow: 1, propose: 1, classify_ingest: 1 };
  const { container } = drawn(<AiPane model={model} noModelSaid="" usage={{ ...usage, amounts }} />);
  expect(screen.getByText("3 credits used")).toBeTruthy();
  expect(screen.getByText("Drafts from workflows")).toBeTruthy();
  expect(screen.getByText("Workflow suggestions")).toBeTruthy();
  expect(screen.getByText("Mail sorting")).toBeTruthy();
  expect(screen.getByText("Screener · separate budget")).toBeTruthy();
  expect(screen.getByText("1 · 34%")).toBeTruthy();
  expect(screen.getAllByText("1 · 33%")).toHaveLength(2);
  const bars = Array.from(container.querySelectorAll("progress"));
  expect(bars.map((bar) => [bar.value, bar.max])).toEqual([
    [1, 3],
    [1, 3],
    [1, 3],
  ]);
});
