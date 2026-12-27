/** @vitest-environment jsdom */
/*
 * The refusal of a window that did not open is said in the language on screen when the opening fails, not the
 * one the press began in.
 */
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { FrameContext, type FrameInner } from "../../src/frame/commands.js";
import { WindowHostProvider, useOpenWindow } from "../../src/frame/windows.js";
import { TextProvider } from "../../src/text/index.js";
import frameEn from "../../messages/frame.en.json" with { type: "json" };
import frameDe from "../../messages/frame.de.json" with { type: "json" };

let settleOpen: (ok: boolean) => void = () => {};

function Probe() {
  const windows = useOpenWindow();
  return <button onClick={() => void windows?.open({ kind: "reader", id: "cedar" })}>open the reader</button>;
}

function heldHost() {
  const opening = {
    open: () =>
      new Promise<boolean>((resolve) => {
        settleOpen = resolve;
      }),
    cancel: vi.fn(),
  };
  const host = { reserve: vi.fn(() => opening), current: null, close: vi.fn(), title: vi.fn() };
  return { host, cancel: opening.cancel };
}

function probeTree(
  locale: "en" | "de",
  surface: "web" | "desktop",
  host: object,
  report: ReturnType<typeof vi.fn>,
) {
  const frame = {
    api: {
      plan: { device: "desktop", size: "expanded" },
      host: { session: { scope: "local" }, device: { build: { surface } } },
      route: { place: "news", stage: null },
      over: null,
      product: "mail",
      report,
    },
  } as unknown as FrameInner;
  return (
    <TextProvider locale={locale} messages={locale === "en" ? frameEn : frameDe} timeZone="UTC">
      <FrameContext.Provider value={frame}>
        <WindowHostProvider host={host}>
          <Probe />
        </WindowHostProvider>
      </FrameContext.Provider>
    </TextProvider>
  );
}

afterEach(cleanup);

it("the desktop refusal lands in German after an English press when the screen turned German", async () => {
  const report = vi.fn();
  const { host, cancel } = heldHost();
  const view = render(probeTree("en", "desktop", host, report));
  fireEvent.click(screen.getByRole("button"));
  view.rerender(probeTree("de", "desktop", host, report));
  await act(async () => {
    settleOpen(false);
  });
  expect(report, "the refusal was said more than once").toHaveBeenCalledTimes(1);
  expect(report).toHaveBeenCalledWith("Das Fenster konnte nicht geöffnet werden.", { duration: 6000 });
  expect(cancel).toHaveBeenCalledTimes(1);
});

it("web answers the blocked window in English after a German press when the screen turned English", async () => {
  const report = vi.fn();
  const { host, cancel } = heldHost();
  const view = render(probeTree("de", "web", host, report));
  fireEvent.click(screen.getByRole("button"));
  view.rerender(probeTree("en", "web", host, report));
  await act(async () => {
    settleOpen(false);
  });
  expect(report).toHaveBeenCalledWith("Your browser blocked the new window.", { duration: 6000 });
  expect(cancel).toHaveBeenCalledTimes(1);
});

it("a window that opens says nothing and keeps what it reserved", async () => {
  const report = vi.fn();
  const { host, cancel } = heldHost();
  render(probeTree("en", "web", host, report));
  fireEvent.click(screen.getByRole("button"));
  await act(async () => {
    settleOpen(true);
  });
  expect(report, "an opening window was refused").not.toHaveBeenCalled();
  expect(cancel, "an opening window was cancelled").not.toHaveBeenCalled();
});
