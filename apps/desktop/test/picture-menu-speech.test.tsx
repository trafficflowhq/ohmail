/** @vitest-environment jsdom */
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";

import { shutEnginePageMenu } from "../src/engine-menu.js";
import { LinkMenu } from "../src/LinkMenu.js";

/*
 * A picture with no link around it offers one thing: Copy image address. The menu that opens must be
 * named for that sole item, not "Link menu" — in English and in German alike. The same picture wrapped
 * in a link keeps the link's name, and its three items.
 *
 * The German case mounts the desktop's own language shell (`DesktopLocale`): it reads the stored
 * language when its module loads and sets the catalogue a German launch sets, the same register the
 * copy table reads. That is how this file reaches German — an app is never imported by path (the
 * border rule), and the desktop's own tests take a second language through this shell
 * (`install-language-wins.test.tsx`). German runs last: the language stands for the file once read.
 */
const proxied = "http://tauri.localhost/img?mid=m1&u=https%3A%2F%2Fkiosk.test%2Fbread.png";
const LANGUAGE_KEY = "ohmail.locale";

function Bread({ wrapped = false }: { wrapped?: boolean }) {
  const image = <img alt="Bread" src={proxied} />;
  return wrapped ? <a href="https://kiosk.test/week">{image}</a> : image;
}
const rightClick = (el: Element): boolean => {
  fireEvent.mouseDown(el, { button: 2 });
  return fireEvent.contextMenu(el, { button: 2, clientX: 30, clientY: 40 });
};
const items = () => screen.queryAllByRole("menuitem").map((item) => item.textContent);

let dispose: (() => void) | null = null;
afterEach(() => {
  dispose?.();
  dispose = null;
  window.localStorage.removeItem(LANGUAGE_KEY);
  cleanup();
});

describe("what a picture's own menu is called", () => {
  it("names the menu for its sole item, Copy image address, in English", () => {
    dispose = shutEnginePageMenu(document);
    render(
      <>
        <Bread />
        <LinkMenu />
      </>,
    );
    expect(rightClick(screen.getByAltText("Bread"))).toBe(false);
    expect(screen.getByRole("menu", { name: "Copy image address" })).toBeTruthy();
    expect(items()).toEqual(["Copy image address"]);
  });

  it("keeps the link's name, Link menu, when a link wraps the picture", () => {
    dispose = shutEnginePageMenu(document);
    render(
      <>
        <Bread wrapped />
        <LinkMenu />
      </>,
    );
    expect(rightClick(screen.getByAltText("Bread"))).toBe(false);
    expect(screen.getByRole("menu", { name: "Link menu" })).toBeTruthy();
    expect(items()).toEqual(["Copy link address", "Open link", "Copy image address"]);
  });

  it("names the menu Bildadresse kopieren in German", async () => {
    window.localStorage.setItem(LANGUAGE_KEY, "de");
    const { DesktopLocale } = await import("../src/DesktopLocale.js");
    dispose = shutEnginePageMenu(document);
    render(
      <DesktopLocale>
        <Bread />
        <LinkMenu />
      </DesktopLocale>,
    );
    expect(rightClick(screen.getByAltText("Bread"))).toBe(false);
    expect(screen.getByRole("menu", { name: "Bildadresse kopieren" })).toBeTruthy();
    expect(items()).toEqual(["Bildadresse kopieren"]);
  });
});
