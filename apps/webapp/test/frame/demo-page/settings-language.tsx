import { createRoot } from "react-dom/client";
import { NextIntlClientProvider } from "next-intl";
import { ruleDate } from "@ohmail/app-logic/press/rule-list";
import { AboutPane } from "@ohmail/app/settings/about";
import { AboutSection } from "../../../app/(product)/mailbox/AboutSection";
import { TextFromIntl } from "../../../app/shell/LocaleContext";
import { setActiveCatalog } from "../../../app/shell/locale";
import de from "../../../messages/de.json";
import en from "../../../messages/en.json";
import "../../../app/app.css";

const locale = document.documentElement.lang === "de" ? "de" : "en";
const messages = locale === "de" ? de : en;
setActiveCatalog(locale, messages);
const stamp = new Date(2026, 11, 16, 12).toISOString();
createRoot(document.getElementById("app")!).render(
  <NextIntlClientProvider locale={locale} messages={messages} timeZone="Europe/Zurich">
    <AboutSection owner={null} />
    <TextFromIntl>
      <section id="sync">
        <AboutPane
          model={{
            mailboxes: { kind: "some", first: "Work", others: 0, lastSyncAt: stamp },
            version: null,
            build: "dev",
            namesAccount: true,
            publisher: { lines: [], address: "" },
            policies: null,
          }}
        />
      </section>
    </TextFromIntl>
    <output>{ruleDate(stamp)}</output>
  </NextIntlClientProvider>,
);
