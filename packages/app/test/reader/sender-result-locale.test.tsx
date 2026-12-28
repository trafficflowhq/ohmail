/**
 * The sentence and the report a sender move finishes with name the destination in the language on screen then,
 * not the one of the press that began the move.
 */
/** @vitest-environment jsdom */
import { cleanup, render } from "@testing-library/react";
import { useEffect } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { EngineMessage } from "@ohmail/wire";
import type { screenContact } from "@ohmail/app-logic/press";
import { useSenderRoute, type SenderRoute } from "../../src/reader/contact/route-sender.js";
import { TextProvider } from "../../src/text/index.js";
import en from "../../messages/screener.en.json" with { type: "json" };
import de from "../../messages/screener.de.json" with { type: "json" };

const mocks = vi.hoisted(() => ({ screenContact: vi.fn() }));
type Choice = Parameters<typeof screenContact>[0];
let route: SenderRoute | null = null;

vi.mock("../../src/frame/index.js", () => ({
  useFrame: () => ({ host: { features: { places: { screener: {} } } } }),
  useReport: () => () => {},
}));
vi.mock("../../src/frame/room.js", () => ({
  useOwnAddresses: () => [],
  usePressWhereOn: () => ({}),
}));
vi.mock("@ohmail/app-logic/engine", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@ohmail/app-logic/engine")>()),
  useEngineOrNull: () => ({}),
  useDemoMode: () => false,
}));
vi.mock("@ohmail/app-logic/mail-state", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@ohmail/app-logic/mail-state")>()),
  useMailboxFacts: () => null,
}));
vi.mock("../../src/host/index.js", () => ({ NONE: Symbol("none") }));
vi.mock("@ohmail/app-logic/press", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@ohmail/app-logic/press")>()),
  screenContact: mocks.screenContact,
}));

const ADDRESS = ["desk", "@", "example.invalid"].join("");
const letter: EngineMessage = { from: { name: "Ada", address: ADDRESS } } as unknown as EngineMessage;

function Sender() {
  const routing = useSenderRoute();
  useEffect(() => {
    route = routing;
  }, [routing]);
  return null;
}

const view = (locale: "en" | "de", withSender: boolean) => (
  <TextProvider locale={locale} messages={(locale === "de" ? de : en) as never} timeZone="UTC">
    {withSender ? <Sender /> : <span />}
  </TextProvider>
);

function pressSender(then: "en" | "de"): Choice {
  mocks.screenContact.mockClear();
  const mounted = render(view("en", true));
  route!.route(letter, "receipts");
  mounted.rerender(view(then, false));
  return mocks.screenContact.mock.lastCall![0] as Choice;
}
afterEach(cleanup);

describe("the destination named when a sender move finishes", () => {
  it("names the place in the language on screen when the result lands", () => {
    const input = pressSender("de");
    expect(input.quick?.sentence).toBe("Ada · Belege.");
    expect(input.t("screening.toastMoved", { sender: "Ada", place: input.place, count: 1 })).toBe(
      "1 Mail von Ada in den Ordner „Belege“ verschoben. Keine neue Regel.",
    );
  });

  it("keeps the language of the press when the result lands in it too", () => {
    const input = pressSender("en");
    expect(input.quick?.sentence).toBe("Ada · Receipts.");
    expect(input.t("screening.toastMoved", { sender: "Ada", place: input.place, count: 1 })).toBe(
      "1 letter from Ada moved to Receipts. No rule was made.",
    );
  });
});
