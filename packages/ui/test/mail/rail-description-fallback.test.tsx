/** @vitest-environment jsdom */
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { RailEntry, RailFoot } from "../../src/mail/index.js";

afterEach(cleanup);

/* A reader that takes no aria-description hears only the hidden words the button describes itself by. */
function spokenDescription(button: Element): string | null {
  const id = button.getAttribute("aria-describedby");
  if (!id) return null;
  return document.getElementById(id)?.textContent ?? null;
}

describe("the description reaches an older reader", () => {
  it("a folder's path, a count's meaning and the account's destination are all heard", () => {
    render(
      <>
        <RailEntry kind="sub" label="Bills, 3 unread, Work" title="Work / Bills">
          Bills
        </RailEntry>
        <RailEntry kind="place" label="News 3" title="3 new since you were here">
          News
        </RailEntry>
        <RailFoot
          account={{ name: "Studio", address: "A", note: "3 calendars", title: "Account settings" }}
        />
      </>,
    );
    const bills = screen.getByRole("button", { name: "Bills, 3 unread, Work" });
    expect(spokenDescription(bills)).toBe("Work / Bills");
    const news = screen.getByRole("button", { name: "News 3" });
    expect(spokenDescription(news)).toBe("3 new since you were here");
    const account = screen.getByRole("button", { name: "Studio · 3 calendars · A" });
    expect(spokenDescription(account)).toBe("Account settings");
  });

  it("a status description wins, and a title already heard says nothing", () => {
    render(
      <>
        <RailEntry
          kind="place"
          label="News 3"
          status={{ mark: null, description: "Checking" }}
          title="3 new since you were here"
        >
          News
        </RailEntry>
        <RailEntry kind="sub" label="Bills, 3 unread, Work" title="Bills">
          Bills
        </RailEntry>
      </>,
    );
    const news = screen.getByRole("button", { name: "News 3" });
    expect(spokenDescription(news)).toBe("Checking");
    const bills = screen.getByRole("button", { name: "Bills, 3 unread, Work" });
    expect(bills.getAttribute("aria-describedby")).toBeNull();
  });
});
