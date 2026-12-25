/** @vitest-environment jsdom */
/**
 * The view switch under a reader's hand: switch views, narrow the screen into the capsule, change
 * language, come back wide. What must never drift is the WORD: the wide form is three named
 * segments with one taken and a key said to no ear but the machine's, the narrow form is one
 * capsule named by the view the reader is in, and the key never rides along in the button's name.
 */
import { afterEach, describe, expect, it } from "vitest";
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { ViewSwitch } from "@ohmail/ui/calendar";

afterEach(cleanup);

const VIEWS = {
  en: [
    { value: "d", label: "Day", keyHint: "1", shortcut: "1" },
    { value: "w", label: "Week", keyHint: "2", shortcut: "2" },
    { value: "m", label: "Month", keyHint: "3", shortcut: "3" },
  ],
  de: [
    { value: "d", label: "Tag", keyHint: "1", shortcut: "1" },
    { value: "w", label: "Woche", keyHint: "2", shortcut: "2" },
    { value: "m", label: "Monat", keyHint: "3", shortcut: "3" },
  ],
} as const;
const GROUP = { en: "View", de: "Ansicht" } as const;
const ORDER = ["d", "w", "m"] as const;
type Locale = keyof typeof GROUP;
type ViewValue = (typeof ORDER)[number];

/** What the test believes the screen holds. The component is painted from this alone. */
type Oracle = { value: ViewValue; locale: Locale; compact: boolean; menuOpen: boolean };

let oracle: Oracle;
let ui: ReturnType<typeof render> | null = null;
let changes: ViewValue[] = [];
let opens = 0;

const paint = () => {
  const element = (
    <ViewSwitch
      label={GROUP[oracle.locale]}
      views={VIEWS[oracle.locale]}
      value={oracle.value}
      onChange={(view) => {
        changes.push(view);
      }}
      compact={oracle.compact}
      menuOpen={oracle.menuOpen}
      onOpen={() => {
        opens += 1;
      }}
    />
  );
  // RTL 16's rerender returns nothing, so the result is kept only from the first render.
  if (ui) {
    ui.rerender(element);
  } else {
    ui = render(element);
  }
};

/** The draw the plan names: seeds 1 through 12, x restarting at each seed. */
const draw = (rng: { x: number }, n: number): number => {
  rng.x = (Math.imul(1664525, rng.x) + 1013904223) >>> 0;
  return Math.floor((rng.x / 4294967296) * n);
};

const labelOf = (locale: Locale, value: ViewValue): string =>
  VIEWS[locale].find((view) => view.value === value)!.label;

/** Wide: three named buttons, one taken, each key said only as aria-keyshortcuts. */
const checkWide = (ctx: string) => {
  const groups = screen.queryAllByRole("group", { name: GROUP[oracle.locale] });
  expect(groups, ctx).toHaveLength(1);
  const group = groups[0];
  expect(within(group).getAllByRole("button"), ctx).toHaveLength(3);
  const pressed = within(group).getAllByRole("button", { pressed: true });
  expect(pressed, ctx).toHaveLength(1);
  const taken = pressed[0];
  expect(taken.getAttribute("aria-keyshortcuts"), ctx).toBe(
    VIEWS[oracle.locale].find((view) => view.value === oracle.value)!.shortcut,
  );
  for (const view of VIEWS[oracle.locale]) {
    const named = within(group).queryAllByRole("button", { name: view.label });
    expect(named, ctx).toHaveLength(1);
  }
  // The hint is drawn for the eye alone; no button may carry a digit in its name.
  expect(screen.queryAllByRole("button", { name: /\d/ }), ctx).toHaveLength(0);
};

/** Compact: one capsule named by the view the reader is in, with the menu's state on it. */
const checkCompact = (ctx: string) => {
  const buttons = screen.getAllByRole("button");
  expect(buttons, ctx).toHaveLength(1);
  const named = screen.queryAllByRole("button", { name: labelOf(oracle.locale, oracle.value) });
  expect(named, ctx).toHaveLength(1);
  expect(buttons[0].getAttribute("aria-haspopup"), ctx).toBe("menu");
  expect(buttons[0].getAttribute("aria-expanded"), ctx).toBe(oracle.menuOpen ? "true" : "false");
};

describe("the view switch keeps its words as the screen narrows", () => {
  it("starts wide on week: one taken segment named by its word alone, and a click is one callback", () => {
    oracle = { value: "w", locale: "en", compact: false, menuOpen: false };
    paint();
    const pressed = screen.getAllByRole("button", { pressed: true });
    expect(pressed).toHaveLength(1);
    expect(pressed[0].getAttribute("aria-keyshortcuts")).toBe("2");
    expect(screen.queryAllByRole("button", { name: /\d/ })).toHaveLength(0);

    fireEvent.click(screen.getByRole("button", { name: "Month" }));
    expect(changes).toEqual(["m"]);
    oracle.value = "m";
    paint();
    expect(screen.getAllByRole("button", { pressed: true })).toHaveLength(1);
    expect(screen.getByRole("button", { name: "Month" }).getAttribute("aria-pressed")).toBe("true");
  });

  it("survives twelve seeds of locale, width, click and menu-pick draws with both forms honest", () => {
    for (let seed = 1; seed <= 12; seed += 1) {
      cleanup();
      ui = null;
      changes = [];
      opens = 0;
      const rng = { x: seed };
      oracle = { value: "w", locale: "en", compact: false, menuOpen: false };
      paint();
      checkWide(`seed ${seed} at the start`);

      for (let step = 1; step <= 20; step += 1) {
        const ctx = `seed ${seed} step ${step}`;
        const action = draw(rng, 4);
        if (action === 0) {
          oracle.locale = draw(rng, 2) === 0 ? "en" : "de";
          paint();
        } else if (action === 1) {
          oracle.compact = draw(rng, 2) === 1;
          if (!oracle.compact) {
            // Leaving the compact form closes the menu.
            oracle.menuOpen = false;
          }
          paint();
        } else if (action === 2) {
          if (oracle.compact) {
            const seen = opens;
            const seenChanges = changes.length;
            fireEvent.click(screen.getAllByRole("button")[0]);
            // Opening the capsule calls the open only — never a view change.
            expect(opens, ctx).toBe(seen + 1);
            expect(changes, ctx).toHaveLength(seenChanges);
            oracle.menuOpen = true;
            paint();
          } else {
            const pick = ORDER[draw(rng, 3)];
            const before = changes.length;
            fireEvent.click(screen.getByRole("button", { name: labelOf(oracle.locale, pick) }));
            expect(changes, ctx).toHaveLength(before + 1);
            expect(changes[before], ctx).toBe(pick);
            // The app answers with the new view; the test rerenders it, as an app would.
            oracle.value = pick;
            paint();
          }
        } else {
          const pick = ORDER[draw(rng, 3)];
          if (oracle.menuOpen) {
            // A menu pick is modelled by rerendering the value; it changes no callback.
            const seenOpens = opens;
            expect(changes, ctx).toHaveLength(changes.length);
            expect(opens, ctx).toBe(seenOpens);
            oracle.value = pick;
            oracle.menuOpen = false;
            paint();
          }
        }
        if (oracle.compact) {
          checkCompact(ctx);
        } else {
          checkWide(ctx);
        }
      }
    }
  });
});
