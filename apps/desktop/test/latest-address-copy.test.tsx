/** @vitest-environment jsdom */
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { FrameReports } from "@ohmail/app/frame";
import { afterEach, describe, expect, it, vi } from "vitest";

import { shutEnginePageMenu } from "../src/engine-menu.js";
import { LinkMenu } from "../src/LinkMenu.js";

/* When a copy for one link is followed by a copy for another, the later write stands in for the earlier one:
   the first write refused late must not post the failure sentence after the later write took. */
const NOT_COPIED = "Select the link and copy it again";
const morning = "https://kiosk.test/morning";
const evening = "https://kiosk.test/evening";

const rightClick = (el: Element): boolean => {
  fireEvent.mouseDown(el, { button: 2 });
  return fireEvent.contextMenu(el, { button: 2, clientX: 30, clientY: 40 });
};

/** The sentence, counted anywhere in the page; its final period is no part of the count. */
const saidCount = (): number => (document.body.textContent?.split(NOT_COPIED).length ?? 1) - 1;

const realClipboard = Object.getOwnPropertyDescriptor(navigator, "clipboard");
let dispose: (() => void) | null = null;
let written: string[] = [];
let waits: Array<{ resolve: () => void; reject: (why: Error) => void }> = [];

function stubDeferred(): void {
  written = [];
  waits = [];
  Object.defineProperty(navigator, "clipboard", {
    configurable: true,
    value: {
      writeText: (text: string) =>
        new Promise<void>((resolve, reject) => {
          written.push(text);
          waits.push({ resolve, reject });
        }),
    },
  });
}

function mount(): void {
  dispose = shutEnginePageMenu(document);
  render(
    <FrameReports>
      <a href={morning}>Morning letter</a>
      <a href={evening}>Evening letter</a>
      <LinkMenu />
    </FrameReports>,
  );
}

function pressCopy(name: string): void {
  expect(rightClick(screen.getByRole("link", { name }))).toBe(false);
  fireEvent.click(screen.getByRole("menuitem", { name: "Copy link address" }));
}

afterEach(() => {
  dispose?.();
  dispose = null;
  if (realClipboard) Object.defineProperty(navigator, "clipboard", realClipboard);
  else Reflect.deleteProperty(navigator, "clipboard");
  cleanup();
});

describe("the latest copy speaks for the menu", () => {
  it("stays quiet when an earlier write is refused after a later one took", async () => {
    stubDeferred();
    mount();
    pressCopy("Morning letter");
    pressCopy("Evening letter");
    await act(async () => {
      waits[1]?.resolve();
    });
    await act(async () => {
      waits[0]?.reject(new Error("late refusal"));
    });
    await act(async () => {});
    await vi.waitFor(() => {
      expect(written).toEqual([morning, evening]);
      expect(saidCount()).toBe(0);
    });
  });

  it("says the sentence once when the only, so latest, write is refused", async () => {
    stubDeferred();
    mount();
    pressCopy("Evening letter");
    await act(async () => {
      waits[0]?.reject(new Error("refused"));
    });
    await vi.waitFor(() => {
      expect(screen.queryByRole("menu")).toBeNull();
      expect(saidCount()).toBe(1);
    });
  });
});