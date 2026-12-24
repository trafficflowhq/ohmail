/** @vitest-environment jsdom */
import { act, cleanup, fireEvent, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { TICK_MS, WRITE_SETTLE_MS } from "@ohmail/app-logic/mailboxes/pane/rows";
import { fakeDoor } from "../connect/support.js";
import { A, B, M, NOW, drawPane, fakePane, ok, refusal, row } from "./support.js";

/**
 * THE MAILBOXES PANE, AS A PERSON MEETS IT: one row per mailbox that opens in place, the connect offer that goes to
 * the first run's add run, the connect form mounted in the opened row for an edit, a sign-in's return said, and the
 * list kept honest: counts read once, a tick that never asks for them and stops while nobody looks, and the last
 * rows kept over a refused read.
 */
const settle = (): Promise<void> => act(async () => {});
const tick = (ms: number): Promise<void> =>
  act(async () => {
    await vi.advanceTimersByTimeAsync(ms);
  });
const rowButton = (address: string) =>
  screen.getByRole("button", { name: new RegExp(address.replace(".", "\\.")) });
const ALLOWED = ok({ emailVerified: true, access: null });
const say = (sentence: string, values: Record<string, string>): string =>
  Object.entries(values).reduce((s, [k, v]) => s.replace(`{${k}}`, v), sentence);

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date", "setInterval", "clearInterval", "setTimeout", "clearTimeout"] });
  vi.setSystemTime(NOW);
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

describe("the list", () => {
  it("uses the mailbox row skeleton while the first read is outstanding", async () => {
    const pane = fakePane({ list: [new Promise(() => {})], allowance: [ALLOWED] });
    drawPane(pane.wire);
    await settle();
    expect(document.querySelector(".oh-rowsshape")).toBeTruthy();
    expect(screen.queryByText(M.loading)).toBeNull();
  });

  it("asks for counts once as the pane opens; the tick never asks for them", async () => {
    const pane = fakePane({
      list: [ok([row("mbx-a", A, { messageCount: 12 })]), ok([row("mbx-a", A)])],
      allowance: [ALLOWED],
    });
    drawPane(pane.wire);
    await settle();
    await tick(TICK_MS);
    expect(pane.of("list").map((c) => c.args[0])).toEqual([{ counts: true }, { counts: false }]);
    expect(screen.getByText(/12 messages/)).toBeTruthy();
  });

  it("a row whose count is not known says none, and never another mailbox's", async () => {
    const pane = fakePane({
      list: [
        ok([row("mbx-a", A, { messageCount: 12 }), row("mbx-b", B)]),
        ok([row("mbx-b", B), row("mbx-a", A)]),
      ],
      allowance: [ALLOWED],
    });
    drawPane(pane.wire);
    await settle();
    expect(rowButton(B).textContent).not.toMatch(/message/);
    await tick(TICK_MS);
    expect(rowButton(A).textContent).toContain("12 messages");
    expect(rowButton(B).textContent).not.toMatch(/message/);
  });

  it("refreshes the row and its open details when the requested sync settles", async () => {
    const before = row("mbx-a", A);
    const after = { ...before, lastSyncAt: new Date(NOW).toISOString() };
    const pane = fakePane({
      list: [
        ok([{ ...before, messageCount: 0 }]),
        ok([before]),
        ok([after]),
        ok([{ ...after, messageCount: 2 }]),
        ok([after]),
      ],
      allowance: [ALLOWED],
      resync: [ok(null)],
    });
    drawPane(pane.wire, { opened: "mbx-a" });
    await settle();
    expect(rowButton(A).textContent).toContain("0 messages");
    fireEvent.click(screen.getByRole("button", { name: M.syncNow }));
    await settle();
    expect(rowButton(A).textContent).toContain("0 messages");
    await tick(TICK_MS);
    expect(rowButton(A).textContent).toContain("2 messages");
    expect(screen.getByRole("group", { name: M.lineMessages }).textContent).toContain("2");
    await tick(TICK_MS);
    expect(pane.of("list").map((call) => call.args[0])).toEqual([
      { counts: true },
      { counts: false },
      { counts: false },
      { counts: true },
      { counts: false },
    ]);
  });

  it.each([0, -60_000])(
    "waits for the requested scan when an earlier scan completes after Sync now (server offset %s)",
    async (offset) => {
      const before = row("mbx-a", A, { lastSyncAt: new Date(NOW + offset - 90_000).toISOString() });
      const early = { ...before, lastSyncAt: new Date(NOW + offset - 1_000).toISOString() };
      const requested = { ...before, lastSyncAt: new Date(NOW + offset + TICK_MS).toISOString() };
      const receipt = offset === 0 ? null : { requestedAt: new Date(NOW + offset).toISOString() };
      const pane = fakePane({ allowance: [ALLOWED], resync: [ok(receipt)] });
      pane.wire.list = async ({ counts }) => {
        const elapsed = Date.now() - NOW;
        const state = elapsed >= 2 * TICK_MS ? requested : elapsed >= TICK_MS ? early : before;
        return ok([counts ? { ...state, messageCount: state === requested ? 2 : 0 } : state]);
      };
      drawPane(pane.wire, { opened: "mbx-a" });
      await settle();
      fireEvent.click(screen.getByRole("button", { name: M.syncNow }));
      await settle();
      await tick(TICK_MS);
      expect(rowButton(A).textContent).toContain("0 messages");
      await tick(TICK_MS);
      expect(rowButton(A).textContent).toContain("2 messages");
    },
  );

  it("a hidden tab reads nothing on the tick", async () => {
    const pane = fakePane({ list: [ok([row("mbx-a", A)])], allowance: [ALLOWED] });
    drawPane(pane.wire, { hidden: () => true });
    await settle();
    await tick(TICK_MS * 3);
    expect(pane.of("list")).toHaveLength(1);
  });

  it("a refused read keeps the last rows and says the server's sentence", async () => {
    const down = {
      ok: false as const,
      refusal: refusal("unavailable", {}, 503, "The service is down for a moment."),
    };
    const pane = fakePane({ list: [ok([row("mbx-a", A)]), down], allowance: [ALLOWED] });
    drawPane(pane.wire);
    await settle();
    await tick(TICK_MS);
    expect(rowButton(A)).toBeTruthy();
    expect(screen.getByText("The service is down for a moment.")).toBeTruthy();
    expect(screen.queryByText(M.noneYet)).toBeNull();
  });

  it("a first read refused says neither 'reading' nor 'none yet'", async () => {
    const down = {
      ok: false as const,
      refusal: refusal("unavailable", {}, 503, "The service is down for a moment."),
    };
    const pane = fakePane({ list: [down], allowance: [ALLOWED] });
    drawPane(pane.wire);
    await settle();
    expect(screen.queryByText(M.loading)).toBeNull();
    expect(screen.queryByText(M.noneYet)).toBeNull();
  });

  it("a row names its mailbox the way its owner writes it, not in the form the servers use", async () => {
    const pane = fakePane({
      list: [ok([row("mbx-a", "sarada@xn--mller-kva.example")])],
      allowance: [ALLOWED],
    });
    drawPane(pane.wire);
    await settle();
    expect(rowButton("sarada@müller.example")).toBeTruthy();
  });

  it("one row per address: a disabled entry stands behind the live one as a footnote", async () => {
    const pane = fakePane({
      list: [ok([row("mbx-old", A, { status: "disabled" }), row("mbx-a", A)])],
      allowance: [ALLOWED],
    });
    drawPane(pane.wire, { opened: "mbx-a" });
    await settle();
    expect(screen.getAllByRole("button", { name: new RegExp(A.replace(".", "\\.")) })).toHaveLength(1);
    expect(screen.getByText(M.superseded)).toBeTruthy();
  });
});

describe("rows open in place", () => {
  it("explains how to reconnect a disconnected mailbox while keeping its copy of the mail", async () => {
    const pane = fakePane({
      list: [ok([row("mbx-a", A, { status: "disabled", messageCount: 2 })])],
      allowance: [ALLOWED],
    });
    const view = drawPane(pane.wire, { opened: "mbx-a", connect: fakeDoor().door });
    await settle();
    expect(rowButton(A).textContent).toContain("2 messages");
    expect(
      screen.getByText("To reconnect this mailbox, choose Add a mailbox and enter the same address."),
    ).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: M.connect }));
    expect(view.went).toEqual(["add"]);
  });

  it("names the organizer folders after checking a Bridge mailbox", async () => {
    const pane = fakePane({
      list: [ok([row("mbx-a", A)])],
      allowance: [ALLOWED],
      selfCheck: [
        ok({
          mailboxId: "mbx-a",
          folders: [
            { folder: "Folders/ohmail/Screener", k: "in_step", server: 2, mirror: 2 },
            { folder: "Folders/ohmail/News", k: "in_step", server: 1, mirror: 1 },
          ],
        }),
      ],
    });
    drawPane(pane.wire, { opened: "mbx-a" });
    await settle();
    fireEvent.click(screen.getByRole("button", { name: M.checkServer }));
    await settle();
    expect(document.body.textContent).toContain("Folders/ohmail/Screener");
    expect(document.body.textContent).toContain("Folders/ohmail/News");
    expect(document.body.textContent).toContain("Folders/ohmail/_meta");
  });

  it("identifies a server check as belonging to the current view", async () => {
    const pane = fakePane({
      list: [ok([row("mbx-a", A)]), ok([row("mbx-a", A)])],
      allowance: [ALLOWED],
      selfCheck: [
        ok({
          mailboxId: "mbx-a",
          checkedAt: new Date(NOW).toISOString(),
          folders: [{ folder: "INBOX", k: "in_step", server: 2, mirror: 2 }],
        }),
      ],
    });
    const view = drawPane(pane.wire, { opened: "mbx-a" });
    await settle();
    const fresh = "Check results are shown only in this view.";
    fireEvent.click(screen.getByRole("button", { name: M.checkServer }));
    await settle();
    expect(screen.getByText(say(M.checkInStepAt, { time: "09:00" }))).toBeTruthy();
    expect(screen.queryByText(fresh)).toBeNull();
    fireEvent.click(rowButton(A));
    fireEvent.click(rowButton(A));
    expect(screen.getByText(fresh)).toBeTruthy();
    view.unmount();
    drawPane(pane.wire, { opened: "mbx-a" });
    await settle();
    expect(screen.getByText(fresh)).toBeTruthy();
  });

  it("a press opens a row and the same press closes it; two can stand open", async () => {
    const pane = fakePane({ list: [ok([row("mbx-a", A), row("mbx-b", B)])], allowance: [ALLOWED] });
    drawPane(pane.wire);
    await settle();
    fireEvent.click(rowButton(A));
    fireEvent.click(rowButton(B));
    expect(rowButton(A).getAttribute("aria-expanded")).toBe("true");
    expect(rowButton(B).getAttribute("aria-expanded")).toBe("true");
    fireEvent.click(rowButton(A));
    expect(rowButton(A).getAttribute("aria-expanded")).toBe("false");
  });
});

describe("the account service status applies to every mailbox row", () => {
  const service = {
    state: "updating" as const,
    since: "2026-11-16T08:46:00.000Z",
    until: "2026-11-16T09:46:00.000Z",
  };
  const during = (raw: string, address: string, over: Parameters<typeof row>[2] = {}) =>
    row(raw, address, { service, fetching: { behind: true, since: service.since }, ...over });

  it("keeps every row as it is during an update, the second one too, also behind a disabled first entry", async () => {
    const pane = fakePane({
      list: [
        ok([
          during("mbx-off", "alt@lichtgrat.example", { status: "disabled" }),
          during("mbx-a", A),
          during("mbx-b", B),
        ]),
      ],
      allowance: [ALLOWED],
    });
    drawPane(pane.wire);
    await settle();
    expect(screen.queryAllByText(/Not checked/)).toHaveLength(0);
    for (const address of [A, B]) {
      expect(rowButton(address).textContent).toContain(say(M.syncedAgo, { when: "08:58" }));
      fireEvent.click(rowButton(address));
    }
    // Opened, each says once when it synced and when it is checked again; neither claims to be up to date.
    const statuses = [...document.querySelectorAll(".mbx-status")].map((el) => el.textContent);
    expect(statuses).toHaveLength(2);
    for (const said of statuses) {
      expect(said).toContain(`${say(M.syncedAgo, { when: "08:58" })} · ${M.checksAfterUpdate}`);
      expect(said).not.toContain(M.upToDate);
    }
    expect(screen.queryAllByText(/Not checked/)).toHaveLength(0);
  });

  it("CONTROL: a server that gives no account status still says it on the row", async () => {
    const pane = fakePane({
      list: [ok([row("mbx-a", A, { fetching: { behind: true, since: service.since } })])],
      allowance: [ALLOWED],
    });
    drawPane(pane.wire);
    await settle();
    expect(screen.queryAllByText(/Not checked/).length).toBeGreaterThan(0);
  });
});

describe("an opened row says its state with its exact time", () => {
  const count = (text: string, part: string): number => text.split(part).length - 1;
  const lines = (): string => document.querySelector(".mbx-row-lines")?.textContent ?? "";

  it("a synced mailbox: when it last synced, to the minute, as a setting's line", async () => {
    const pane = fakePane({ list: [ok([row("mbx-a", A)])], allowance: [ALLOWED] });
    drawPane(pane.wire, { opened: "mbx-a" });
    await settle();
    const status = document.querySelector(".mbx-status")!;
    expect(status.textContent).toContain(M.upToDate);
    expect(status.textContent).toContain(say(M.syncedAgo, { when: "08:58" }));
    expect(count(lines(), "08:58")).toBe(1);
    expect(document.querySelectorAll(".mbx-status")).toHaveLength(1);
  });

  it("a failing mailbox gives a localized reason, the exact time and the attempt count", async () => {
    const failing = row("mbx-a", A, {
      status: "error",
      errorCode: "imap_auth",
      errorDetail: "ETIMEDOUT",
      failedAt: "2026-11-16T07:00:00.000Z",
      retryCount: 3,
    });
    const pane = fakePane({ list: [ok([failing])], allowance: [ALLOWED] });
    drawPane(pane.wire, { opened: "mbx-a" });
    await settle();
    const since = say(M.errSince, { when: "07:00" });
    const status = document.querySelector(".mbx-status")!;
    expect(status.textContent).toContain(M.status_auth);
    expect(status.textContent).toContain(`${since} · ${say(M.errAttempts, { count: "3" })}`);
    expect(count(lines(), M.err_auth)).toBe(1);
    expect(count(lines(), since)).toBe(1);
    expect(rowButton(A).textContent).toContain(M.status_auth);
    expect(screen.queryByText(/ETIMEDOUT/)).toBeNull();
    expect(screen.queryByTitle(/ETIMEDOUT/)).toBeNull();
  });

  it("maps the stored auth code to the same refused-password row", async () => {
    const failing = row("mbx-a", A, { status: "error", errorCode: "auth", errorDetail: "ETIMEDOUT" });
    const pane = fakePane({ list: [ok([failing])], allowance: [ALLOWED] });
    drawPane(pane.wire);
    await settle();
    expect(rowButton(A).textContent).toContain(M.status_auth);
  });

  it("a full mailbox is tried again by its one press: a re-sync, never the edit form", async () => {
    const full = row("mbx-a", A, {
      syncBlockedReason: "mailbox_full",
      syncBlockedSince: "2026-11-16T08:00:00.000Z",
    });
    const pane = fakePane({ list: [ok([full])], allowance: [ALLOWED], resync: [ok(null)] });
    drawPane(pane.wire, { opened: "mbx-a", connect: fakeDoor().door });
    await settle();
    expect(screen.queryByRole("button", { name: M.syncNow })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: M.tryAgain }));
    await settle();
    expect(pane.of("resync")).toHaveLength(1);
    expect(screen.getByRole("button", { name: M.edit })).toBeTruthy();
  });

  it("the details stand in the design's order, and the presses in one row with the removal apart", async () => {
    const pane = fakePane({ list: [ok([row("mbx-a", A, { messageCount: 7912 })])], allowance: [ALLOWED] });
    drawPane(pane.wire, { opened: "mbx-a", connect: fakeDoor().door });
    await settle();
    const text = lines();
    const at = (part: string): number => text.indexOf(part);
    expect(at(M.upToDate)).toBeGreaterThanOrEqual(0);
    expect(at(M.details)).toBeGreaterThan(at(M.upToDate));
    expect(at(M.lineProvider)).toBeGreaterThan(at(M.details));
    expect(at(M.lineMessages)).toBeGreaterThan(at(M.lineProvider));
    expect(at(M.checkServer)).toBeGreaterThan(at(M.lineMessages));
    const organized = at(M.organizedBy);
    if (organized >= 0) expect(organized).toBeGreaterThan(at(M.lineMessages));
    const acts = document.querySelector(".mbx-acts")!;
    expect([...acts.querySelectorAll(".mbx-acts-do button")].map((b) => b.textContent)).toEqual([
      M.checkServer,
      M.edit,
    ]);
    expect([...acts.querySelectorAll(".mbx-acts-remove button")].map((b) => b.textContent)).toEqual([
      M.remove,
    ]);
    // The check's own line appears once a check has run, never as "not run".
    expect(screen.queryByRole("group", { name: M.lastServerCheck })).toBeNull();
  });
});

describe("connecting goes to the first run's add run", () => {
  it("Connect a mailbox is a button named by mailboxes.connect that opens the add run and calls nothing", async () => {
    const pane = fakePane({ list: [ok([row("mbx-a", A)])], allowance: [ALLOWED] });
    const view = drawPane(pane.wire, { connect: fakeDoor().door });
    await settle();
    fireEvent.click(screen.getByRole("button", { name: M.connect }));
    expect(view.went).toEqual(["add"]);
    expect(pane.writes()).toEqual([]);
  });

  it("offers only Add a mailbox and Run setup again at the pane", async () => {
    const pane = fakePane({ list: [ok([row("mbx-a", A)])], allowance: [ALLOWED] });
    drawPane(pane.wire, {
      connect: fakeDoor({ ways: { microsoft: { redirect: true, device: false } } }).door,
    });
    await settle();
    expect(screen.getAllByRole("button").map((button) => button.textContent)).toEqual(
      expect.arrayContaining([M.connect, M.setupAgain]),
    );
    expect(screen.queryByRole("button", { name: /outlook/i })).toBeNull();
  });

  /* The row's reconnect is the one connect form: the host's confirmed-account gate reaches it through the pane. */
  it("a reconnect by code in a row begins and shows a code only for the confirmed account", async () => {
    const pane = fakePane({
      list: [
        ok([
          row("mbx-b", B, { authKind: "oauth", provider: "microsoft", status: "error", errorCode: "auth" }),
        ]),
      ],
      allowance: [ALLOWED],
    });
    const device = fakeDoor({ ways: { microsoft: { redirect: false, device: true } }, code: true });
    const view = drawPane(pane.wire, { connect: device.door, deviceReady: false });
    await settle();
    fireEvent.click(rowButton(B));
    await settle();
    fireEvent.click(screen.getByRole("button", { name: M.oauthReconnect }));
    await settle();
    expect(device.of("begin"), "an unconfirmed account began a code").toEqual([]);
    expect(device.of("start")).toEqual([]);
    view.redraw({ deviceReady: true });
    await settle();
    fireEvent.click(screen.getByRole("button", { name: M.oauthReconnect }));
    await settle();
    expect(device.of("begin")).toHaveLength(1);
    act(() =>
      device.live.set({
        kind: "shown",
        code: "Mango",
        openAt: "https://microsoft.com/devicelogin",
        until: NOW + 600_000,
      }),
    );
    expect(screen.getByText("Mango")).toBeTruthy();
    view.redraw({ deviceReady: false });
    expect(screen.queryByText("Mango"), "the code stayed up for an unconfirmed account").toBeNull();
    expect(device.live.listeners(), "the code is still polled for an unconfirmed account").toBe(0);
  });

  it("Run setup again opens the run again", async () => {
    const pane = fakePane({ list: [ok([row("mbx-a", A)])], allowance: [ALLOWED] });
    const view = drawPane(pane.wire, { connect: fakeDoor().door });
    await settle();
    fireEvent.click(screen.getByRole("button", { name: M.setupAgain }));
    expect(view.went).toEqual(["again"]);

    cleanup();
    const none = fakePane({ list: [ok([])], allowance: [ALLOWED] });
    drawPane(none.wire, { connect: fakeDoor().door });
    await settle();
    expect(screen.queryByRole("button", { name: M.setupAgain }), "a run about no mailbox").toBeNull();
  });

  it("a proven block withholds the offer and says why; an unknown never does", async () => {
    const full = ok({ emailVerified: true, access: { canAddMailbox: true, mailboxes: 1 } });
    const pane = fakePane({ list: [ok([row("mbx-a", A)])], allowance: [full] });
    const viewForLimit = drawPane(pane.wire, { connect: fakeDoor().door });
    await settle();
    fireEvent.click(screen.getByRole("button", { name: M.connect }));
    const limit = screen.getByRole("dialog", { name: "1 of 1 mailboxes" });
    expect(limit.textContent).toContain(M.limitLine);
    expect(viewForLimit.went).toEqual([]);

    // A disconnected mailbox takes no place.
    cleanup();
    const room = fakePane({ list: [ok([row("mbx-a", A, { status: "disabled" })])], allowance: [full] });
    const viewWithRoom = drawPane(room.wire, { connect: fakeDoor().door });
    await settle();
    fireEvent.click(screen.getByRole("button", { name: M.connect }));
    expect(viewWithRoom.went).toEqual(["add"]);

    cleanup();
    const unknown = fakePane({
      list: [ok([row("mbx-a", A)])],
      allowance: [ok({ emailVerified: null, access: null })],
    });
    drawPane(unknown.wire, { connect: fakeDoor().door });
    await settle();
    expect(screen.getByRole("button", { name: M.connect })).toBeTruthy();
  });

  it("the limit's way to the plans stands only where the pane has the subscription program", async () => {
    const full = ok({ emailVerified: true, access: { canAddMailbox: true, mailboxes: 1 } });
    const openPlans = vi.fn();

    // No subscription program on this host: the dialog says the limit and offers no way
    // to a page this account cannot open, callback or no callback.
    const plain = fakePane({ list: [ok([row("mbx-a", A)])], allowance: [full] });
    drawPane(plain.wire, { connect: fakeDoor().door, openPlans });
    await settle();
    fireEvent.click(screen.getByRole("button", { name: M.connect }));
    expect(screen.getByRole("dialog", { name: "1 of 1 mailboxes" }).textContent).toContain(M.limitLine);
    expect(screen.queryByRole("button", { name: M.plans }), "a way to a page this account has").toBeNull();
    cleanup();

    // The program is there: the way stands, and the press goes to it.
    const billing = fakePane({ list: [ok([row("mbx-a", A)])], allowance: [full] });
    drawPane(billing.wire, { connect: fakeDoor().door, subscriptionPane: true, openPlans });
    await settle();
    fireEvent.click(screen.getByRole("button", { name: M.connect }));
    fireEvent.click(screen.getByRole("button", { name: M.plans }));
    expect(openPlans, "the press did not go to the plans").toHaveBeenCalledTimes(1);
    expect(screen.queryByRole("dialog", { name: "1 of 1 mailboxes" }), "the dialog stayed").toBeNull();
  });
});

describe("an edit is the one connect form, in the opened row", () => {
  it("Edit mounts the form for that mailbox; a saved edit re-reads the list and tells the mail state and the sync", async () => {
    const door = fakeDoor({ edit: [ok(null)] });
    const pane = fakePane({
      list: [ok([row("mbx-a", A)]), ok([row("mbx-a", A)])],
      allowance: [ALLOWED, ALLOWED],
    });
    const view = drawPane(pane.wire, { connect: door.door, opened: "mbx-a" });
    await settle();
    fireEvent.click(screen.getByRole("button", { name: M.edit }));
    expect(screen.getByText(say(M.editTitle, { address: A }))).toBeTruthy();
    fireEvent.change(screen.getByLabelText(M.passwordLabel), { target: { value: "a new one" } });
    fireEvent.click(screen.getByRole("button", { name: M.continue }));
    await settle();
    expect(door.of("edit").map((c) => (c.sent as { mailboxId: string }).mailboxId)).toEqual(["mbx-a"]);
    expect(pane.of("list"), "the list was not read again").toHaveLength(2);
    expect(view.drained).toEqual(["refresh", "sync"]);
    expect(screen.queryByText(say(M.editTitle, { address: A }))).toBeNull();
  });

  it("a blocked account reads why, and is sent to no page this host does not have", async () => {
    const blocked = ok({ emailVerified: false, access: { canAddMailbox: false, mailboxes: 1 } });
    const pane = fakePane({ list: [ok([row("mbx-a", A)])], allowance: [blocked] });
    drawPane(pane.wire, { connect: fakeDoor().door, subscriptionPane: false, openPlans: vi.fn() });
    await settle();
    expect(screen.getByText(M.blocked_email_unverified), "the reason is not said").toBeTruthy();
    expect(document.body.textContent, "a way to a page this host does not have").not.toContain(
      M.blocked_where,
    );
    expect(screen.queryByRole("button", { name: M.plans })).toBeNull();
  });

  it("Cancel on the edit asks the allowance again, and the fresh answer's offer stands", async () => {
    const door = fakeDoor({ edit: [ok(null)] });
    const pane = fakePane({
      list: [ok([row("mbx-a", A)])],
      allowance: [
        ok({ emailVerified: true, access: null }),
        ok({ emailVerified: true, access: { canAddMailbox: true, mailboxes: 1 } }),
      ],
    });
    drawPane(pane.wire, { connect: door.door, opened: "mbx-a" });
    await settle();
    expect(pane.of("allowance"), "the pane did not read the allowance at rest").toHaveLength(1);
    fireEvent.click(screen.getByRole("button", { name: M.edit }));
    await settle();
    expect(pane.of("allowance"), "the pane asked while Edit stood open").toHaveLength(1);
    fireEvent.click(screen.getByRole("button", { name: M.cancel }));
    await settle();
    expect(pane.of("allowance"), "Cancel did not ask the allowance again").toHaveLength(2);
    fireEvent.click(screen.getByRole("button", { name: M.connect }));
    expect(
      screen.getByRole("dialog", { name: "1 of 1 mailboxes" }).textContent,
      "the fresh answer did not change the offer",
    ).toContain(M.limitLine);
  });
});

describe("a provider's sign-in that came back is said here", () => {
  const microsoft = { ways: { microsoft: { redirect: true, device: false } } } as const;

  it("connected: the shipped sentence, a re-read and the mail state told", async () => {
    const door = fakeDoor({ ...microsoft, returned: { kind: "connected", created: true, address: B } });
    const pane = fakePane({
      list: [ok([row("mbx-a", A)]), ok([row("mbx-a", A), row("mbx-b", B)])],
      allowance: [ALLOWED],
    });
    const view = drawPane(pane.wire, { connect: door.door });
    await settle();
    expect(screen.getByText(say(M.oauthConnected, { address: B }))).toBeTruthy();
    expect(view.drained).toEqual(["refresh", "sync"]);
  });

  it("a declined consent is said calmly, as a status and never as an alert", async () => {
    const door = fakeDoor({ ...microsoft, returned: { kind: "refused", reason: "consent_declined" } });
    const pane = fakePane({ list: [ok([row("mbx-a", A)])], allowance: [ALLOWED] });
    drawPane(pane.wire, { connect: door.door });
    await settle();
    const said = screen.getByText(M.oauth_consent_declined);
    expect(said.closest('[role="status"]')).not.toBeNull();
    expect(said.closest('[role="alert"]')).toBeNull();
  });

  it("a sign-in that failed says the server's sentence, as an alert", async () => {
    const door = fakeDoor({
      ...microsoft,
      returned: { kind: "failed", reason: null, message: "The provider did not answer in time." },
    });
    const pane = fakePane({ list: [ok([row("mbx-a", A)])], allowance: [ALLOWED] });
    drawPane(pane.wire, { connect: door.door });
    await settle();
    expect(screen.getByText("The provider did not answer in time.").closest('[role="alert"]')).not.toBeNull();
  });

  it("while it finishes, the pane says so", async () => {
    const door = fakeDoor({ ...microsoft, returned: { kind: "running" } });
    const pane = fakePane({ list: [ok([row("mbx-a", A)])], allowance: [ALLOWED] });
    drawPane(pane.wire, { connect: door.door });
    await settle();
    expect(screen.getByText(M.oauthFinishing)).toBeTruthy();
  });
});

describe("after a write, the rows from before it are never shown as its result", () => {
  it("a removal whose re-read does not answer in time hides the rows behind the honest sentence", async () => {
    const pane = fakePane({ list: [ok([row("mbx-a", A)])], allowance: [ALLOWED], remove: [ok(null)] });
    drawPane(pane.wire, { opened: "mbx-a" });
    await settle();
    fireEvent.click(screen.getByRole("button", { name: M.remove }));
    fireEvent.click(screen.getByRole("button", { name: M.removeConfirm }));
    await settle();
    await tick(WRITE_SETTLE_MS);
    expect(screen.getByText(M.listBehind)).toBeTruthy();
    expect(screen.queryByRole("button", { name: new RegExp(A.replace(".", "\\.")) })).toBeNull();
  });
});
