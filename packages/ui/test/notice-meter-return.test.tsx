/** @vitest-environment jsdom */
/**
 * The notice's answers keep the keys through a load: the press's place passes to the meter while
 * the load runs and back to the same answer when it fails or ends.
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, render } from "@testing-library/react";
import { Notice } from "../src/base/Feedback/Notice.js";

afterEach(cleanup);

describe("the notice's place through a load", () => {
  it("carries the press's focus to the meter and back to the restored answer", () => {
    const press = vi.fn();
    const view = render(
      <Notice place="bar" title="Calendar" acts={[{ label: "Load earlier", onPress: press }]} />,
    );
    const button = view.container.querySelector<HTMLButtonElement>(".oh-notice-acts button")!;
    button.focus();
    expect(document.activeElement).toBe(button);

    view.rerender(<Notice place="bar" title="Calendar" progressPercent={null} line="Loading" />);
    const meter = view.container.querySelector<HTMLElement>(".oh-notice-meter")!;
    expect(meter.getAttribute("tabindex")).toBe("-1");
    expect(document.activeElement).toBe(meter);

    view.rerender(
      <Notice
        place="bar"
        title="Calendar"
        line="Failed"
        acts={[{ label: "Load earlier", onPress: press }]}
      />,
    );
    const restored = view.container.querySelector<HTMLButtonElement>(".oh-notice-acts button")!;
    expect(restored).not.toBe(button);
    expect(document.activeElement).toBe(restored);
  });

  it("leaves a focus outside the notice where it is", () => {
    const outside = document.createElement("button");
    document.body.append(outside);
    const press = vi.fn();
    const view = render(
      <Notice place="bar" title="Calendar" acts={[{ label: "Load earlier", onPress: press }]} />,
    );
    outside.focus();
    expect(document.activeElement).toBe(outside);

    view.rerender(<Notice place="bar" title="Calendar" progressPercent={null} line="Loading" />);
    expect(document.activeElement).toBe(outside);

    view.rerender(
      <Notice
        place="bar"
        title="Calendar"
        line="Failed"
        acts={[{ label: "Load earlier", onPress: press }]}
      />,
    );
    expect(document.activeElement).toBe(outside);
    outside.remove();
  });
});
