/** @vitest-environment jsdom */
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { shutEnginePageMenu } from "../src/engine-menu.js";
import { LinkMenu } from "../src/LinkMenu.js";

/*
 * fireEvent.contextMenu answers false when the default was prevented: no menu of the engine's opens. True: the
 * system menu stays (a field's Copy and Paste, a selection's Copy).
 */
let open: (() => void) | null = null;
afterEach(() => {
  open?.();
  open = null;
  window.getSelection()?.removeAllRanges();
  cleanup();
});

function Window() {
  return (
    <div>
      <nav aria-label="Places">
        <span>Ohbox</span>
        <div data-testid="rail-gap" style={{ height: 40 }} />
      </nav>
      <section aria-label="List" data-testid="list-empty" />
      <article aria-label="Reader">
        <p>Hello, all clear.</p>
        <a href="https://example.test/track">the tracking page</a>
        <img alt="Envelope" />
        <div className="oh-over"><button>Move</button></div>
        <div data-testid="reader-empty" />
      </article>
      <input aria-label="Search" />
      <label className="oh-checkline">
        Wrap long lines
        <input type="checkbox" role="switch" aria-label="Wrap long lines" />
      </label>
      <input type="radio" name="density" aria-label="Compact" />
      <div aria-label="Row" onContextMenu={(event) => event.preventDefault()}>
        Ada Brenner
      </div>
    </div>
  );
}

describe("the desktop window's page menu", () => {
  it("opens nothing on an empty list, an empty reader or the rail's gap", () => {
    open = shutEnginePageMenu(document);
    render(<Window />);
    for (const id of ["list-empty", "reader-empty", "rail-gap"]) {
      const place = screen.getByTestId(id);
      fireEvent.mouseDown(place, { button: 2 });
      expect(fireEvent.contextMenu(place, { button: 2 }), id).toBe(false);
    }
  });

  it("keeps the system menu in a text field and on text the person selected", () => {
    open = shutEnginePageMenu(document);
    render(<Window />);
    const field = screen.getByRole("textbox", { name: "Search" });
    fireEvent.mouseDown(field, { button: 2 });
    expect(fireEvent.contextMenu(field, { button: 2 })).toBe(true);

    const line = screen.getByText("Hello, all clear.");
    window.getSelection()!.setBaseAndExtent(line.firstChild!, 0, line.firstChild!, 5);
    fireEvent.mouseDown(line, { button: 2 });
    expect(fireEvent.contextMenu(line, { button: 2 })).toBe(true);
    expect(window.getSelection()!.toString()).toBe("Hello");
  });

  it.each(["switch", "radio"])("opens nothing on a Settings %s, which is no text field", (role) => {
    open = shutEnginePageMenu(document);
    render(<Window />);
    const control = screen.getByRole(role);
    fireEvent.mouseDown(control, { button: 2 });
    expect(fireEvent.contextMenu(control, { button: 2 })).toBe(false);
  });

  it.each(["link", "img", "button"])("suppresses the engine menu on an unselected %s", (role) => {
    open = shutEnginePageMenu(document);
    render(<Window />);
    const target = screen.getByRole(role);
    fireEvent.mouseDown(target, { button: 2 });
    expect(fireEvent.contextMenu(target, { button: 2 })).toBe(false);
  });

  it("opens nothing on a word WebKit picked for the click, and clears it", () => {
    open = shutEnginePageMenu(document);
    render(<Window />);
    const line = screen.getByText("Hello, all clear.");
    for (const click of [{ button: 2 }, { button: 0, ctrlKey: true }]) {
      fireEvent.mouseDown(line, click);
      window.getSelection()!.setBaseAndExtent(line.firstChild!, 7, line.firstChild!, 10);
      expect(fireEvent.contextMenu(line, click)).toBe(false);
      expect(window.getSelection()!.isCollapsed).toBe(true);
    }
  });

  it("leaves a click the app's own menu took to that menu", () => {
    open = shutEnginePageMenu(document);
    render(<Window />);
    const row = screen.getByText("Ada Brenner");
    fireEvent.mouseDown(row, { button: 2 });
    expect(fireEvent.contextMenu(row, { button: 2 })).toBe(false);
  });
});

describe("a link's or a picture's own menu in the desktop window", () => {
  const proxied = "http://tauri.localhost/img?mid=m1&u=https%3A%2F%2Fkiosk.test%2Fbread.png";
  function Letter({ followed }: { followed: () => void }) {
    return (
      <article aria-label="Letter">
        <a
          href="https://kiosk.test/week"
          onClick={(event) => {
            event.preventDefault();
            followed();
          }}
        >
          Read more
        </a>
        <a href="mailto:ada@brenner.test">write to Ada</a>
        <img alt="Bread" src={proxied} />
        <img alt="Dot" src="data:,dot" />
        <a href="#settings">Settings</a>
      </article>
    );
  }
  const rightClick = (el: Element): boolean => {
    fireEvent.mouseDown(el, { button: 2 });
    return fireEvent.contextMenu(el, { button: 2, clientX: 30, clientY: 40 });
  };
  const items = () => screen.queryAllByRole("menuitem").map((item) => item.textContent);

  it("offers Copy link address and Open link on a link, and copies the address", async () => {
    const writeText = vi.fn(async () => {});
    Object.defineProperty(navigator, "clipboard", { value: { writeText }, configurable: true });
    const followed = vi.fn();
    open = shutEnginePageMenu(document);
    render(
      <>
        <Letter followed={followed} />
        <LinkMenu />
      </>,
    );
    expect(rightClick(screen.getByText("Read more"))).toBe(false);
    expect(items()).toEqual(["Copy link address", "Open link"]);
    fireEvent.click(screen.getByRole("menuitem", { name: "Copy link address" }));
    await Promise.resolve();
    expect(writeText).toHaveBeenCalledWith("https://kiosk.test/week");
    expect(items()).toEqual([]);

    rightClick(screen.getByText("Read more"));
    fireEvent.click(screen.getByRole("menuitem", { name: "Open link" }));
    expect(followed).toHaveBeenCalledTimes(1);

    rightClick(screen.getByText("write to Ada"));
    fireEvent.click(screen.getByRole("menuitem", { name: "Copy link address" }));
    await Promise.resolve();
    expect(writeText).toHaveBeenLastCalledWith("mailto:ada@brenner.test");
  });

  it("offers a picture's web address, and nothing for a picture or a link without one", async () => {
    const writeText = vi.fn(async () => {});
    Object.defineProperty(navigator, "clipboard", { value: { writeText }, configurable: true });
    open = shutEnginePageMenu(document);
    render(
      <>
        <Letter followed={() => {}} />
        <LinkMenu />
      </>,
    );
    expect(rightClick(screen.getByAltText("Bread"))).toBe(false);
    expect(items()).toEqual(["Copy image address"]);
    fireEvent.click(screen.getByRole("menuitem", { name: "Copy image address" }));
    await Promise.resolve();
    expect(writeText).toHaveBeenCalledWith("https://kiosk.test/bread.png");

    for (const quiet of [screen.getByAltText("Dot"), screen.getByText("Settings")]) {
      expect(rightClick(quiet)).toBe(false);
      expect(items()).toEqual([]);
    }
  });
});

describe("Copy in the desktop window", () => {
  it.each(["email", "number"])("leaves Copy to the engine for a selected %s field", (type) => {
    open = shutEnginePageMenu(document);
    render(<input aria-label="Entry" type={type} defaultValue="42" />);
    const field = screen.getByLabelText<HTMLInputElement>("Entry");
    field.focus();
    field.select();
    expect(field.selectionStart).toBeNull();
    expect(fireEvent.keyDown(field, { key: "c", ctrlKey: true })).toBe(true);
  });

  it("leaves the clipboard alone without a selection, including an empty field", () => {
    open = shutEnginePageMenu(document);
    render(<Window />);
    const line = screen.getByText("Hello, all clear.");
    const field = screen.getByRole<HTMLInputElement>("textbox");
    const copy = { key: "c", ctrlKey: true };
    expect(fireEvent.keyDown(line, copy)).toBe(false);
    window.getSelection()!.setBaseAndExtent(line.firstChild!, 0, line.firstChild!, 5);
    expect(fireEvent.keyDown(line, copy)).toBe(true);
    window.getSelection()!.removeAllRanges();
    field.focus();
    field.value = "Dinner";
    expect(fireEvent.keyDown(field, copy)).toBe(false);
    field.select();
    expect(fireEvent.keyDown(field, copy)).toBe(true);
    expect(fireEvent.keyDown(line, { key: "c", metaKey: true })).toBe(true);
  });
});
