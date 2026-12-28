/** @vitest-environment jsdom */
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import type { ReactNode } from "react";
import { SubjectContact } from "../../src/reader/contact/SubjectContact.js";
import { TextProvider } from "../../src/text/index.js";
import en from "../../messages/screener.en.json" with { type: "json" };

const mocks = vi.hoisted(() => ({ report: vi.fn() }));

vi.mock("../../src/frame/index.js", () => ({ useReport: () => mocks.report }));
vi.mock("@ohmail/ui/base", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@ohmail/ui/base")>()),
  Dialog: ({ children }: { children?: ReactNode }) => <div>{children}</div>,
}));

const context = {
  address: "a@example.invalid",
  token: null,
  subject: "Rain",
  messages: [{ subject: "Rain" }, { subject: "Train" }],
} as never;

const mount = () =>
  render(
    <TextProvider locale="en" messages={en as never} timeZone="UTC">
      <SubjectContact
        input={{} as never}
        context={context}
        places={[{ value: "reads", label: "Reads" }]}
        onClose={() => {}}
        nobody={false}
      />
    </TextProvider>,
  );

afterEach(cleanup);

it("describes the retro switch with the match count before anything changes", () => {
  mount();
  const status = screen.getByRole("status");
  const toggle = screen.getByRole("switch", {
    name: "Move mail already here",
    description: "Goes to · 2 of 2 match",
  });
  expect(toggle.getAttribute("aria-describedby")).toBe(status.id);
});

it("follows the count while typing, with one status and focus kept in the textbox", () => {
  mount();
  const box = screen.getByRole("textbox");
  box.focus();
  fireEvent.change(box, { target: { value: "Train" } });
  const statuses = screen.getAllByRole("status");
  expect(statuses).toHaveLength(1);
  const toggle = screen.getByRole("switch", {
    name: "Move mail already here",
    description: "Goes to · 1 of 2 matches",
  });
  expect(toggle.getAttribute("aria-describedby")).toBe(statuses[0].id);
  expect(document.activeElement).toBe(box);
});
