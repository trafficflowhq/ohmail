/** @vitest-environment jsdom */
import { cleanup, render } from "@testing-library/react";
import { createPortal } from "react-dom";
import { useState } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { Menu, MenuItem } from "../../src/base/index.js";
import { portalRenderer } from "../../src/base/Overlays/portal-renderer.js";

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

/** Rooms kept to the window and to the two hosts, and the trigger's place; read by class. */
function mockGeometry() {
  const windowBox = new DOMRect(0, 0, 780, 780);
  const modalBox = new DOMRect(40, 40, 560, 560);
  let triggerBox = new DOMRect(0, 0, 200, 180);
  vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(function (this: HTMLElement) {
    if (this.classList.contains("trigger")) return triggerBox;
    if (this.closest('[aria-modal="true"]')) return modalBox;
    return windowBox;
  });
  vi.spyOn(HTMLElement.prototype, "offsetWidth", "get").mockReturnValue(200);
  vi.spyOn(HTMLElement.prototype, "offsetHeight", "get").mockReturnValue(160);
  return {
    moveTrigger(x: number, y: number) {
      triggerBox = new DOMRect(x, y, 200, 30);
    },
  };
}

/** The trigger, a section that is or is not modal, and one open menu anchored on the trigger. */
function Scene({ onClose, modal }: { onClose: () => void; modal: boolean }) {
  const [trigger, setTrigger] = useState<HTMLButtonElement | null>(null);
  return (
    <>
      <div className={modal ? "host-modal" : "host-body"} aria-modal={modal ? "true" : undefined}>
        <button ref={setTrigger} className="trigger" type="button">
          mark
        </button>
        {trigger ? (
          <Menu open portal anchor={trigger} onClose={onClose} label="Sign">
            <MenuItem onPress={() => {}}>Smile</MenuItem>
          </Menu>
        ) : null}
      </div>
    </>
  );
}

function withProvider(modal: boolean, onClose: () => void) {
  return (
    <portalRenderer.Provider value={createPortal}>
      <Scene modal={modal} onClose={onClose} />
    </portalRenderer.Provider>
  );
}

describe("Menu when its portal host changes", () => {
  it("places the menu by the trigger at once when the modal host goes away", () => {
    mockGeometry();
    const onClose = vi.fn();
    const { rerender } = render(withProvider(true, onClose));
    const menu = document.querySelector<HTMLElement>(".oh-menu");
    expect(menu).not.toBeNull();
    expect(menu?.parentElement?.classList.contains("oh-over")).toBe(true);
    expect(menu?.closest('[aria-modal="true"]')).not.toBeNull();
    // By the trigger (0, 0, 200, 180) inside the section's room (40, 40, 560, 560): open below it.
    expect(menu?.style.left).toBe("8px");
    expect(menu?.style.top).toBe("148px");
    // The page first commits that the section is no longer modal; the next render sees the new host.
    rerender(withProvider(false, onClose));
    rerender(withProvider(false, onClose));
    const moved = document.querySelector<HTMLElement>(".oh-menu");
    expect(moved?.parentElement?.classList.contains("oh-over")).toBe(true);
    expect(moved?.closest('[aria-modal="true"]')).toBeNull();
    // Against the whole window (780 by 780) the same trigger sits 188 below its top edge.
    expect(moved?.style.left).toBe("8px");
    expect(moved?.style.top).toBe("188px");
  });

  it("follows the trigger after the move and returns to the section, dismissible once", () => {
    const geometry = mockGeometry();
    const onClose = vi.fn();
    const { rerender } = render(withProvider(true, onClose));
    const menu = document.querySelector<HTMLElement>(".oh-menu");
    expect(menu).not.toBeNull();
    expect(menu?.closest('[aria-modal="true"]')).not.toBeNull();
    geometry.moveTrigger(300, 200);
    window.dispatchEvent(new Event("resize"));
    expect(menu?.style.left).toBe("260px");
    expect(menu?.style.top).toBe("198px");
    rerender(withProvider(false, onClose));
    rerender(withProvider(false, onClose));
    const away = document.querySelector<HTMLElement>(".oh-menu");
    expect(away?.closest('[aria-modal="true"]')).toBeNull();
    expect(away?.style.left).toBe("300px");
    expect(away?.style.top).toBe("238px");
    expect(menu?.isConnected).toBe(false);
    geometry.moveTrigger(320, 220);
    window.dispatchEvent(new Event("resize"));
    expect(away?.style.left).toBe("320px");
    expect(away?.style.top).toBe("258px");
    expect(menu?.style.left).toBe("260px");
    expect(menu?.style.top).toBe("198px");
    rerender(withProvider(true, onClose));
    rerender(withProvider(true, onClose));
    const returned = document.querySelector<HTMLElement>(".oh-menu");
    expect(returned?.parentElement?.classList.contains("oh-over")).toBe(true);
    expect(returned?.closest('[aria-modal="true"]')).not.toBeNull();
    expect(returned?.style.left).toBe("280px");
    expect(returned?.style.top).toBe("218px");
    document.body.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
    expect(onClose).toHaveBeenCalledTimes(1);
  });
});
