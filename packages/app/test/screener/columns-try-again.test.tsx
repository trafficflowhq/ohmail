/** @vitest-environment jsdom */
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import frameEn from "../../messages/frame.en.json" with { type: "json" };
import { Frame } from "../../src/frame/Frame.js";
import { mailPlaces } from "../../src/mail/places.js";
import { ScreenerAbove } from "../../src/screener/ScreenerAbove.js";
import { TextProvider } from "../../src/text/index.js";
import { fakeHost } from "../support/fake-host.js";
import { BESIDE, modelOf, screenerEngine, TestConsent, WORDS } from "./screener-world.js";

const line = vi.hoisted(() => ({ down: true }));
vi.mock("../../src/screener/views.js", async (original) => {
  const real = await original<Record<string, unknown>>();
  return new Proxy(real, {
    get(target, name) {
      if (line.down && name === "ScreenerList") throw new Error("offline");
      if (line.down && name === "ScreenerReading") throw new Error("offline");
      return target[name as string];
    },
  });
});

afterEach(cleanup);

it("one Try again brings both columns back", async () => {
  vi.spyOn(console, "error").mockImplementation(() => {});
  const { host } = fakeHost({
    engine: screenerEngine().engine,
    service: "self",
    scope: "mail",
    places: {
      ohbox: { id: "ohbox", body: "ohbox", rail: null, panes: { kind: "wide", Wide: () => null } },
      screener: mailPlaces().screener!,
    },
  });
  render(
    <TextProvider locale="en" messages={{ ...WORDS.en, viewError: frameEn.viewError }} timeZone="UTC">
      <TestConsent scope="mail" transport="none">
        <ScreenerAbove model={modelOf({ flushes: 0 }, { waitingCount: 3 })} beside={BESIDE}>
          <Frame host={host} />
        </ScreenerAbove>
      </TestConsent>
    </TextProvider>,
  );
  fireEvent.click(within(screen.getByRole("navigation")).getByText("Screener"));
  const again = () => screen.queryAllByRole("button", { name: frameEn.viewError.tryAgain });
  await waitFor(() => expect(again()).toHaveLength(2));
  line.down = false;
  await act(async () => void fireEvent.click(again()[0]!));
  await waitFor(() => expect(again()).toHaveLength(0));
  expect(screen.getByRole("region", { name: "Reading" }).textContent).toBe("3 waiting");
});
