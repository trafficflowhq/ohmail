/**
 * THE DEMO'S PAGE, BUNDLED FOR A REAL BROWSER: the product's providers, the intl shell over the selected catalogue, and
 * the demo's shell (today's views in the frame over invented mail), with the product page's stylesheets. The page's
 * address carries the route as the product's does.
 */
import { createRoot } from "react-dom/client";
import { Providers } from "../../../app/(product)/providers";
import { LocaleShell } from "../../../app/(product)/LocaleShell";
import { DemoShell } from "../../../app/(product)/demo/DemoShell";
import de from "../../../messages/de.json";
import en from "../../../messages/en.json";
import "../../../app/app.css";
import "../../../app/zero-layout.css";

const SAYS = { service: "managed", sendCeiling: "strict" } as const;

const params = new URLSearchParams(location.search);
const locale = params.has("de") || params.get("lang") === "de" ? "de" : "en";
document.documentElement.lang = locale;
createRoot(document.getElementById("app")!).render(
  <Providers>
    <LocaleShell initialLocale={locale} initialMessages={locale === "de" ? de : en}>
      <DemoShell serverDemo says={SAYS} />
    </LocaleShell>
  </Providers>,
);
