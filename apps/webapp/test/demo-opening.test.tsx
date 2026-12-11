/** @vitest-environment jsdom */
import { renderToString } from "react-dom/server";
import { NextIntlClientProvider } from "next-intl";
import { expect, it } from "vitest";
import { firstScreenCatalog } from "../i18n/first-screen";
import en from "../messages/en.json";
import de from "../messages/de.json";

const entrances = [
  ["/demo", async () => {
    const { default: DemoPage } = await import("../app/(product)/demo/page");
    return <DemoPage />;
  }],
  ["/?demo=1", async () => {
    const { CloudShell } = await import("../app/(product)/mailbox/CloudShell");
    return <CloudShell demo />;
  }],
] as const;

it.each(entrances)("serves a visible opening at %s before hydration", async (_path, render) => {
  const page = await render();
  for (const [locale, messages] of [["en", en], ["de", de]] as const) {
    const html = renderToString(
      <NextIntlClientProvider locale={locale} timeZone="UTC" messages={firstScreenCatalog(messages)}>
        {page}
      </NextIntlClientProvider>,
    );
    const document = new DOMParser().parseFromString(html, "text/html");
    const opening = document.querySelector('[data-demo][aria-busy="true"] [role="status"]');
    expect(opening?.textContent).toBe(messages.viewError.openingDemo);
  }
});
