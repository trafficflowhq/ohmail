/** @vitest-environment jsdom */
/** @vitest-environment-options {"url":"https://localhost/"} */
import { fireEvent, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { closeMailPage, inboxPage, mountMailPage, prepareMailPage } from "../fixtures/mounted-mail-page";
import { json } from "../account/account-harness";

const command = "Open new window";
const requestWindow = vi.fn();

beforeEach(() => {
  vi.stubGlobal("innerWidth", 1440);
  history.replaceState(null, "", "/");
  requestWindow.mockReset();
  requestWindow.mockImplementation(() => ({ opener: window, closed: false, location: { replace: vi.fn() }, focus: vi.fn(), close: vi.fn() }));
  vi.spyOn(window, "open").mockImplementation(requestWindow);
});

afterEach(() => {
  for (const { value } of requestWindow.mock.results) {
    if (value) value.closed = true;
  }
  closeMailPage();
  vi.restoreAllMocks();
});

async function openMailbox() {
  await prepareMailPage({
    "GET /api/hello": () => json({
      product: "ohmail", flavor: "managed", needsSetup: false,
      features: { staging: false, ai: false, pairing: false, calendar: true },
    }),
    "GET /api/sync": () => inboxPage(1),
  });
  await mountMailPage();
}

async function switchToCalendar() {
  await openMailbox();
  const calendar = within(screen.getByRole("group", { name: "Mail or Calendar" })).getByRole("button", { name: "ohcal · Calendar" });
  return () => {
    fireEvent.contextMenu(calendar);
    fireEvent.click(screen.getByRole("menuitem", { name: command }));
  };
}

it("raises the open Calendar window at the short calendar address and a dated one", async () => {
  const popup = { closed: false, opener: window, location: { hash: "#/cal/week", replace: vi.fn() }, focus: vi.fn(), close: vi.fn() };
  requestWindow.mockReturnValueOnce(popup);
  const openCalendar = await switchToCalendar();
  openCalendar();
  popup.location.hash = "#/cal";
  openCalendar();
  expect(requestWindow).toHaveBeenCalledOnce();
  expect(popup.focus).toHaveBeenCalledOnce();
  popup.location.hash = "#/week/2026-12-26";
  openCalendar();
  expect(requestWindow).toHaveBeenCalledOnce();
  expect(popup.focus).toHaveBeenCalledTimes(2);
});

it("opens a new Calendar window over one that has moved to Mail", async () => {
  const popup = { closed: false, opener: window, location: { hash: "#/cal", replace: vi.fn() }, focus: vi.fn(), close: vi.fn() };
  requestWindow.mockReturnValueOnce(popup);
  const openCalendar = await switchToCalendar();
  openCalendar();
  popup.location.hash = "#/ohbox";
  openCalendar();
  expect(requestWindow).toHaveBeenCalledTimes(2);
  expect(popup.focus).not.toHaveBeenCalled();
});