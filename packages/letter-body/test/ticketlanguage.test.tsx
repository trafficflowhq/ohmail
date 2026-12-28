/** @vitest-environment jsdom */
import { cleanup, render } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { BodyText } from "../src/BodyText";
import { setBodyWords } from "../src/words";

// The ticket line sits on the first page; the rest fills the pages behind it.
const longText = "[Ticket](https://example.org)\n" + "x".repeat(66_000);

afterEach(() => {
  setBodyWords(null);
  cleanup();
});

describe("the link title of an already drawn page follows the words", () => {
  it("says the German title once the words change, while the paging button updates", () => {
    const { container, rerender } = render(<BodyText text={longText} />);
    expect(container.querySelector<HTMLAnchorElement>(".msg-page a")?.getAttribute("title")).toBe(
      "Goes to example.org",
    );

    setBodyWords({
      locale: "de",
      translatorOf: (namespace) =>
        namespace === "bodyText"
          ? (key, values) =>
              key === "linkTitle"
                ? `Führt zu ${values?.host}`
                : key === "more"
                  ? "Mehr"
                  : ""
          : null,
    });
    rerender(<BodyText text={longText} />);

    expect(container.querySelector("button.msg-page-more")?.textContent).toContain("Mehr");
    expect(container.querySelector<HTMLAnchorElement>(".msg-page a")?.getAttribute("title")).toBe(
      "Führt zu example.org",
    );
  });
});