/** @vitest-environment jsdom */
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import type { ReactNode } from "react";
import { SubjectContact } from "../../src/reader/contact/SubjectContact.js";

const mocks = vi.hoisted(() => ({ report: vi.fn() }));

vi.mock("../../src/frame/index.js", () => ({ useReport: () => mocks.report }));
vi.mock("../../src/text/index.js", () => ({
  useText: () => (key: string, values?: Record<string, unknown>) => {
    if (key === "sectionWhere") return "Goes to";
    if (key === "subjectMatchCount")
      return `Goes to · ${String(values?.hit)} of ${String(values?.total)} match`;
    return key;
  },
}));
vi.mock("@ohmail/ui/base", () => ({
  Dialog: ({ children }: { children?: ReactNode }) => <div>{children}</div>,
  Field: ({ label, value, onChange }: { label: string; value: string; onChange: (term: string) => void }) => (
    <label>
      {label}
      <input value={value} onChange={(event) => onChange(event.target.value)} />
    </label>
  ),
  RadioLines: ({
    label,
    options,
  }: {
    label: string;
    options: readonly { value: string; label: string }[];
  }) => (
    <div role="radiogroup" aria-label={label}>
      {options.map((option) => (
        <button key={option.value} type="button">
          {option.label}
        </button>
      ))}
    </div>
  ),
  Switch: () => null,
}));

const context = {
  address: "a@example.invalid",
  token: null,
  subject: "Rain",
  messages: [{ subject: "Rain" }, { subject: "Train" }],
} as never;

afterEach(cleanup);

it("speaks the running match count and keeps the group name steady", () => {
  const onClose = vi.fn();
  render(
    <SubjectContact
      input={{} as never}
      context={context}
      places={[{ value: "reads", label: "Reads" }]}
      onClose={onClose}
      nobody={false}
    />,
  );
  const status = screen.getByRole("status");
  expect(status.getAttribute("aria-atomic")).toBe("true");
  expect(status.textContent).toBe("Goes to · 2 of 2 match");
  const box = screen.getByRole("textbox");
  box.focus();
  fireEvent.change(box, { target: { value: "Train" } });
  expect(status.textContent).toBe("Goes to · 1 of 2 match");
  expect(screen.getByRole("radiogroup", { name: "Goes to" }).tagName).toBe("DIV");
  expect(onClose).not.toHaveBeenCalled();
});

it("keeps focus and the typed term while the count updates, and presses no rule", () => {
  const onClose = vi.fn();
  render(
    <SubjectContact
      input={{} as never}
      context={context}
      places={[{ value: "reads", label: "Reads" }]}
      onClose={onClose}
      nobody={false}
    />,
  );
  const box = screen.getByRole("textbox");
  box.focus();
  fireEvent.change(box, { target: { value: "Train" } });
  expect(document.activeElement).toBe(box);
  expect((box as HTMLInputElement).value).toBe("Train");
  expect(onClose).not.toHaveBeenCalled();
  expect(mocks.report).not.toHaveBeenCalled();
});
