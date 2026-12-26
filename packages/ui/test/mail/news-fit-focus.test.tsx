/** @vitest-environment jsdom */
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Message } from "../../src/mail/index.js";

beforeEach(() => {
  vi.spyOn(Element.prototype, "clientHeight", "get").mockReturnValue(60);
  vi.spyOn(Element.prototype, "scrollHeight", "get").mockReturnValue(60);
});
afterEach(() => {
  vi.restoreAllMocks();
  cleanup();
});

const head = <p>Sender</p>;

describe("when a folded letter fits and its body arrives, the keys stay on the card", () => {
  it("the focused Expand control hands focus to the article it sat in", () => {
    const view = render(
      <Message
        head={head}
        subject="News"
        clip={{ open: false, word: "Expand", pending: true, incomplete: true }}
      >
        Hi
      </Message>,
    );
    screen.getByRole("button", { name: "Expand" }).focus();
    view.rerender(
      <Message head={head} subject="News" clip={{ open: false, word: "Expand" }}>
        Hi
      </Message>,
    );
    expect(screen.queryByRole("button", { name: "Expand" })).toBeNull();
    const article = screen.getByRole("article");
    expect(document.activeElement).toBe(article);
    expect(article.getAttribute("tabindex")).toBe("-1");
  });

  it("a focused sibling keeps its focus when the control goes", () => {
    const view = render(
      <>
        <button>Outside</button>
        <Message
          head={head}
          subject="News"
          clip={{ open: false, word: "Expand", pending: true, incomplete: true }}
        >
          Hi
        </Message>
      </>,
    );
    screen.getByRole("button", { name: "Outside" }).focus();
    view.rerender(
      <>
        <button>Outside</button>
        <Message head={head} subject="News" clip={{ open: false, word: "Expand" }}>
          Hi
        </Message>
      </>,
    );
    expect(document.activeElement?.textContent).toBe("Outside");
  });
});
