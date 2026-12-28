/** @vitest-environment jsdom */
import type { ReactNode } from "react";
import { createRef } from "react";
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { CalendarRecord } from "@ohmail/app-logic/calendar";
import { CalendarColourMenu } from "../../src/calendar/CalendarColourMenu.js";

vi.mock("../../src/text/index.js", () => ({
  useText: () => (key: string) => key,
}));
vi.mock("@ohmail/ui/calendar", () => ({ CalendarSquare: () => null }));
vi.mock("@ohmail/ui/base", () => ({
  Menu: ({ children }: { children?: ReactNode }) => <>{children}</>,
  MenuItem: ({
    checked,
    children,
    onPress,
  }: {
    checked?: boolean;
    children?: string;
    onPress?: () => void;
  }) => (
    <button type="button" aria-checked={checked} onClick={onPress}>
      {children}
    </button>
  ),
}));

afterEach(cleanup);

const openWith = (color: string | null) =>
  render(
    <CalendarColourMenu
      calendar={{ color } as unknown as CalendarRecord}
      anchor={createRef<HTMLButtonElement>()}
      close={() => undefined}
      onChange={() => undefined}
    />,
  );

const checkedWords = () =>
  screen
    .getAllByRole("button")
    .filter((b) => b.getAttribute("aria-checked") === "true")
    .map((b) => b.textContent);

describe("the current calendar colour when the provider capitalizes hex digits", () => {
  it("names rose for a capitalized rose value", () => {
    openWith("#B8452E");
    expect(checkedWords()).toEqual(["accounts.palette.rose"]);
  });

  it("names teal for a mixed-case teal value", () => {
    openWith("#2E95b8");
    expect(checkedWords()).toEqual(["accounts.palette.teal"]);
  });

  it("keeps naming rose for the lowercase rose value", () => {
    openWith("#b8452e");
    expect(checkedWords()).toEqual(["accounts.palette.rose"]);
  });
});
