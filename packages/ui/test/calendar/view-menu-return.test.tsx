/** @vitest-environment jsdom */
import { afterEach, describe, expect, it, vi } from "vitest";
import { createRef, useRef, type RefObject } from "react";
import { cleanup, render, screen } from "@testing-library/react";
import { ViewSwitch } from "../../src/calendar/Shell/ViewSwitch.js";
import { useOverlayFocus } from "../../src/base/Overlays/overlay-focus.js";

afterEach(cleanup);

const VIEWS = [
  { value: "day", label: "Day" },
  { value: "week", label: "Week" },
];

/** A stand-in for the views menu: its keys go to the Item and return to the capsule ref on close. */
function MenuStand({ capsuleRef }: { capsuleRef: RefObject<HTMLButtonElement | null> }) {
  const box = useRef<HTMLDivElement | null>(null);
  useOverlayFocus(
    true,
    box,
    (el) => el.querySelector("button"),
    () => capsuleRef.current,
  );
  return (
    <div ref={box}>
      <button type="button">Item</button>
    </div>
  );
}

function scene() {
  const capsuleRef = createRef<HTMLButtonElement>();
  const onOpen = vi.fn();
  const onChange = vi.fn();
  const theSwitch = (extra: { compact?: boolean; menuOpen?: boolean } = {}) => (
    <ViewSwitch
      label="View"
      views={VIEWS}
      value="week"
      onChange={onChange}
      onOpen={onOpen}
      capsuleRef={capsuleRef}
      {...extra}
    />
  );
  return { capsuleRef, onOpen, onChange, theSwitch };
}

describe("the views menu returns its keys when the head widens", () => {
  it("hands them to the taken segment when the switch widens with the menu open", () => {
    const { capsuleRef, onOpen, onChange, theSwitch } = scene();
    const { rerender } = render(theSwitch({ compact: true }));
    screen.getByRole("button", { name: "Week" }).focus();
    rerender(
      <>
        {theSwitch({ compact: true, menuOpen: true })}
        <MenuStand capsuleRef={capsuleRef} />
      </>,
    );
    expect(document.activeElement).toBe(screen.getByRole("button", { name: "Item" }));
    rerender(
      <>
        {theSwitch()}
        <MenuStand capsuleRef={capsuleRef} />
      </>,
    );
    expect(document.activeElement).toBe(screen.getByRole("button", { name: "Item" }));
    rerender(theSwitch());
    expect(document.activeElement).toBe(screen.getByRole("button", { name: "Week" }));
    expect(onChange).not.toHaveBeenCalled();
    expect(onOpen).not.toHaveBeenCalled();
  });

  it("returns them to the capsule when the switch stays narrow", () => {
    const { capsuleRef, onChange, theSwitch } = scene();
    const capsule = theSwitch({ compact: true });
    const { rerender } = render(capsule);
    screen.getByRole("button", { name: "Week" }).focus();
    rerender(
      <>
        {theSwitch({ compact: true, menuOpen: true })}
        <MenuStand capsuleRef={capsuleRef} />
      </>,
    );
    rerender(capsule);
    expect(document.activeElement).toBe(screen.getByRole("button", { name: "Week" }));
    expect(onChange).not.toHaveBeenCalled();
  });
});
