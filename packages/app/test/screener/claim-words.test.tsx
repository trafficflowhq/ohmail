/** @vitest-environment jsdom */
import { cleanup, render } from "@testing-library/react";
import { createTranslator } from "use-intl/core";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { ReactNode } from "react";
import { Claimed } from "../../src/screener/asks/Claimed.js";
import en from "../../messages/screener.en.json" with { type: "json" };

const FILED = "2026-12-25T12:00:00Z";
const holder = vi.hoisted(() => ({ lang: "en" as "en" | "de" }));

vi.mock("../../src/text/index.js", async () => {
  const { createTranslator: make } = await import("use-intl/core");
  const en = (await import("../../messages/screener.en.json")).default;
  const de = (await import("../../messages/screener.de.json")).default;
  const say = () =>
    make({
      locale: holder.lang,
      messages: (holder.lang === "de" ? de : en) as Parameters<typeof make>[0]["messages"],
      namespace: "screener" as never,
    });
  return { useText: () => say(), useLocale: () => holder.lang };
});
vi.mock("@ohmail/ui/base", async () => {
  const { createElement } = await import("react");
  return { Dialog: (p: { children?: ReactNode }) => createElement("div", null, p.children) };
});
vi.mock("@ohmail/ui/mail", async () => {
  const { createElement } = await import("react");
  return { Rows: (p: { children?: ReactNode }) => createElement("div", null, p.children) };
});
vi.mock("../../src/place-list/MailRowMenu.js", async () => {
  const { createElement } = await import("react");
  return { MailRow: (p: { preview: string }) => createElement("div", null, p.preview) };
});
vi.mock("../../src/frame/commands.js", () => ({ useFrame: () => ({ commands: {} }) }));
vi.mock("../../src/screener/contract.js", () => ({ useScreenerAbove: () => ({}) }));

/** Renders the review with one filed letter and returns the row's preview. */
function shown(claim: { messageId: string; from: string | null; brand: string | null }): string {
  const notice = {
    open: true,
    toggle: () => {},
    busy: false,
    said: null,
    close: () => {},
    putBack: () => {},
    items: [{ ...claim, to: "ohmail/Quarantine", why: "impersonation", filedAt: FILED, subject: "A letter" }],
  } as never;
  render(<Claimed notice={notice} returnFocus={() => null} />);
  const text = document.body.textContent ?? "";
  cleanup();
  return text;
}

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date(FILED));
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

it("the row with no company found says the filing sentence, in english and in german", () => {
  holder.lang = "en";
  expect(shown({ messageId: "letter-one", from: null, brand: null })).toBe(
    "1 letter in Spam poses as a company.",
  );
  holder.lang = "de";
  expect(shown({ messageId: "brief-zwei", from: null, brand: null })).toBe(
    "1 Nachricht im Spam gibt sich als Firma aus.",
  );
});

it("the row with a company but no sender says the sender is not that company", () => {
  holder.lang = "en";
  expect(shown({ messageId: "letter-three", from: null, brand: "Studio" })).toBe(
    "This sender is not Studio.",
  );
  holder.lang = "de";
  expect(shown({ messageId: "brief-vier", from: null, brand: "Studio" })).toBe(
    "Dieser Absender ist nicht Studio.",
  );
});

it("the row with a company and a private domain keeps the ordinary impersonation sentence", () => {
  holder.lang = "en";
  const say = createTranslator({
    locale: "en",
    messages: en as Parameters<typeof createTranslator>[0]["messages"],
    namespace: "screener" as never,
  });
  expect(
    shown({ messageId: "letter-five", from: ["person", "shop.example"].join("@"), brand: "Studio" }),
  ).toBe(say("senderCheck.impersonation", { brand: "Studio", domain: "shop.example" } as never));
});
