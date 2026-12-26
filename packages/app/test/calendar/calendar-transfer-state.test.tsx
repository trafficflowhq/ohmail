/** @vitest-environment jsdom */
import { cleanup, fireEvent, render } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ActionPanel } from "@ohmail/ui/mail";
import { useEventCardActions } from "../../src/calendar/use-event-card-actions.js";

vi.mock("../../src/calendar/DraftCalendarMenu.js", () => ({
  CalendarMenuItems: () => null,
}));
vi.mock("../../src/frame/commands.js", () => ({
  useFrame: () => ({ plan: { device: "desktop" } }),
}));
vi.mock("../../src/text/index.js", () => ({
  useText: () => (key: string) => key,
}));

const input = {
  event: { viewOnly: false },
  actions: { busy: false, question: null, proposal: { baseOf: () => undefined } },
  edit: null,
  removable: null,
  destinations: [{}],
  invited: false,
} as unknown as Parameters<typeof useEventCardActions>[0];

function Harness({ withMail }: { withMail?: boolean }) {
  const result = useEventCardActions({
    ...input,
    ...(withMail ? { mail: { id: "mail", label: "Mail" } } : {}),
  });
  return <ActionPanel label="Actions" items={result.items} />;
}

afterEach(cleanup);

describe("the move verb says its menu is shut, then open", () => {
  it("announces the menu on the move verb and turns it while the menu stands", () => {
    const view = render(<Harness />);
    const move = view.getByRole("button", { name: "actions.moveTo" });
    expect(move.getAttribute("aria-haspopup")).toBe("menu");
    expect(move.getAttribute("aria-expanded")).toBe("false");
    expect(move.querySelector(".oh-actionpanel-caret")).toBeNull();
    fireEvent.click(move);
    expect(move.getAttribute("aria-expanded")).toBe("true");
    expect(move.querySelector(".oh-actionpanel-caret")).toBeNull();
  });

  it("leaves an ordinary verb without the menu announcement", () => {
    const view = render(<Harness withMail />);
    const mail = view.getByRole("button", { name: "Mail" });
    expect(mail.getAttribute("aria-haspopup")).toBeNull();
    expect(mail.getAttribute("aria-expanded")).toBeNull();
  });
});
