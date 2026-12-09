/** @vitest-environment jsdom */
/**
 * THE EMOJI PICKER'S NAMES. The picker is built from the fixed `COMPOSE_EMOJI` palette, so its buttons can only
 * carry a name the catalogue holds: in German the heart must read Herz, not the palette's English key. The test
 * opens the picker through the real `useEmoji` over each language's `write` catalogue and reads the buttons back.
 */
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { useState } from "react";
import { afterEach, expect, it } from "vitest";
import { TextProvider } from "../../src/text/index.js";
import { useEmoji } from "../../src/write/text/Emoji.js";
import { COMPOSE_EMOJI } from "@ohmail/app-logic/write/emoji";
import type { EditorHandle } from "../../src/write/ports.js";
import writeDe from "../../messages/write.de.json" with { type: "json" };
import writeEn from "../../messages/write.en.json" with { type: "json" };

function Composer({ locale, messages }: { locale: "en" | "de"; messages: Record<string, unknown> }) {
  const [inserted, setInserted] = useState("");
  const handle: EditorHandle = {
    marks: "none",
    insert: (value: { text: string; html: string }) => setInserted((held) => held + value.text),
    focus: () => {},
  };
  const emoji = useEmoji(handle, false);
  return (
    <div>
      <button type="button" onClick={(event) => emoji.control.onPress(event.currentTarget)}>
        {emoji.control.label}
      </button>
      {emoji.menu}
      <span className="inserted">{inserted}</span>
    </div>
  );
}

afterEach(cleanup);

it("names the heart in the language the composer speaks", () => {
  render(
    <TextProvider locale="de" messages={writeDe} timeZone="Europe/Zurich">
      <Composer locale="de" messages={writeDe} />
    </TextProvider>,
  );
  fireEvent.click(screen.getByRole("button", { name: "Emoji" }));
  const heart = screen.getByRole("menuitem", { name: "Herz" });
  expect(heart.textContent).toBe("❤️");
  expect(screen.queryByRole("menuitem", { name: "heart" })).toBeNull();
  fireEvent.click(heart);
  expect(document.querySelector(".inserted")?.textContent).toBe("❤️");
});

it("names every picker button, in both languages", () => {
  for (const [locale, messages] of [
    ["de", writeDe],
    ["en", writeEn],
  ] as const) {
    render(
      <TextProvider locale={locale} messages={messages} timeZone="Europe/Zurich">
        <Composer locale={locale} messages={messages} />
      </TextProvider>,
    );
    fireEvent.click(screen.getByRole("button", { name: "Emoji" }));
    const buttons = [...document.querySelectorAll(".write-emoji-button")];
    expect(buttons.length).toBe(COMPOSE_EMOJI.length);
    for (const [glyph, key] of COMPOSE_EMOJI) {
      const button = buttons.find((one) => one.textContent === glyph);
      expect(button?.getAttribute("aria-label")).toBeTruthy();
      if (locale === "de") expect(button?.getAttribute("aria-label")).not.toBe(key.replace(/_/g, " "));
    }
    cleanup();
  }
});
