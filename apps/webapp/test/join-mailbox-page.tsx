import { createRoot } from "react-dom/client";
import { NextIntlClientProvider } from "next-intl";
import { JoinRoute } from "../app/(product)/join/JoinRoute";
import { LocaleContext } from "../app/shell/LocaleContext";
import en from "../messages/en.json";
import "../app/app.css";
import "../app/zero-layout.css";

createRoot(document.getElementById("app")!).render(
  <NextIntlClientProvider locale="en" messages={en} timeZone="UTC">
    <LocaleContext.Provider value={{
      locale: "en", locales: ["en", "de"], busy: false, scope: "account",
      setLocale: async () => {}, adoptLocale: async () => {},
    }}>
      <JoinRoute initialCode="" publicSignup={false} />
    </LocaleContext.Provider>
  </NextIntlClientProvider>,
);
