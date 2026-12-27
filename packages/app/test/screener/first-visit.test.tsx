/** @vitest-environment jsdom */
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import frameEn from "../../messages/frame.en.json" with { type: "json" };
import { IdlePrimer } from "../../src/screener/lazy-place.js";
import { TextProvider } from "../../src/text/index.js";
import { Frame } from "../../src/frame/Frame.js";
import { mailPlaces } from "../../src/mail/places.js";
import { ScreenerAbove } from "../../src/screener/ScreenerAbove.js";
import { fakeHost } from "../support/fake-host.js";
import { BESIDE, modelOf, screenerEngine, TestConsent, WORDS } from "./screener-world.js";

const chunk = vi.hoisted(() => {
  let release!: () => void;
  const wait = new Promise<void>((resolve) => {
    release = resolve;
  });
  return { wait, release, started: vi.fn() };
});
vi.mock("../../src/screener/views.js", async (original) => {
  chunk.started();
  await chunk.wait;
  return original();
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

it("keeps the first Screener press and the live count while the columns arrive", async () => {
  const { host, address } = fakeHost({
    engine: screenerEngine().engine,
    service: "self",
    scope: "mail",
    places: {
      ohbox: { id: "ohbox", body: "ohbox", rail: null, panes: { kind: "wide", Wide: () => null } },
      screener: mailPlaces().screener!,
    },
  });
  const idle = vi.fn();
  vi.stubGlobal("requestIdleCallback", idle);
  const primer = render(<IdlePrimer usable={false} active={null} />);
  expect(idle).not.toHaveBeenCalled();
  primer.rerender(<IdlePrimer usable active={null} />);
  expect(idle).toHaveBeenCalledOnce();
  expect(chunk.started).not.toHaveBeenCalled();
  idle.mock.calls[0]![0]();
  await waitFor(() => expect(chunk.started).toHaveBeenCalledOnce());
  primer.unmount();

  const tree = (waitingCount: number) => (
    <TextProvider locale="en" messages={{ ...WORDS.en, viewError: frameEn.viewError }} timeZone="UTC">
      <TestConsent scope="mail" transport="none">
        <ScreenerAbove model={modelOf({ flushes: 0 }, { waitingCount })} beside={BESIDE}>
          <Frame host={host} />
        </ScreenerAbove>
      </TestConsent>
    </TextProvider>
  );
  const view = render(tree(3));
  const rail = within(screen.getByRole("navigation"));
  fireEvent.click(rail.getByText("Screener"));
  expect(address.read()).toBe("#/screener");
  const reading = () => screen.getByRole("region", { name: "Reading" }).textContent;
  expect(reading()).not.toBe("3 waiting");
  view.rerender(tree(4));
  expect(rail.getByText("4")).toBeTruthy();
  await within(screen.getByRole("region", { name: "Reading" })).findByText(frameEn.viewError.loading);
  await act(async () => chunk.release());
  await waitFor(() => expect(reading()).toBe("4 waiting"));
  expect(chunk.started).toHaveBeenCalledOnce();
});
