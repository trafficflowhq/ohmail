/** @vitest-environment jsdom */
/**
 * After a load, the focus returns to the very answer that had it: the one focused before keeps
 * its place, not the first one, and a disabled one hands over to the first enabled answer.
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, render } from "@testing-library/react";
import { Notice } from "../src/base/Feedback/Notice.js";

afterEach(cleanup);

describe("the notice gives the place back to the same answer", () => {
  it("returns to the answer that had focus, not the first one", () => {
    const early = vi.fn();
    const later = vi.fn();
    const view = render(
      <Notice
        place="bar"
        title="Calendar"
        acts={[
          { label: "Earlier", onPress: early },
          { label: "Later", onPress: later },
        ]}
      />,
    );
    const before = view.container.querySelectorAll<HTMLButtonElement>(".oh-notice-acts button");
    before[1]!.focus();
    expect(document.activeElement).toBe(before[1]);

    view.rerender(<Notice place="bar" title="Calendar" progressPercent={null} line="Loading" />);
    expect(document.activeElement).toBe(view.container.querySelector<HTMLElement>(".oh-notice-meter"));

    view.rerender(
      <Notice
        place="bar"
        title="Calendar"
        acts={[
          { label: "Earlier", onPress: early },
          { label: "Later", onPress: later },
        ]}
      />,
    );
    const back = view.container.querySelectorAll<HTMLButtonElement>(".oh-notice-acts button");
    expect(back[1]!.textContent).toBe("Later");
    expect(document.activeElement).toBe(back[1]);
    expect(early).not.toHaveBeenCalled();
    expect(later).not.toHaveBeenCalled();
  });

  it("hands over to the first enabled answer when the focused one is disabled", () => {
    const early = vi.fn();
    const later = vi.fn();
    const view = render(
      <Notice
        place="bar"
        title="Calendar"
        acts={[
          { label: "Earlier", onPress: early },
          { label: "Later", onPress: later },
        ]}
      />,
    );
    const before = view.container.querySelectorAll<HTMLButtonElement>(".oh-notice-acts button");
    before[1]!.focus();
    expect(document.activeElement).toBe(before[1]);

    view.rerender(<Notice place="bar" title="Calendar" progressPercent={null} line="Loading" />);
    expect(document.activeElement).toBe(view.container.querySelector<HTMLElement>(".oh-notice-meter"));

    view.rerender(
      <Notice
        place="bar"
        title="Calendar"
        acts={[
          { label: "Earlier", onPress: early },
          { label: "Later", onPress: later, disabled: true },
        ]}
      />,
    );
    const back = view.container.querySelectorAll<HTMLButtonElement>(".oh-notice-acts button");
    expect(back[0]!.textContent).toBe("Earlier");
    expect(document.activeElement).toBe(back[0]);
    expect(early).not.toHaveBeenCalled();
    expect(later).not.toHaveBeenCalled();
  });
});
