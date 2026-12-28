/** @vitest-environment jsdom */
import type { ReactNode } from "react";
import { act, cleanup, fireEvent, render } from "@testing-library/react";
import { afterEach, expect, it, vi, type ComponentProps } from "vitest";
import { Summary } from "../../../src/mailboxes/first-run/Summary.js";

const report = vi.hoisted(() => vi.fn());
const finish = vi.hoisted(() => vi.fn());
const deferred = vi.hoisted(() => {
  let settleSave: ((ok: boolean) => void) | null = null;
  return {
    save: () =>
      new Promise<boolean>((done) => {
        settleSave = done;
      }),
    settle: (ok: boolean) => settleSave?.(ok),
  };
});

vi.mock("../../../src/frame/commands.js", () => ({
  useFrame: () => ({
    commands: { go: vi.fn() },
    host: { device: { address: { read: () => "same-place" } }, capabilities: { products: "both" } },
  }),
  useReport: () => report,
}));
vi.mock("../../../src/calsetup/use-setup-port.js", () => ({ useSetupPort: () => ({ connect: vi.fn() }) }));
vi.mock("../../../src/calsettings/settings-read.js", () => ({
  useSharedCalendarSettings: () => ({ save: deferred.save }),
}));
vi.mock("../../../src/text/index.js", () => ({ useText: () => (key: string) => key }));
vi.mock("../../../src/host/index.js", () => ({ NONE: "none" }));
vi.mock("../../../src/mailboxes/first-run/parts.js", () => ({
  StepForm: ({ children }: { children?: ReactNode }) => <>{children}</>,
  stepTop: () => ({}),
  refusalOf: () => null,
  Next: () => null,
}));
vi.mock("@ohmail/ui/base", () => ({
  Button: ({ children, onPress }: { children?: ReactNode; onPress?: () => void }) => (
    <button type="button" onClick={onPress}>
      {children}
    </button>
  ),
  Page: ({ acts }: { acts?: ReactNode }) => <>{acts}</>,
  Sentence: () => null,
}));
vi.mock("@ohmail/app-logic/mailboxes/first-run/rules", () => ({ holderName: () => "A" }));

const handoff = {
  run: {
    mailbox: { id: "a" },
    add: false,
    rerun: false,
    facts: { mailbox: null },
    agree: {},
    writes: { busy: false },
    about: { queuedSenders: 0 },
    cursor: { path: [] },
    acts: { finish, close: vi.fn() },
  },
  say: (key: string) => key,
  slots: { pair: "none", calendar: "none" },
} as unknown as ComponentProps<typeof Summary>;
const tree = () => <Summary {...handoff} />;
afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});
async function pressThenReopen(ok: boolean) {
  const first = render(tree());
  fireEvent.click(first.getByRole("button", { name: "onboarding.calendarSetUp" }));
  first.unmount();
  render(tree());
  await act(async () => {
    deferred.settle(ok);
  });
}
it("a save landing after the summary was reopened finishes nothing", async () => {
  await pressThenReopen(true);
  expect(finish).not.toHaveBeenCalled();
  expect(report).not.toHaveBeenCalled();
});
it("a failed save landing after the summary was reopened reports nothing", async () => {
  await pressThenReopen(false);
  expect(finish).not.toHaveBeenCalled();
  expect(report).not.toHaveBeenCalled();
});
it("a save landing on the screen still open finishes once", async () => {
  const view = render(tree());
  fireEvent.click(view.getByRole("button", { name: "onboarding.calendarSetUp" }));
  await act(async () => {
    deferred.settle(true);
  });
  expect(finish).toHaveBeenCalledTimes(1);
  expect(report).not.toHaveBeenCalled();
});
