/** @vitest-environment jsdom */
import { cleanup, render, screen } from "@testing-library/react";
import { NextIntlClientProvider } from "next-intl";
import { renderToStaticMarkup } from "react-dom/server";
import type { ReactNode } from "react";
import { afterEach, expect, it, vi } from "vitest";
import messages from "../messages/en.json";
import layout from "../app/(product)/layout";
import page from "../app/(product)/mailbox/page";

let firstPage = "now";
vi.mock("next/headers", () => ({
  headers: async () => new Headers({
    "x-ohmail-first-page": firstPage,
    ...(firstPage === "now" ? { "x-ohmail-first-page-owner": "reader" } : {}),
    "sec-fetch-site": "same-origin",
    "sec-fetch-mode": "navigate",
    "sec-fetch-dest": "document",
  }),
}));
vi.mock("next-intl/server", () => ({ getTranslations: vi.fn() }));
vi.mock("../app/(product)/providers", () => ({
  AppearanceBoot: () => null,
  ProductStyles: () => <style data-product="" />,
  DeferredProductStyles: () => <style data-deferred="" />,
  Providers: ({ children }: { children: ReactNode }) => children,
}));
vi.mock("../app/(product)/mailbox/CloudShell", () => ({
  CloudShell: () => <main>Mailbox with setup</main>,
}));

afterEach(() => {
  cleanup();
  firstPage = "now";
  vi.unstubAllGlobals();
  document.getElementById("fixture-styles")?.remove();
  window.history.replaceState(null, "", "/");
  vi.unstubAllEnvs();
});

async function mailbox(width: number) {
  vi.stubGlobal("innerWidth", width);
  vi.stubEnv("NEXT_PUBLIC_API_BASE", "/api");
  const entry = await page({ searchParams: Promise.resolve({}) });
  return (
    <NextIntlClientProvider locale="en" messages={messages} timeZone="UTC">
      {entry}
    </NextIntlClientProvider>
  );
}

// A link can fail before hydration, leaving all but the placement rule applied.
function applyCanvas() {
  const style = document.createElement("style");
  style.id = "fixture-styles";
  style.textContent = "body { --mailbox-layout-loaded: 1; --font-ui: system-ui; box-sizing: border-box; }";
  document.head.append(style);
  return style;
}

it.each([390, 1024])("offers Reload instead of mounting mail when setup styles fail at %i", async (width) => {
  applyCanvas();
  window.history.replaceState(null, "", "/#/first-run");
  render(await mailbox(width));
  expect(await screen.findByRole("button", { name: messages.appError.reload })).toBeTruthy();
  expect(screen.queryByText("Mailbox with setup")).toBeNull();
});

it("checks the applied layout again when setup reopens after a failed sheet", async () => {
  const styles = applyCanvas();
  window.history.replaceState(null, "", "/#/first-run/add");
  const entry = await mailbox(390);
  render(entry);
  expect(await screen.findByRole("button", { name: messages.appError.reload })).toBeTruthy();
  cleanup();
  styles.textContent += ".fr-stage { position: absolute; inset: 0; }";
  render(entry);
  expect(await screen.findByText("Mailbox with setup")).toBeTruthy();
  expect(screen.queryByRole("button", { name: messages.appError.reload })).toBeNull();
});

it.each([390, 1024])("keeps product styles in the same-origin login document at %i", async (width) => {
  vi.stubGlobal("innerWidth", width);
  window.history.replaceState(null, "", "/login");
  firstPage = "wait";
  const html = renderToStaticMarkup(await layout({ children: <main>Login</main> }));
  expect(html).toContain("data-product");
  expect(html).not.toContain("data-deferred");
});

it.each([390, 1024])("server renders the ordinary same-origin mailbox at %i", async (width) => {
  window.history.replaceState(null, "", "/mailbox");
  const entry = await mailbox(width);
  // Let the dynamic import settle before checking the server markup without client effects.
  render(entry);
  await screen.findByText("Mailbox with setup");
  cleanup();
  vi.stubGlobal("window", undefined);
  expect(renderToStaticMarkup(entry)).toContain("Mailbox with setup");
});
