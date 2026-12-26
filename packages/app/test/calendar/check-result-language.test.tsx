/**
 * WHAT THE TEST ASKS: a refused check is said in the language on screen when the refusal lands, not the language
 * held when the press began.
 */
/** @vitest-environment jsdom */
import { act, cleanup, fireEvent, render } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { TextProvider, type Locale } from "../../src/text/index.js";
import { CalendarCheckScope, useCalendarCheck } from "../../src/calendar/check.js";
import calsettingsEn from "../../messages/calsettings.en.json" with { type: "json" };
import calsettingsDe from "../../messages/calsettings.de.json" with { type: "json" };

const report = vi.hoisted(() => vi.fn());
const deferred = vi.hoisted(() => {
  const rejects: ((reason: unknown) => void)[] = [];
  let presses = 0;
  return {
    rejects,
    presses: () => presses,
    check: (_id: string) =>
      new Promise<void>((_resolve, reject) => {
        presses += 1;
        rejects.push(reject);
      }),
  };
});

vi.mock("../../src/frame/commands.js", () => ({ useReport: () => report }));
vi.mock("../../src/calsetup/index.js", () => ({
  useCalendarMirror: () => ({
    connections: [{ id: "conn-one", provider: "google", status: "current" }],
  }),
  useSetupPort: () => ({ check: (id: string) => deferred.check(id) }),
}));

function Press() {
  const check = useCalendarCheck()!;
  return (
    <button type="button" onClick={() => check.run()}>
      {check.busy ? "busy" : "idle"}
    </button>
  );
}

function tree(locale: Locale) {
  return (
    <TextProvider locale={locale} messages={locale === "de" ? calsettingsDe : calsettingsEn} timeZone="UTC">
      <CalendarCheckScope>
        <Press />
      </CalendarCheckScope>
    </TextProvider>
  );
}

afterEach(() => {
  cleanup();
  report.mockClear();
  deferred.rejects.length = 0;
});

it("says the refusal in the language now on screen, and stays quiet for a temporary one", async () => {
  const view = render(tree("en"));
  fireEvent.click(view.getByRole("button"));
  expect(deferred.presses()).toBe(1);
  view.rerender(tree("de"));
  await act(async () => {
    deferred.rejects.pop()?.({ retryable: false });
    await Promise.resolve();
  });
  await vi.waitFor(() => expect(report).toHaveBeenCalledWith("Nicht geprüft."));
  expect(report).toHaveBeenCalledTimes(1);
  expect(view.getByRole("button").textContent).toBe("idle");

  fireEvent.click(view.getByRole("button"));
  expect(deferred.presses()).toBe(2);
  await act(async () => {
    deferred.rejects.pop()?.({ retryable: true });
    await Promise.resolve();
  });
  await vi.waitFor(() => expect(view.getByRole("button").textContent).toBe("idle"));
  expect(report).toHaveBeenCalledTimes(1);
});
