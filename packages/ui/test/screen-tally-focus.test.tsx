/** @vitest-environment jsdom */
/**
 * The tally answer keeps its focus when another message arrives: only its label counts up.
 *
 * The button node must survive the rerender (same key), so the person who had it focused keeps
 * their place on it. Without the shared action id the label change remounts the node and focus
 * falls to the body.
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, render } from "@testing-library/react";
import { Notice } from "../src/base/Feedback/Notice.js";

afterEach(cleanup);

// The action id rides on a variable, not an inline literal, so the test also runs on a source
// where the field is not yet in the type.
type TallyAct = { label: string; onPress: () => void; actionId?: string; busy?: boolean };

describe("the tally answer keeps focus when the count rises", () => {
  it("keeps the focused button when its label counts up", () => {
    const first = vi.fn();
    const second = vi.fn();
    const before: TallyAct[] = [{ label: "Screen 3", onPress: first, actionId: "screen" }];
    const after: TallyAct[] = [{ label: "Screen 4", onPress: second, actionId: "screen" }];
    const view = render(<Notice place="bar" title="3 waiting" acts={before} />);
    const button = view.container.querySelector<HTMLButtonElement>(".oh-notice-acts button")!;
    expect(button.textContent).toBe("Screen 3");

    button.focus();
    expect(document.activeElement).toBe(button);

    view.rerender(<Notice place="bar" title="4 waiting" acts={after} />);
    const kept = view.container.querySelector<HTMLButtonElement>(".oh-notice-acts button")!;
    // Same node, new words, still focused.
    expect(kept).toBe(button);
    expect(kept.textContent).toBe("Screen 4");
    expect(document.activeElement).toBe(button);

    kept.click();
    expect(second).toHaveBeenCalledTimes(1);
    expect(first).not.toHaveBeenCalled();
  });

  it("stays focused and refuses a second press once busy", () => {
    const press = vi.fn();
    const idle: TallyAct[] = [{ label: "Screen 4", onPress: press, actionId: "screen" }];
    const busyActs: TallyAct[] = [{ label: "Screen 5", onPress: press, actionId: "screen", busy: true }];
    const view = render(<Notice place="bar" title="4 waiting" acts={idle} />);
    const button = view.container.querySelector<HTMLButtonElement>(".oh-notice-acts button")!;

    button.focus();
    view.rerender(<Notice place="bar" title="5 waiting" acts={busyActs} />);
    const kept = view.container.querySelector<HTMLButtonElement>(".oh-notice-acts button")!;
    expect(kept).toBe(button);
    expect(document.activeElement).toBe(button);
    expect(button.getAttribute("aria-busy")).toBe("true");

    button.click();
    expect(press).toHaveBeenCalledTimes(0);
  });
});
