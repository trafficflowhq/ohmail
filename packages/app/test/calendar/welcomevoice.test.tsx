/** @vitest-environment jsdom */
import type { ReactNode } from "react";
import { act, cleanup, fireEvent, render } from "@testing-library/react";
import { afterEach, expect, it, vi, type ComponentProps } from "vitest";
import { CalendarFirstStep } from "../../src/calendar/CalendarFirstStep.js";
import { Summary } from "../../src/mailboxes/first-run/Summary.js";

const report = vi.hoisted(() => vi.fn());
const state = vi.hoisted(() => ({ lang: "en", products: "calendar" as "calendar" | "both" }));
const saves = vi.hoisted(() => {
  const ends: ((ok: boolean) => void)[] = [];
  return { ends, save: () => new Promise<boolean>((resolve) => void ends.push(resolve)) };
});

vi.mock("../../src/frame/commands.js", () => ({
  useCalendarInvitation: () => ({ current: null }),
  useReport: () => report,
  useFrame: () => ({
    route: {},
    commands: { go: vi.fn() },
    host: { device: { address: { read: () => "same-place" } }, capabilities: { products: state.products } },
  }),
}));
vi.mock("../../src/calsetup/index.js", () => ({ useSetupPort: () => ({ connect: () => undefined }) }));
vi.mock("../../src/calsetup/use-setup-port.js", () => ({ useSetupPort: () => ({ connect: () => 0 }) }));
vi.mock("../../src/calsettings/settings-read.js", () => ({
  useSharedCalendarSettings: () => ({ said: { enabledAt: null, unconfigured: true }, save: saves.save }),
}));
vi.mock("../../src/calendar/open-face.js", () => ({ openFace: () => null }));
vi.mock("../../src/calendar/patterns.js", () => ({
  useMailPatterns: () => false,
  CalendarPatterns: ({ children }: { children?: ReactNode }) => <>{children}</>,
}));
vi.mock("../../src/text/index.js", () => ({
  useLocale: () => state.lang,
  useTimeZone: () => "UTC",
  useText: () => {
    const held = state.lang;
    return (key: string) => `${held} ${key}`;
  },
}));
vi.mock("@ohmail/ui/base", () => {
  const press = ({ onPress }: { onPress?: () => void }) => (
    <button type="button" onClick={onPress}>
      go
    </button>
  );
  const blanks = ["Sentence", "RadioLines", "Tag", "Menu", "MenuItem", "MenuRule"];
  return {
    Empty: ({ act: a }: { act: { onPress: () => void } }) => press({ onPress: a.onPress }),
    Button: press,
    Page: ({ acts }: { acts?: ReactNode }) => <>{acts}</>,
    ...Object.fromEntries(blanks.map((name) => [name, () => null])),
  };
});
vi.mock("../../src/mailboxes/first-run/parts.js", () => ({
  StepForm: ({ children }: { children?: ReactNode }) => <>{children}</>,
  Next: () => null,
  stepTop: () => ({}),
  refusalOf: () => null,
}));
vi.mock("@ohmail/app-logic/mailboxes/first-run/rules", () => ({ holderName: () => null }));

const handoff = {
  run: { facts: {}, mailbox: {}, writes: {}, agree: {}, about: {}, acts: {} },
  say: (key: string) => key,
  slots: { pair: "none", calendar: "none" },
} as unknown as ComponentProps<typeof Summary>;
const firstStep = { plan: { rail: "sidebar" } } as unknown as ComponentProps<typeof CalendarFirstStep>;

function tree(entry: "first" | "hand-off") {
  return entry === "hand-off" ? <Summary {...handoff} /> : <CalendarFirstStep {...firstStep} />;
}

afterEach(() => {
  cleanup();
  report.mockClear();
  saves.ends.length = 0;
  state.lang = "en";
  state.products = "calendar";
});

it.each([
  ["landing switched", "first", "calendar", "de", "de notSaved"],
  ["hand-off switched", "hand-off", "both", "de", "de notSaved"],
  ["landing kept", "first", "calendar", null, "en notSaved"],
] as const)("the %s reports in the language now on screen", async (_label, entry, products, to, said) => {
  state.products = products;
  const view = render(tree(entry));
  fireEvent.click(view.getByRole("button"));
  state.lang = to ?? "en";
  view.rerender(tree(entry));
  await act(async () => {
    saves.ends.pop()?.(false);
    await Promise.resolve();
  });
  await vi.waitFor(() => expect(report).toHaveBeenCalledWith(said));
  expect(report).toHaveBeenCalledTimes(1);
});
