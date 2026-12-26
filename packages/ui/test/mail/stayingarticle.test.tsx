/** @vitest-environment jsdom */
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { Message } from "../../src/mail/index.js";

afterEach(cleanup);

const head = <p>Sender</p>;

describe("when a news letter loses its whole clip, the keys stay on the article", () => {
  it("the focused Collapse control hands focus to the article it sat in", () => {
    const view = render(
      <>
        <button>Outside</button>
        <Message head={head} subject="News" clip={{ open: true, word: "Collapse" }}>
          Hi
        </Message>
      </>,
    );
    const article = screen.getByRole("article");
    screen.getByRole("button", { name: "Collapse" }).focus();
    view.rerender(
      <>
        <button>Outside</button>
        <Message head={head} subject="News">
          Hi
        </Message>
      </>,
    );
    expect(screen.getByRole("article")).toBe(article);
    expect(screen.queryByRole("button", { name: "Collapse" })).toBeNull();
    expect(document.activeElement).toBe(article);
    expect(article.getAttribute("tabindex")).toBe("-1");
  });

  it("a focused sibling keeps its focus when the whole clip goes", () => {
    const view = render(
      <>
        <button>Outside</button>
        <Message head={head} subject="News" clip={{ open: true, word: "Collapse" }}>
          Hi
        </Message>
      </>,
    );
    screen.getByRole("button", { name: "Outside" }).focus();
    view.rerender(
      <>
        <button>Outside</button>
        <Message head={head} subject="News">
          Hi
        </Message>
      </>,
    );
    expect(document.activeElement?.textContent).toBe("Outside");
    expect(screen.getByRole("article").hasAttribute("tabindex")).toBe(false);
  });
});
