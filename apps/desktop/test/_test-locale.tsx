import type { ComponentType, ReactNode } from "react";
import { IntlProvider } from "use-intl";
import { TextProvider, type Locale, type Messages } from "@ohmail/app/text";
import { en } from "../../../test/support/web-catalogues.js";

/** The desktop window gives both text readers the same catalogue and time zone. */
export function DesktopTestLocale({
  children,
  locale = "en",
  messages = en,
  provider: Intl = IntlProvider,
  timeZone = "UTC",
}: {
  children?: ReactNode;
  locale?: Locale;
  messages?: Messages;
  provider?: ComponentType<{ locale: Locale; messages: Messages; timeZone: string; children: ReactNode }>;
  timeZone?: string;
}) {
  return (
    <Intl locale={locale} messages={messages} timeZone={timeZone}>
      <TextProvider locale={locale} messages={messages} timeZone={timeZone}>
        {children}
      </TextProvider>
    </Intl>
  );
}
