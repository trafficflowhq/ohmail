/** @vitest-environment jsdom */
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render } from "@testing-library/react";
import { MessageBody } from "../../../packages/letter-body/src/MessageBody";
import { qhFixtures } from "../../../packages/client-engine/test/quoted-history-fixtures.js";

/**
 * THE PRESS ON A FRAMED LETTER'S HISTORY HANDLE ARRIVES AT THE OPENER WITH ITS TARGET: the envelope
 * opener can tell WHICH handle was focused, so the reader can return focus to that same button.
 * The ordinary fold press (no envelope) still never reaches the opener.
 */
afterEach(cleanup);
const fx = (id: string) => qhFixtures().find((f) => f.id === id)!;

describe("press on the framed history handle", () => {
  it("the opener receives the focused handle's own press", () => {
    // The target is read while the click is live: the event's currentTarget is gone afterwards.
    let pressed: EventTarget | null | undefined;
    const { container } = render(
      <MessageBody
        owner={null}
        messageId="m1"
        text=""
        envelope="note"
        subject="Fwd: News"
        html={"<p>See below</p><p>---------- Forwarded message ---------</p><p>Original letter</p>"}
        onOpenEnvelope={(event) => {
          pressed = event?.currentTarget;
        }}
      />,
    );
    expect(container.querySelector("iframe"), "the letter is framed").not.toBeNull();
    const handle = container.querySelector<HTMLButtonElement>("button.oh-history-handle")!;
    handle.focus();
    expect(document.activeElement, "the handle holds focus").toBe(handle);
    fireEvent.click(handle);
    expect(pressed, "the opener is handed that exact button").toBe(handle);
  });

  it("without an envelope the press expands the fold and never opens", () => {
    const onOpenEnvelope = vi.fn();
    const { container } = render(
      <MessageBody owner={null} messageId="m1" text="" html={fx("13").html} onOpenEnvelope={onOpenEnvelope} />,
    );
    const handle = container.querySelector<HTMLButtonElement>("button.oh-history-handle")!;
    expect(handle.getAttribute("aria-expanded"), "folded to start").toBe("false");
    fireEvent.click(handle);
    expect(handle.getAttribute("aria-expanded"), "the press expands").toBe("true");
    expect(onOpenEnvelope, "the opener stays out of the ordinary fold").not.toHaveBeenCalled();
  });
});