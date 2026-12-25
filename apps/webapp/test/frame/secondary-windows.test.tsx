/** @vitest-environment jsdom */
/** @vitest-environment-options {"url":"https://localhost/"} */
import { fireEvent, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { closeMailPage, inboxPage, mountMailPage, prepareMailPage, tick } from "../fixtures/mounted-mail-page";
import { json } from "../account/account-harness";

const command = "Open in new window";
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

it("opens a window from either side of the product switch and leaves plain click alone", async () => {
  await openMailbox();
  const products = within(screen.getByRole("group", { name: "Mail or Calendar" }));
  fireEvent.contextMenu(products.getByRole("button", { name: "ohmail · Mail" }));
  fireEvent.click(screen.getByRole("menuitem", { name: command }));
  fireEvent.click(products.getByRole("button", { name: "ohcal · Calendar" }), { ctrlKey: true });
  fireEvent.click(screen.getByRole("menuitem", { name: command }));
  expect(requestWindow).toHaveBeenCalledTimes(2);
  expect(requestWindow.mock.calls.every(([, , features]) => features.includes("popup"))).toBe(true);
  expect(requestWindow.mock.results[1]?.value.location.replace).toHaveBeenCalledWith(expect.stringMatching(/#\/cal\/week$/));
  expect(location.hash).not.toMatch(/cal/);
  fireEvent.click(products.getByRole("button", { name: "ohcal · Calendar" }));
  await tick(0);
  expect(location.hash).toMatch(/cal/);
});

it("clears the cloned Ohbox selection only in a newly opened Mail window", async () => {
  const picks = "ohmail.ohbox.picks.account-under-test";
  const other = "unrelated-tab-state";
  try {
    const cloned = new Map<string, string>();
    const popup = {
      closed: false,
      opener: window,
      location: { href: "about:blank", hash: "", replace: vi.fn() },
      sessionStorage: { removeItem: (key: string) => cloned.delete(key) },
      focus: vi.fn(),
      close: vi.fn(),
    };
    await openMailbox();
    fireEvent.click(screen.getByRole("button", { name: "Select the message · Earlier 1" }));
    expect(sessionStorage.getItem(picks)).toBe('["m1"]');
    sessionStorage.setItem(other, "kept");
    requestWindow.mockImplementationOnce(() => {
      for (const [key, value] of Object.entries(sessionStorage)) cloned.set(key, value);
      return popup;
    });
    const mail = within(screen.getByRole("group", { name: "Mail or Calendar" })).getByRole("button", { name: "ohmail · Mail" });
    fireEvent.contextMenu(mail);
    fireEvent.click(screen.getByRole("menuitem", { name: command }));

    expect(popup.location.replace).toHaveBeenCalledWith(expect.stringContaining("window=mail"));
    expect(popup.opener).toBeNull();
    expect(cloned.has(picks)).toBe(false);
    expect(cloned.get(other)).toBe("kept");
    expect(sessionStorage.getItem(picks)).toBe('["m1"]');

    cloned.set(picks, '["m2"]');
    fireEvent.contextMenu(mail);
    fireEvent.click(screen.getByRole("menuitem", { name: command }));
    expect(popup.focus).toHaveBeenCalledOnce();
    expect(requestWindow).toHaveBeenCalledOnce();
    expect(cloned.get(picks)).toBe('["m2"]');
  } finally {
    sessionStorage.removeItem(picks);
    sessionStorage.removeItem(other);
  }
});

it("opens Calendar again when the earlier Calendar window has switched to Mail", async () => {
  const popup = { closed: false, opener: window, location: { hash: "#/cal/week", replace: vi.fn() }, focus: vi.fn(), close: vi.fn() };
  requestWindow.mockReturnValueOnce(popup);
  await openMailbox();
  const calendar = within(screen.getByRole("group", { name: "Mail or Calendar" })).getByRole("button", { name: "ohcal · Calendar" });
  const openCalendar = () => {
    fireEvent.contextMenu(calendar);
    fireEvent.click(screen.getByRole("menuitem", { name: command }));
  };
  openCalendar();
  popup.location.hash = "#/ohbox";
  openCalendar();
  expect(requestWindow).toHaveBeenCalledTimes(2);
  expect(popup.focus).not.toHaveBeenCalled();
});

it("answers the shortcut on the focused switch side and reports a blocked popup", async () => {
  requestWindow.mockReturnValue(null);
  await openMailbox();
  const products = within(screen.getByRole("group", { name: "Mail or Calendar" }));
  const mail = products.getByRole("button", { name: "ohmail · Mail" });
  mail.focus();
  fireEvent.keyDown(mail, { key: ">", code: "Period", ctrlKey: true, shiftKey: true });
  expect(requestWindow).toHaveBeenCalledOnce();
  await tick(0);
  expect(screen.getAllByRole("status").map((status) => status.textContent)).toEqual(
    expect.arrayContaining([expect.stringMatching(/browser blocked the new window/i)]),
  );
  // It is the answer to that press and passes by itself: nothing is left to dismiss.
  const said = screen.getAllByRole("status").find((status) => /browser blocked the new window/i.test(status.textContent ?? ""))!;
  expect(within(said).queryByRole("button")).toBeNull();
});

it("does not offer windows at phone width", async () => {
  vi.stubGlobal("innerWidth", 390);
  await openMailbox();
  const row = screen.getByRole("button", { name: /Subject m1/ }).parentElement!;
  fireEvent.contextMenu(row);
  expect(screen.getByRole("menu")).toBeTruthy();
  expect(screen.queryByRole("menuitem", { name: command })).toBeNull();
  fireEvent.keyDown(document.body, { key: "Escape" });
  fireEvent.doubleClick(row);
  fireEvent.keyDown(row, { key: ">", code: "Period", ctrlKey: true, shiftKey: true });
  expect(screen.queryByRole("menuitem", { name: command })).toBeNull();
  expect(requestWindow).not.toHaveBeenCalled();
});

it("offers the window action on the wide composer without folding its ordinary actions", async () => {
  await openMailbox();
  fireEvent.keyDown(document.body, { key: "c" });
  await tick(0);
  const actions = within(screen.getByRole("toolbar", { name: "Send or discard" }));
  for (const name of ["Send", "Send later", "Discard"])
    expect(actions.getByRole("button", { name })).toBeTruthy();
  fireEvent.click(actions.getByRole("button", { name: "More" }));
  fireEvent.click(screen.getByRole("menuitem", { name: command }));
  expect(requestWindow).toHaveBeenCalledOnce();
});

it("offers the same window action in the composer action menu", async () => {
  await openMailbox();
  fireEvent.keyDown(document.body, { key: "c" });
  await tick(0);
  fireEvent.contextMenu(screen.getByRole("toolbar", { name: "Send or discard" }));
  fireEvent.click(screen.getByRole("menuitem", { name: command }));
  expect(requestWindow).toHaveBeenCalledOnce();
});

it.each([
  ["the composer", "compose", true],
  ["an unfocused composer", "mail", true],
  ["an unfocused reader", "mail", false],
] as const)("opens the right window by shortcut with %s", async (_focus, kind, writing) => {
  await openMailbox();
  fireEvent.click(screen.getByRole("button", { name: /Subject m1/ }).parentElement!);
  await tick(0);
  if (writing) {
    fireEvent.click(screen.getByRole("button", { name: "Write" }));
    await tick(0);
    screen.getByRole("textbox", { name: "Subject" }).focus();
  }
  if (kind === "mail") (document.activeElement as HTMLElement).blur();
  const route = window.location.hash;
  fireEvent.keyDown(document.activeElement!, { key: ">", code: "Period", ctrlKey: true, shiftKey: true });
  expect(requestWindow).toHaveBeenCalledOnce();
  await tick(0);
  expect(requestWindow.mock.results[0]?.value.location.replace).toHaveBeenCalledWith(expect.stringContaining(`window=${kind}`));
  if (kind === "mail") expect(window.location.hash).toBe(route);
});

it("offers the window action in the existing More menu when composer actions fold", async () => {
  vi.spyOn(Element.prototype, "scrollWidth", "get").mockImplementation(function (this: Element) {
    return this.getAttribute("aria-label") === "Send or discard"
      && this.querySelector("[data-id=later]:not([hidden])") ? 200 : 0;
  });
  await openMailbox();
  fireEvent.keyDown(document.body, { key: "c" });
  await tick(0);
  const actions = screen.getByRole("toolbar", { name: "Send or discard" });
  fireEvent.click(within(actions).getByRole("button", { name: "More" }));
  fireEvent.click(screen.getByRole("menuitem", { name: command }));
  expect(requestWindow).toHaveBeenCalledOnce();
});

it("raises a reader the browser found from another Mail window without navigating it", async () => {
  const shared = {
    closed: false,
    opener: null,
    location: {
      href: new URL("?window=reader&windowOwner=account-under-test&windowId=m1#/ohbox", location.href).href,
      replace: vi.fn(),
    },
    focus: vi.fn(),
  };
  requestWindow.mockReturnValueOnce(shared);
  await openMailbox();
  fireEvent.doubleClick(screen.getByRole("button", { name: /Subject m1/ }).parentElement!);
  expect(requestWindow).toHaveBeenCalledWith("", "ohmail-reader-account-under-test:m1", expect.stringContaining("popup"));
  expect(shared.focus).toHaveBeenCalledOnce();
  expect(shared.location.replace).not.toHaveBeenCalled();
});

it("opens the message from its row menu, double-click and reader menu", async () => {
  await openMailbox();
  const row = screen.getByRole("button", { name: /Subject m1/ }).parentElement!;
  fireEvent.contextMenu(row);
  fireEvent.click(screen.getByRole("menuitem", { name: command }));
  fireEvent.doubleClick(row);
  fireEvent.click(row);
  await tick(0);
  const reading = screen.getByRole("region", { name: "Reading" });
  fireEvent.contextMenu(within(reading).getByRole("heading", { name: "Subject m1" }));
  fireEvent.click(screen.getByRole("menuitem", { name: command }));
  expect(requestWindow).toHaveBeenCalledOnce();
  expect(requestWindow.mock.results[0]?.value.focus).toHaveBeenCalledTimes(2);
});

it("mounts a message by itself and gives its subject to the window", async () => {
  await prepareMailPage({ "GET /api/sync": () => inboxPage(1) });
  history.replaceState(null, "", "?window=reader&windowOwner=account-under-test&windowId=m1#/ohbox");
  await mountMailPage();
  expect(screen.getByRole("heading", { name: "Subject m1" })).toBeTruthy();
  expect(document.querySelector(".fr-list")).toBeNull();
  expect(screen.getByRole("toolbar")).toBeTruthy();
  expect(document.title).toBe("Subject m1");
});

it("does not mount another account in a reference window", async () => {
  await prepareMailPage({ "GET /api/sync": () => inboxPage(1) });
  history.replaceState(null, "", "?window=reader&windowOwner=other-account&windowId=m1#/ohbox");
  await mountMailPage();
  expect(screen.queryByText("Subject m1")).toBeNull();
  expect(screen.getByText("This window belongs to a different account.")).toBeTruthy();
});

it("moves the editor's body, bound row and session to the composer in its own window", async () => {
  const {
    EMPTY_COMPOSE,
    composerId,
    composeSessionId,
    readComposeRow,
    moveComposeWindow,
    setComposerScope,
    writeComposeDraft,
    writeComposeRow,
  } = await import("@ohmail/app-logic/writing/compose");
  await prepareMailPage();
  const owner = "account-under-test";
  const newEditor = "new-editor";
  const oldEditor = composerId();
  const session = composeSessionId(owner);
  writeComposeDraft({ ...EMPTY_COMPOSE, subject: "Tuesday plans", body: "Keep these words." }, owner);
  writeComposeRow("draft-already-saved", owner);
  expect(moveComposeWindow(owner, oldEditor, newEditor)).toBe(true);
  history.replaceState(null, "", "?window=compose&windowOwner=account-under-test&windowId=new-editor#/ohbox");
  try {
    await mountMailPage();
    expect(screen.getByRole<HTMLInputElement>("textbox", { name: "Subject" }).value).toBe("Tuesday plans");
    expect(document.querySelector(".oh-lettertext")?.textContent).toContain("Keep these words.");
    expect(document.querySelector(".fr-list, .fr-rail")).toBeNull();
    expect(document.title).toBe("New message");
    expect(composeSessionId(owner)).toBe(session);
    expect(readComposeRow(owner)).toBe("draft-already-saved");
  } finally {
    setComposerScope(null);
  }
});
