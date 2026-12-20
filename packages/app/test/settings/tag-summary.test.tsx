/** @vitest-environment jsdom */
import { renderHook, waitFor } from "@testing-library/react";
import { expect, it } from "vitest";
import { tagsEnabledKey } from "@ohmail/app-logic/storage/persisted-ui";
import { EngineContext, type EngineBinding } from "@ohmail/app-logic/engine/context";
import { PresentedMirrorContext } from "@ohmail/app-logic/reading";
import { TextProvider } from "../../src/text/index.js";
import { useTagSummary } from "../../src/settings/tags/summary.js";
import { TagsPreference } from "../../src/tags/preference.js";
import { fakeMail } from "../reader/support/fake-mail.js";
import en from "../../messages/settings.en.json" with { type: "json" };
import de from "../../messages/settings.de.json" with { type: "json" };
import menuEn from "../../messages/settings-menu.en.json" with { type: "json" };
import menuDe from "../../messages/settings-menu.de.json" with { type: "json" };

it.each([
  ["en", en, "None"],
  ["de", de, "Keine"],
] as const)("summarizes an empty tag list in %s", (locale, messages, expected) => {
  const { engine } = fakeMail([]);
  const { result } = renderHook(() => useTagSummary(), {
    wrapper: ({ children }) => (
      <TextProvider locale={locale} messages={messages}>
        <EngineContext.Provider value={{ engine } as EngineBinding}>
          <PresentedMirrorContext.Provider value={engine.read()}>{children}</PresentedMirrorContext.Provider>
        </EngineContext.Provider>
      </TextProvider>
    ),
  });
  expect(result.current?.detail).toBe(expected);
});

it.each([
  ["en", { ...en, ...menuEn }, "Off"],
  ["de", { ...de, ...menuDe }, "Aus"],
] as const)("says Off while tags are off in %s", async (locale, messages, expected) => {
  localStorage.setItem(tagsEnabledKey("acct-1"), "off");
  const { engine } = fakeMail([]);
  const { result } = renderHook(() => useTagSummary(), {
    wrapper: ({ children }) => (
      <TextProvider locale={locale} messages={messages}>
        <TagsPreference scope="acct-1">
          <EngineContext.Provider value={{ engine } as EngineBinding}>
            <PresentedMirrorContext.Provider value={engine.read()}>
              {children}
            </PresentedMirrorContext.Provider>
          </EngineContext.Provider>
        </TagsPreference>
      </TextProvider>
    ),
  });
  await waitFor(() => expect(result.current?.value).toBe(expected));
  expect(result.current?.detail).toBeUndefined();
  localStorage.clear();
});
