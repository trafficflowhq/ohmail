/** @vitest-environment jsdom */
/**
 * WHICH MAILBOX, A RUN NAMING NONE: the mailbox buttons come before the leaving verb, so a step opens with the
 * keys on the first mailbox, not on "Not now". A mailbox chosen elsewhere keeps the keys; with no mailbox
 * pressable the leaving verb takes them.
 */
import { cleanup, render } from "@testing-library/react";
import { useRef, type ReactNode } from "react";
import { afterEach, describe, expect, it } from "vitest";
import { Page } from "@ohmail/ui/base";
import { useStepEntry } from "../../../src/mailboxes/first-run/focus.js";

function StageOf({ children }: { readonly children: ReactNode }) {
  const root = useRef<HTMLDivElement | null>(null);
  useStepEntry(root, "choose");
  return (
    <div ref={root} role="dialog" aria-label="Set up" tabIndex={-1}>
      {children}
    </div>
  );
}

/** A control of the app, behind where the stage opens, holding the keys. */
function behind(): HTMLButtonElement {
  const button = document.createElement("button");
  button.textContent = "Set up";
  document.body.append(button);
  button.focus();
  return button;
}

function Choose({
  firstDisabled = false,
  secondDisabled = false,
}: {
  readonly firstDisabled?: boolean;
  readonly secondDisabled?: boolean;
}) {
  return (
    <StageOf>
      <form tabIndex={-1}>
        <Page
          material={
            <>
              <button type="button" disabled={firstDisabled}>
                Cedar
              </button>
              <button type="button" disabled={secondDisabled}>
                Birch
              </button>
            </>
          }
          acts={<button type="submit">Not now</button>}
        >
          Choose
        </Page>
      </form>
    </StageOf>
  );
}

afterEach(() => {
  cleanup();
  document.body.replaceChildren();
});

describe("the keys as the mailbox question opens", () => {
  it("the first mailbox takes the keys on mount, and a mailbox chosen later stays", () => {
    behind();
    const { rerender } = render(<Choose />);
    expect(document.activeElement?.textContent).toBe("Cedar");
    const second = [...document.querySelectorAll("button")].find((b) => b.textContent === "Birch")!;
    second.focus();
    rerender(<Choose />);
    expect(document.activeElement?.textContent).toBe("Birch");
  });

  it("with no mailbox pressable the leaving verb takes the keys", () => {
    behind();
    render(<Choose firstDisabled secondDisabled />);
    expect(document.activeElement?.textContent).toBe("Not now");
  });
});
