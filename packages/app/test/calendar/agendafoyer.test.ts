/** @vitest-environment jsdom */
import { cleanup, renderHook } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { readerZones } from "@ohmail/app-logic/calendar";
import { useEventBrowse } from "../../src/calendar/use-event-browse.js";

const mock = vi.hoisted(() => ({
  bindings: [] as { chord: string; group: string; run: (event: KeyboardEvent) => void }[],
}));

vi.mock("@ohmail/app-logic/keys", () => ({
  useKeyBindings: (bindings: typeof mock.bindings, group: string) => {
    for (const b of bindings) mock.bindings.push({ ...b, group });
  },
}));
vi.mock("../../src/calendar/patterns.js", () => ({ useMailPatterns: () => true }));
vi.mock("../../src/frame/commands.js", () => ({
  useFrame: () => ({ commands: { go: vi.fn(), event: vi.fn() } }),
}));
vi.mock("../../src/text/index.js", () => ({ useText: () => (key: string) => key }));

const input = {
  where: { place: "calsearch", today: "2026-12-27" },
  route: { open: null, words: { panel: "agenda", q: "Workshop" } },
  keysHere: true,
  zone: "UTC",
  zones: readerZones(),
  events: [],
  panelOn: true,
} as unknown as Parameters<typeof useEventBrowse>[0];

let root: HTMLElement | undefined;

afterEach(() => {
  cleanup();
  root?.remove();
});

/** One search hit in the calendar view, and beside it the agenda panel with its Close button and a row. */
function build() {
  root = document.createElement("div");
  const view = document.createElement("div");
  view.className = "cal-body-view";
  const hit = document.createElement("div");
  hit.className = "oh-erow";
  hit.dataset.stop = "";
  hit.tabIndex = 0;
  const panel = document.createElement("div");
  panel.dataset.agendaPanel = "";
  const close = document.createElement("button");
  close.type = "button";
  const panelRow = document.createElement("div");
  panelRow.className = "oh-erow";
  panelRow.dataset.stop = "";
  panelRow.tabIndex = 0;
  panel.append(close, panelRow);
  view.append(hit, panel);
  root.append(view);
  document.body.append(root);
  return { hit, close, panelRow };
}

function render() {
  mock.bindings.length = 0;
  renderHook(() => useEventBrowse(input));
}

function press(chord: string) {
  const binding = mock.bindings.find((b) => b.group === "view" && b.chord === chord);
  expect(binding).toBeDefined();
  const event = new KeyboardEvent("keydown", { key: chord });
  // A dispatched event carries its target; walkList finds the document through it.
  root!.dispatchEvent(event);
  binding?.run(event);
}

describe("the agenda panel's Close button beside the search", () => {
  it("j steps from Close into the panel row, not to the search hit", () => {
    const { panelRow, close } = build();
    render();
    close.focus();
    press("j");
    expect(document.activeElement).toBe(panelRow);
  });

  it("k stays on the panel row", () => {
    const { panelRow } = build();
    render();
    panelRow.focus();
    press("k");
    expect(document.activeElement).toBe(panelRow);
  });
});
