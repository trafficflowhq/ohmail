/** @vitest-environment jsdom */
/*
 * The date menu holds a date field and the month in one dialog. When the field sits inside the
 * dialog it holds the keys while the month draws; when it sits outside, the month takes the keys
 * on its day, as a picker on its own does.
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import { useRef } from "react";
import { cleanup, render, screen } from "@testing-library/react";
import { MiniMonth } from "@ohmail/ui/calendar";
import { useOverlayFocus } from "../../src/base/Overlays/overlay-focus.js";

afterEach(cleanup);

const WEEKDAYS = ["M", "T", "W", "T", "F", "S", "S"];
const DAYS = [{ id: "d", number: "16", label: "Mon 16" }];

function Panel({ fieldInside }: { fieldInside: boolean }) {
  const box = useRef<HTMLDivElement | null>(null);
  const field = useRef<HTMLInputElement | null>(null);
  const press = vi.fn();
  useOverlayFocus(true, box, () => field.current);
  const input = <input ref={field} type="date" aria-label="date" />;
  return (
    <div>
      {fieldInside ? null : input}
      <div ref={box} role="dialog" aria-label="Go to date">
        {fieldInside ? input : null}
        <MiniMonth weekdays={WEEKDAYS} days={DAYS} onDayPress={press} takesKeys />
      </div>
    </div>
  );
}

describe("the month beside a date field", () => {
  it("leaves the keys to the field of the same dialog", () => {
    render(<Panel fieldInside />);
    expect(document.activeElement).toBe(screen.getByLabelText("date"));
    expect(screen.getByRole("button", { name: "Mon 16" }).tabIndex).toBe(0);
  });

  it("takes the keys on its day when the field sits outside the dialog", () => {
    render(<Panel fieldInside={false} />);
    expect(document.activeElement).toBe(screen.getByRole("button", { name: "Mon 16" }));
  });
});
