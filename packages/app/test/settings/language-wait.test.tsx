/** @vitest-environment jsdom */
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { GeneralPane, generalState } from "../../src/settings/general/index.js";
import { TextProvider, type Messages } from "../../src/text/index.js";
import settingsEn from "../../messages/settings.en.json" with { type: "json" };
import generalEn from "../../messages/settings-general.en.json" with { type: "json" };

const WORDS: Messages = { settings: settingsEn.settings, ...generalEn } as Messages;

/** A promise the test settles by hand. */
function held() {
  let settle!: (ok: boolean) => void;
  const promise = new Promise<unknown>((yes, no) => {
    settle = (ok) => (ok ? yes(true) : no(new Error("refused")));
  });
  return { promise, settle };
}

function mountLanguage(model: Parameters<typeof GeneralPane>[0]["model"]) {
  return render(
    <TextProvider locale="en" messages={WORDS} timeZone="Europe/Zurich">
      <GeneralPane model={model} showMessages={false} />
    </TextProvider>,
  );
}

const languageGroup = () => screen.getByRole("radio", { name: "Deutsch" }).closest("[role=radiogroup]")!;

afterEach(cleanup);

describe("language wait", () => {
  it("tells a screen reader the language group is busy while the first write is out", async () => {
    const write = held();
    let calls = 0;
    const set = vi.fn(() => (calls++ === 0 ? write.promise : Promise.resolve(true)));
    mountLanguage({
      ...generalState(),
      language: { value: "en", choices: ["en", "de"], local: true, busy: false, set },
    });
    const deutsch = screen.getByRole("radio", { name: "Deutsch" });
    deutsch.focus();
    const group = languageGroup();
    fireEvent.click(deutsch);
    fireEvent.click(deutsch);
    expect(group.getAttribute("aria-busy")).toBe("true");
    expect(group.getAttribute("aria-disabled")).toBe("true");
    expect(set).toHaveBeenCalledTimes(1);
    expect(document.activeElement).toBe(deutsch);
    await act(async () => write.settle(false));
    expect(group.hasAttribute("aria-busy")).toBe(false);
    expect(group.hasAttribute("aria-disabled")).toBe(false);
    await act(async () => {
      fireEvent.click(deutsch);
    });
    expect(set).toHaveBeenCalledTimes(2);
  });

  it("marks the busy group from the host and leaves a resting theme group alone", () => {
    const set = vi.fn(() => Promise.resolve(true));
    mountLanguage({
      ...generalState(),
      language: { value: "en", choices: ["en", "de"], local: true, busy: true, set },
    });
    const group = languageGroup();
    expect(group.getAttribute("aria-busy")).toBe("true");
    expect(group.getAttribute("aria-disabled")).toBe("true");
    fireEvent.click(screen.getByRole("radio", { name: "Deutsch" }));
    expect(set).not.toHaveBeenCalled();
    const theme = screen.getByRole("button", { name: "Auto" }).closest("[role=group]")!;
    expect(theme.hasAttribute("aria-busy")).toBe(false);
    expect(theme.hasAttribute("aria-disabled")).toBe(false);
  });
});
