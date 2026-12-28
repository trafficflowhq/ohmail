/** @vitest-environment jsdom */
/**
 * The step's calendar control names itself with its choice and its purpose, so a reader can check the choice before
 * continuing.
 */
import { cleanup, render, screen } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, expect, it, vi } from "vitest";
import { DefaultStep } from "../../src/calsetup/AfterSteps.js";
import { calendarRecord, connectionRecord, setupPort } from "./world.js";

vi.mock("../../src/frame/commands.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../src/frame/commands.js")>()),
  useReport: () => vi.fn(),
}));
vi.mock("../../src/text/index.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../src/text/index.js")>()),
  useText: () =>
    Object.assign((key: string) => (key === "default.label" ? "New events go to" : key), {
      rich: (_key: string, parts: { calendar: () => ReactNode }) => parts.calendar(),
    }),
}));

type StepProps = Parameters<typeof DefaultStep>[0];

afterEach(cleanup);

it("names the calendar control with the choice and its purpose", () => {
  const props = {
    mirror: { calendars: [calendarRecord({ name: "Workshop" })], connections: [connectionRecord()] },
    connection: "conn-1",
    port: setupPort(async () => ["caldav"]),
    next: vi.fn(),
  } as unknown as StepProps;
  render(<DefaultStep {...props} />);
  const button = screen.getByRole("button", { name: "Workshop · New events go to" });
  expect(button.textContent).toContain("Workshop");
  expect(button.getAttribute("aria-haspopup")).toBe("menu");
});
