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

/** Two search hits, each in its own day group inside the calendar view, and one agenda row beside them. */
function build() {
  root = document.createElement("div");
  const view = document.createElement("div");
  view.className = "cal-body-view";
  const hits = [0, -1].map((stop) => {
    const section = document.createElement("section");
    const row = document.createElement("div");
    row.className = "oh-erow";
    row.dataset.stop = "";
    row.tabIndex = stop;
    section.append(row);
    view.append(section);
    return row;
  });
  const panel = document.createElement("div");
  panel.dataset.agendaPanel = "";
  const panelRow = document.createElement("div");
  panelRow.className = "oh-erow";
  panelRow.dataset.stop = "";
  panelRow.tabIndex = 0;
  panel.append(panelRow);
  root.append(view, panel);
  document.body.append(root);
  return { hits, panelRow };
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

describe("search results beside the agenda panel", () => {
  it("keeps still at the outer edge of each list instead of crossing over", () => {
    const { hits, panelRow } = build();
    render();
    hits[1].focus();
    press("j");
    expect(document.activeElement).toBe(hits[1]);
    panelRow.focus();
    press("k");
    expect(document.activeElement).toBe(panelRow);
  });

  it("steps from one search hit to the next across the day groups", () => {
    const { hits } = build();
    render();
    hits[0].focus();
    press("j");
    expect(document.activeElement).toBe(hits[1]);
  });
});
