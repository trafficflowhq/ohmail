/** @vitest-environment jsdom */
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { FrameReports } from "@ohmail/app/frame";
import { afterEach, describe, expect, it, vi } from "vitest";

import { shutEnginePageMenu } from "../src/engine-menu.js";
import { LinkMenu } from "../src/LinkMenu.js";

/* A refused clipboard write used to close the menu in silence. The window now says what a refusal means,
   and only then, and a write that took stays quiet. The picture is the sister test's proxied bread: its
   address is the query's decoded `u`, and a copy must carry that, not the proxy. */
const proxied = "http://tauri.localhost/img?mid=m1&u=https%3A%2F%2Fkiosk.test%2Fbread.png";
const decoded = "https://kiosk.test/bread.png";
const NOT_COPIED = "Select the link and copy it again";

function Bread({ wrapped = false }: { wrapped?: boolean }) {
  const image = <img alt="Bread" src={proxied} />;
  return wrapped ? <a href="https://kiosk.test/week">{image}</a> : image;
}

const rightClick = (el: Element): boolean => {
  fireEvent.mouseDown(el, { button: 2 });
  return fireEvent.contextMenu(el, { button: 2, clientX: 30, clientY: 40 });
};

/** The sentence, counted anywhere in the page; its final period is no part of the count. */
const saidCount = (): number => (document.body.textContent?.split(NOT_COPIED).length ?? 1) - 1;

const realClipboard = Object.getOwnPropertyDescriptor(navigator, "clipboard");
let dispose: (() => void) | null = null;

function stubClipboard(writeText: (text: string) => Promise<void>): void {
  Object.defineProperty(navigator, "clipboard", { configurable: true, value: { writeText } });
}

function mount(wrapped: boolean): void {
  dispose = shutEnginePageMenu(document);
  render(
    <FrameReports>
      <Bread wrapped={wrapped} />
      <LinkMenu />
    </FrameReports>,
  );
  expect(rightClick(screen.getByAltText("Bread"))).toBe(false);
}

afterEach(() => {
  dispose?.();
  dispose = null;
  if (realClipboard) Object.defineProperty(navigator, "clipboard", realClipboard);
  else Reflect.deleteProperty(navigator, "clipboard");
  cleanup();
});

describe("a refused address copy is said once", () => {
  it("closes the menu and says the sentence when the link address write is refused", async () => {
    stubClipboard(() => Promise.reject(new Error("no clipboard")));
    mount(true);
    fireEvent.click(screen.getByRole("menuitem", { name: "Copy link address" }));
    await vi.waitFor(() => {
      expect(screen.queryByRole("menu")).toBeNull();
      expect(saidCount()).toBe(1);
    });
  });

  it("closes the menu and says the sentence when the image address write is refused", async () => {
    stubClipboard(() => Promise.reject(new Error("no clipboard")));
    mount(false);
    fireEvent.click(screen.getByRole("menuitem", { name: "Copy image address" }));
    await vi.waitFor(() => {
      expect(screen.queryByRole("menu")).toBeNull();
      expect(saidCount()).toBe(1);
    });
  });

  it("copies the picture's decoded address once and says nothing when the write takes", async () => {
    const written: string[] = [];
    stubClipboard((text) => {
      written.push(text);
      return Promise.resolve();
    });
    mount(false);
    fireEvent.click(screen.getByRole("menuitem", { name: "Copy image address" }));
    await vi.waitFor(() => expect(written).toEqual([decoded]));
    await act(async () => {});
    expect(saidCount(), "a write that took has nothing to say").toBe(0);
  });
});