/** @vitest-environment jsdom */
import { cleanup, fireEvent, screen, within } from "@testing-library/react";
import { useEffect, useState } from "react";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { LetterControl, LetterProps } from "../../src/reader/index.js";
import { NONE } from "../../src/host/index.js";
import type { ScreenerBeside } from "../../src/screener/index.js";
import { BESIDE, modelOf, mountPlace, sender, type Asked } from "./screener-world.js";

/**
 * A held letter that carries a folded reply: its body hands out one history control, and the quoted words stand
 * behind the fold the control opens.
 */

let asked: Asked;
beforeEach(() => {
  asked = { flushes: 0 };
  localStorage.clear();
  Element.prototype.animate ??= () => ({ cancel() {}, finished: Promise.resolve() }) as unknown as Animation;
});
afterEach(cleanup);

const twoLetters = (id: string, name: string) =>
  sender(id, name, {
    held: [
      { id: `${id}-1`, subject: `First from ${name}`, time: "09:00", body: "", snippet: "first" },
      { id: `${id}-2`, subject: `Second from ${name}`, time: "09:10", body: "", snippet: "second" },
    ],
  });
const QUEUE = [twoLetters("lena", "Lena Hart"), sender("ben", "Ben Kiln")];
const reading = () => screen.getByRole("region", { name: "Reading" });

/** The body's own history seam: a fold for the second letter alone, its words shown while the fold is open. */
function QuoteBody(p: LetterProps) {
  const { messageId, onControls } = p;
  const [expanded, setExpanded] = useState(false);
  useEffect(() => {
    if (messageId !== "lena-2") {
      onControls?.([]);
      return;
    }
    const controls: readonly LetterControl[] = [
      {
        id: "history",
        label: expanded ? "Hide history" : "Show history",
        expanded,
        onPress: () => setExpanded(!expanded),
      },
    ];
    onControls?.(controls);
  }, [expanded, messageId, onControls]);
  return (
    <div role="article" aria-label={`body ${p.messageId}`}>
      <p>{p.text}</p>
      {p.messageId === "lena-2" && expanded ? <p>the quoted words</p> : null}
    </div>
  );
}

function mount() {
  const beside: ScreenerBeside = {
    ...BESIDE,
    letters: { body: QuoteBody, files: NONE, look: NONE, pictures: NONE },
  };
  mountPlace(modelOf(asked, { waiting: QUEUE, waitingCount: 2 }), { beside });
  return within(reading());
}

describe("a held letter's folded reply", () => {
  it("the history control opens the quote, named for what pressing it does", () => {
    const detail = mount();
    const show = detail.getByRole("button", { name: "Show history" });
    expect(show.getAttribute("aria-expanded")).toBe("false");
    fireEvent.click(show);
    expect(detail.getByText("the quoted words")).toBeTruthy();
    const hide = detail.getByRole("button", { name: "Hide history" });
    expect(hide.getAttribute("aria-expanded")).toBe("true");
  });

  it("shutting the fold hides the quote, and the other letter never offers one", () => {
    const detail = mount();
    fireEvent.click(detail.getByRole("button", { name: "Show history" }));
    fireEvent.click(detail.getByRole("button", { name: "Hide history" }));
    expect(detail.queryByText("the quoted words")).toBeNull();
    expect(detail.getAllByRole("button", { name: "Show history" })).toHaveLength(1);
    const first = detail.getByRole("article", { name: "body lena-1" });
    expect(within(first).queryByRole("button", { name: /history/ })).toBeNull();
  });
});
