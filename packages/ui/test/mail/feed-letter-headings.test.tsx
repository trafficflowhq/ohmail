/** @vitest-environment jsdom */
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { Message, MessageHead } from "../../src/mail/index.js";

afterEach(cleanup);

const head = (
  <MessageHead
    sender={{ name: "Ada", address: "ada@example.org" }}
    stamp={{ when: "Tue 09:40", full: false, title: "Tuesday, 09:40" }}
  />
);

describe("the letters of a feed are named by their subjects", () => {
  it("each article is found by its own subject and points at its own heading", () => {
    render(
      <>
        <Message head={head} subject="Invoice" position={{ at: 1, total: 2 }}>
          Letter
        </Message>
        <Message head={head} subject="Meeting" position={{ at: 2, total: 2 }}>
          Letter
        </Message>
      </>,
    );
    const invoice = screen.getByRole("article", { name: "Invoice" });
    const meeting = screen.getByRole("article", { name: "Meeting" });
    expect(invoice.getAttribute("aria-posinset")).toBe("1");
    expect(meeting.getAttribute("aria-posinset")).toBe("2");
    const invoiceHeading = document.getElementById(invoice.getAttribute("aria-labelledby") ?? "");
    const meetingHeading = document.getElementById(meeting.getAttribute("aria-labelledby") ?? "");
    expect(invoiceHeading?.tagName).toBe("H2");
    expect(invoiceHeading?.textContent).toBe("Invoice");
    expect(meetingHeading?.tagName).toBe("H2");
    expect(meetingHeading?.textContent).toBe("Meeting");
    expect(invoiceHeading).not.toBe(meetingHeading);
  });

  it("a positioned letter without a subject stays unnamed and headingless", () => {
    render(
      <Message head={head} position={{ at: 1, total: 2 }}>
        Letter
      </Message>,
    );
    const article = screen.getByRole("article");
    expect(article.hasAttribute("aria-labelledby")).toBe(false);
    expect(article.querySelector("h2")).toBeNull();
  });
});
