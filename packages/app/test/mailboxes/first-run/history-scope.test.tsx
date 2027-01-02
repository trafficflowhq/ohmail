/** @vitest-environment jsdom */
import { render, screen } from "@testing-library/react";
import { expect, it } from "vitest";
import de from "../../../messages/mailboxes.de.json" with { type: "json" };
import en from "../../../messages/mailboxes.en.json" with { type: "json" };
import screenerDe from "../../../messages/screener.de.json" with { type: "json" };
import screenerEn from "../../../messages/screener.en.json" with { type: "json" };
import { FolderMap } from "../../../src/mailboxes/first-run/Consent.js";
import { sayOf } from "../../../src/mailboxes/first-run/words.js";
import { TextProvider, useTextLookup } from "../../../src/text/index.js";

function Map({ history }: { history: boolean }) {
  return <FolderMap say={sayOf(useTextLookup())} history={history} />;
}

it.each([
  [
    "en",
    { ...en, ...screenerEn },
    "History",
    "new folders",
    /all mail, newest first/i,
    /count.*preview for the chosen period\. Older Inbox mail stays there until you choose a place for its sender/i,
  ],
  [
    "de",
    { ...de, ...screenerDe },
    "Historie",
    "neue Ordner",
    /alle Mails, neueste zuerst/i,
    /Zahl.*Vorschau für den gewählten Zeitraum\. Ältere Mails in der Inbox bleiben dort, bis du für ihren Absender einen Ort wählst/i,
  ],
] as const)(
  "describes the History view and the older mail count in %s",
  (locale, messages, history, folders, scope, note) => {
    const map = (enabled: boolean) => (
      <TextProvider locale={locale} messages={messages} timeZone="UTC">
        <Map history={enabled} />
      </TextProvider>
    );
    const view = render(map(true));
    expect(screen.getByText(history)).toBeTruthy();
    expect(screen.getByText(scope)).toBeTruthy();
    expect(screen.getByText(note)).toBeTruthy();

    view.rerender(map(false));
    expect(screen.queryByText(history)).toBeNull();
    expect(screen.queryByText(note)).toBeNull();
    expect(screen.getByText(folders).parentElement?.textContent).toContain("5");
    view.unmount();
  },
);
