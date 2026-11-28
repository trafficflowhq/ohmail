import { createRoot } from "react-dom/client";
import { NextIntlClientProvider } from "next-intl";
import { JoinRoute } from "../app/(product)/join/JoinRoute";
import en from "../messages/en.json";
import "../app/app.css";
import "../app/zero-layout.css";

createRoot(document.getElementById("app")!).render(
  <NextIntlClientProvider locale="en" messages={en} timeZone="UTC">
    <JoinRoute initialCode="" publicSignup={false} />
  </NextIntlClientProvider>,
);
