/** @vitest-environment jsdom */
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import phoneDe from "../../messages/phone.de.json" with { type: "json" };
import phone from "../../messages/phone.en.json" with { type: "json" };
import { NewMailPane, type NewMailModel } from "../../src/phone-settings/new-mail/NewMailPane.js";
import { TextProvider } from "../../src/text/index.js";

const installed = [{ id: "fixture.wake", name: "Wake helper" }];

function show(lang: "en" | "de", model: Partial<NewMailModel>) {
  const messages = lang === "de" ? (phoneDe as never) : (phone as never);
  render(
    <TextProvider locale={lang} messages={messages} timeZone="UTC">
      <NewMailPane
        model={{
          os: "android",
          state: { k: "no_distributor" },
          choices: [],
          chosen: null,
          busy: false,
          choose: () => undefined,
          turnOff: () => undefined,
          ...model,
        }}
      />
    </TextProvider>,
  );
}

afterEach(cleanup);

describe("new mail without an installed push app", () => {
  it.each([
    ["en", phone.phoneSettings.newMail],
    ["de", phoneDe.phoneSettings.newMail],
  ] as const)("in %s tells a phone with no choice to refresh by hand", (lang, words) => {
    show(lang, {});
    expect(screen.getByText(words.say.ios)).toBeTruthy();
    expect(screen.queryByRole("radiogroup")).toBeNull();
    expect(screen.queryByText(words.say.noDistributor)).toBeNull();
  });

  it.each([
    ["en", phone.phoneSettings.newMail],
    ["de", phoneDe.phoneSettings.newMail],
  ] as const)("in %s keeps the instruction to choose when an app is installed", (lang, words) => {
    show(lang, { choices: installed });
    expect(screen.getByRole("radiogroup")).toBeTruthy();
    expect(screen.getByText(words.say.noDistributor)).toBeTruthy();
    expect(screen.queryByText(words.say.ios)).toBeNull();
  });
});
