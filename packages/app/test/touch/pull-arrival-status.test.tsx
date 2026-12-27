/** @vitest-environment jsdom */
import { cleanup, render } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { PullContext, type PullBinding } from "@ohmail/app-logic/session/pull-new-mail";
import frameDe from "../../messages/frame.de.json" with { type: "json" };
import frameEn from "../../messages/frame.en.json" with { type: "json" };
import { FrameContext, type FrameInner } from "../../src/frame/commands.js";
import { useGroundPull } from "../../src/touch/ground-pull.js";
import { ListTouch } from "../../src/touch/ListTouch.js";
import { TextProvider } from "../../src/text/index.js";
import { FRAME_WORDS } from "../support/frame-words.js";

/*
 * AFTER A PULL DOWN ON THE PHONE, the hidden status says how many messages arrived, in the sync words of either
 * language. A finished pull with nothing new still says the list is up to date.
 */

afterEach(cleanup);

function Inner() {
  const ground = useGroundPull();
  return (
    <ListTouch scroller={{ current: null }} pull={ground}>
      <span>the list</span>
    </ListTouch>
  );
}

function world(locale: "en" | "de", binding: PullBinding) {
  const frame = locale === "en" ? frameEn : frameDe;
  const words = locale === "en" ? FRAME_WORDS.en : FRAME_WORDS.de;
  return render(
    <PullContext.Provider value={binding}>
      <FrameContext.Provider
        value={{ api: { plan: { pointer: "coarse", columns: 1, device: "phone" } } } as unknown as FrameInner}
      >
        <TextProvider locale={locale} messages={{ ...words, sync: frame.sync }} timeZone="UTC">
          <Inner />
        </TextProvider>
      </FrameContext.Provider>
    </PullContext.Provider>,
  );
}

const statusOf = (container: HTMLElement) => container.querySelector('[role="status"]')?.textContent ?? "";

describe("the hidden phone status after a pull", () => {
  it("says how many messages arrived, in each language, with no visible notice", () => {
    const pull = vi.fn();
    const en = world("en", { available: true, pulling: false, pull, arrived: 2 });
    expect(statusOf(en.container)).toBe("2 new messages");
    expect(en.container.querySelector(".tc-pull-notice")).toBeNull();
    cleanup();
    const de = world("de", { available: true, pulling: false, pull, arrived: 2 });
    expect(statusOf(de.container)).toBe("2 neue Mails");
    expect(de.container.querySelector(".tc-pull-notice")).toBeNull();
  });

  it("keeps saying the list is up to date when nothing arrived", () => {
    const pull = vi.fn();
    const view = world("en", {
      available: true,
      pulling: false,
      pull,
      result: { key: "pullCurrent" },
    });
    expect(statusOf(view.container)).toBe("Up to date");
  });
});
