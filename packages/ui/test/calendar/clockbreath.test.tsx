/** @vitest-environment jsdom */
import { afterEach, describe, expect, it } from "vitest";
import { cleanup, render } from "@testing-library/react";
import { InvitationCard } from "@ohmail/ui/calendar";

afterEach(cleanup);

describe("the time paragraph of an updated invitation", () => {
  it("separates the struck old time from the new one for the ear, without showing a space", () => {
    const { container } = render(
      <InvitationCard kind="Updated" title="Review" when="11:00–11:30" was="10:00–10:30" />,
    );
    const when = container.querySelector<HTMLParagraphElement>("p.oh-invcard-when");
    expect(when?.textContent).toBe("10:00–10:30, 11:00–11:30");
    expect(when?.querySelector("s.oh-invcard-was")?.textContent).toBe("10:00–10:30");
    expect(when?.querySelector("s.oh-invcard-was")?.nextElementSibling?.className).toBe("oh-vh");
    expect(when?.querySelector("span.oh-vh")?.textContent).toBe(", ");
  });

  it("says the new time alone when there is no old one", () => {
    const { container, rerender } = render(
      <InvitationCard kind="Updated" title="Review" when="11:00–11:30" was="10:00–10:30" />,
    );
    const when = container.querySelector<HTMLParagraphElement>("p.oh-invcard-when");
    expect(when?.querySelector("span.oh-vh")?.textContent).toBe(", ");
    rerender(<InvitationCard kind="Updated" title="Review" when="11:00–11:30" />);
    expect(when?.textContent).toBe("11:00–11:30");
    expect(when?.querySelector(".oh-vh")).toBeNull();
    expect(when?.querySelector("s")).toBeNull();
  });
});
