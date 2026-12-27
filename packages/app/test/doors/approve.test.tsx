/** @vitest-environment jsdom */
import { cleanup, fireEvent, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { NONE } from "../../src/host/contract.js";
import {
  ApprovePage,
  type ApproveAsked,
  type ApproveDoor,
  type ApproveState,
} from "../../src/doors/approve/index.js";
import en from "../../messages/doors.en.json" with { type: "json" };
import de from "../../messages/doors.de.json" with { type: "json" };
import { drawIn, factorSpies, stop, waitingStepUp } from "./desktop-support.js";

/**
 * A COMPUTER ASKS TO BE SIGNED IN, over a fake door: the page names it in its own words (as text, whatever they are),
 * where it asked from and the account the confirm binds; Confirm and Not me are the door's; a stale factor is asked
 * over the page; every way the request cannot be confirmed is one sentence.
 */
const W = en.approve;
const ASKED: ApproveAsked = {
  label: "Kitchen laptop",
  platform: "Linux",
  minutes: 0,
  network: "a home network",
  otherNetwork: false,
  account: "a@example.test",
  remaining: 280,
};
const ask = (
  o: Partial<Extract<ApproveState, { at: "ask" }>> = {},
  asked: Partial<ApproveAsked> = {},
): ApproveState => ({
  at: "ask",
  asked: { ...ASKED, ...asked },
  busy: false,
  retryIn: null,
  refusal: null,
  factor: false,
  ...o,
});

function draw(state: ApproveState, words: Record<string, unknown> = en, locale: "en" | "de" = "en") {
  const door: ApproveDoor = {
    state,
    confirm: vi.fn(),
    deny: vi.fn(),
    stepUp: waitingStepUp,
    factor: factorSpies(),
  };
  const view = drawIn(<ApprovePage door={door} />, words, locale);
  return { view, door };
}
const page = () => document.body.textContent ?? "";

beforeEach(() => {
  Element.prototype.animate ??= () => ({ cancel() {} }) as unknown as Animation;
});
afterEach(cleanup);

describe("a computer asks to be signed in", () => {
  it("names the computer in its sentence; its platform, when and from where it asked, the account and the time left are its facts", () => {
    draw(ask());
    expect(page()).toContain(W.titleOn.replace("<name>{computer}</name>.", "Kitchen laptop"));
    /* The page's sentence is its line, as the design draws it, not a heading. */
    expect(screen.queryByRole("heading")).toBeNull();
    for (const said of [
      "Linux",
      W.requestedJustNow.replace("{network}", "a home network").replace(/\.$/, ""),
      W.signsIn.replace("{email}", "a@example.test"),
      W.onlyYours,
      W.left.replace("{time}", "4:40"),
    ])
      expect(page()).toContain(said);
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("Confirm and Not me are the door's", () => {
    const { door } = draw(ask());
    fireEvent.click(screen.getByRole("button", { name: W.confirm }));
    fireEvent.click(screen.getByRole("button", { name: W.deny }));
    expect(door.confirm).toHaveBeenCalledTimes(1);
    expect(door.deny).toHaveBeenCalledTimes(1);
  });

  it("draws the computer's own words as text, and says so where it gave none", () => {
    draw(
      ask(
        {},
        { label: '<img src=x onerror="alert(1)">', platform: null, network: null, minutes: 3, account: null },
      ),
    );
    expect(page()).toContain('<img src=x onerror="alert(1)">');
    expect(document.querySelector("img")).toBeNull();
    expect(page()).toContain(W.requestedMinutesAgoNoNetwork.replace("{minutes}", "3").replace(/\.$/, ""));
    expect(page()).not.toContain(W.signsIn.replace("{email}", ""));
    cleanup();
    /* A computer that gave no name is "this computer". */
    draw(ask({}, { label: null }));
    expect(page()).toContain(stop(W.title));
  });

  it.each(["Android", "Linux"])("warns and confirms %s once after a rollback to 2.1.21", (platform) => {
    const { door } = draw(ask({}, { platform, otherNetwork: true, legacyApproval: true }));
    expect(screen.getByRole("alert").textContent).toContain(W.otherNetwork);
    fireEvent.click(screen.getByRole("button", { name: W.confirm }));
    expect(door.confirm).toHaveBeenCalledTimes(1);
    expect(door.confirm).toHaveBeenCalledWith();
  });

  it("from another network: says so, as a refusal to read before the press", () => {
    draw(ask({}, { otherNetwork: true }));
    expect(screen.getByRole("alert").textContent).toContain(W.otherNetwork);
    expect(page()).toContain(stop(W.sameNetworkRequired));
    expect((screen.getByRole("button", { name: W.confirm }) as HTMLButtonElement).disabled).toBe(true);
    expect((screen.getByRole("button", { name: W.deny }) as HTMLButtonElement).disabled).toBe(false);
  });

  it("a busy server is a wait with Confirm still live; a press in flight is not", () => {
    draw(ask({ busy: true, retryIn: 8 }));
    // It stands where the time left stands, and is announced as it counts, as the shipped page did.
    const waiting = W.busyRetrying.replace("{seconds}", "8");
    expect(screen.getByRole("status").textContent).toBe(waiting);
    expect(page()).toContain(waiting.replace(/\.$/, ""));
    expect(page()).not.toContain(W.left.replace("{time}", "4:40"));
    expect((screen.getByRole("button", { name: W.confirm }) as HTMLButtonElement).disabled).toBe(false);
    cleanup();
    const { door } = draw(ask({ busy: true }));
    expect((screen.getByRole("button", { name: W.working }) as HTMLButtonElement).disabled).toBe(true);
    fireEvent.click(screen.getByRole("button", { name: W.deny }));
    expect(door.deny).toHaveBeenCalledTimes(1);
    expect(door.confirm).not.toHaveBeenCalled();
  });

  it("the shell's sentence for the last press stands under the page's sentence", () => {
    draw(ask({ refusal: W.busyGaveUp }));
    expect(screen.getByRole("alert").textContent).toContain(W.busyGaveUp);
  });

  it("keeps one factor in the page and suppresses the device prompt for automatic return", () => {
    const { door } = draw(
      ask({ factor: true }, { automatic: true, codeRequired: true, authenticator: true }),
    );
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(screen.getAllByRole("textbox")).toEqual([screen.getByLabelText(en.stepUp.codeLabel)]);
    expect(screen.queryByText(W.authenticatorCode.replace("{app}", "ohmail"))).toBeNull();
    expect(screen.getByRole("button", { name: W.confirm })).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: W.deny }));
    expect(door.deny).toHaveBeenCalledTimes(1);
  });

  it("keeps the network warning without requiring a code for automatic return", () => {
    const { door } = draw(ask({}, { automatic: true, otherNetwork: true, bindingRequired: true }));
    expect(screen.getByRole("alert").textContent).toContain(W.otherNetwork);
    expect(screen.queryByRole("textbox")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: W.confirm }));
    expect(door.confirm).toHaveBeenCalledWith();
  });

  it("submits a requested device code with Enter and never sends a partial one", () => {
    const { door } = draw(ask({}, { codeRequired: true }));
    const field = screen.getByRole("textbox") as HTMLInputElement;
    expect(field.form).toBeTruthy();
    fireEvent.change(field, { target: { value: "123" } });
    fireEvent.submit(field.form!);
    expect(door.confirm).not.toHaveBeenCalled();
    fireEvent.change(field, { target: { value: "123456" } });
    fireEvent.submit(field.form!);
    expect(door.confirm).toHaveBeenCalledWith("123456");
  });

  it("a stale second factor is asked over the page, and its answers are the door's", () => {
    const { door } = draw(ask({ factor: true }));
    expect(screen.getByRole("dialog")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: new RegExp(en.stepUp.cancel) }));
    expect(door.factor.onCancel).toHaveBeenCalledTimes(1);
  });
});

describe("every other state is one sentence", () => {
  const cases: [ApproveState, string][] = [
    [{ at: "closed" }, W.notOffered],
    [{ at: "bare" }, W.missing],
    [{ at: "checking", retryIn: null }, W.working],
    [{ at: "checking", retryIn: 5 }, "retrying in 5 s"],
    [{ at: "unchecked" }, W.signInUnchecked],
    [
      { at: "refused", said: "This window is for a different account." },
      "This window is for a different account.",
    ],
    [{ at: "gone", said: null }, W.expired],
    [{ at: "gone", said: W.used }, W.used],
    [{ at: "done" }, W.doneBody],
    [{ at: "denied" }, W.deniedBody],
  ];
  for (const [state, said] of cases) {
    it(`${state.at}: says it, and offers no press`, () => {
      draw(state);
      expect(page()).toContain(said);
      expect(screen.queryAllByRole("button")).toEqual([]);
    });
  }

  it("done and denied say their own sentences", () => {
    draw({ at: "done" });
    expect(page()).toContain(stop(W.doneTitle));
    expect(page()).toContain(W.doneBody);
    expect(screen.getByRole("status").textContent).toContain(stop(W.doneTitle));
    cleanup();
    draw({ at: "denied" });
    expect(page()).toContain(W.deniedTitle);
  });

  it("a build with no server says so", () => {
    drawIn(<ApprovePage door={NONE} />, en);
    expect(page()).toContain(W.unavailableBody);
    expect(screen.queryAllByRole("button")).toEqual([]);
  });

  it("speaks German where the catalogue is German", () => {
    draw(ask(), de, "de");
    expect(screen.getByRole("button", { name: de.approve.confirm })).toBeTruthy();
    expect(page()).toContain(de.approve.onlyYours);
    expect(page()).toContain(
      de.approve.titleOn.replace("<name>{computer}</name>", "Kitchen laptop").replace(/\.$/, ""),
    );
  });
});
type Decline = "available" | "sending" | "absent";
const declineStates: Record<ApproveState["at"], [ApproveState, Decline][]> = {
  closed: [[{ at: "closed" }, "absent"]],
  bare: [[{ at: "bare" }, "absent"]],
  checking: [
    [{ at: "checking", retryIn: null }, "absent"],
    [{ at: "checking", retryIn: null, canDeny: true }, "available"],
    [{ at: "checking", retryIn: 2, canDeny: true }, "available"],
  ],
  unchecked: [
    [{ at: "unchecked" }, "absent"],
    [{ at: "unchecked", canDeny: true }, "available"],
  ],
  refused: [[{ at: "refused", said: W.signInUnchecked }, "absent"]],
  gone: [[{ at: "gone", said: W.expired }, "absent"]],
  ask: [
    [ask(), "available"],
    [ask({ busy: true }), "available"],
    [ask({ busy: true, retryIn: 2 }), "available"],
    [ask({ refusal: W.busyGaveUp }), "available"],
    [ask({ factor: true }), "available"],
    [ask({ factor: true }, { automatic: true }), "available"],
    [ask({}, { networkUnknown: true, automatic: true }), "available"],
    [ask({}, { otherNetwork: true, bindingRequired: true }), "available"],
    [ask({}, { codeRequired: true }), "available"],
    [ask({}, { codeRequired: true, authenticator: true }), "available"],
  ],
  handover: [
    [{ at: "handover", phone: true }, "available"],
    [{ at: "handover", phone: false, waitingForClaim: true }, "available"],
    [{ at: "handover", phone: false, elsewhere: true }, "available"],
  ],
  code: [
    [{ at: "code", code: "7".repeat(6), remaining: 30, busy: false }, "available"],
    [{ at: "code", code: "7".repeat(6), remaining: 30, busy: true }, "available"],
  ],
  declining: [
    [{ at: "declining", busy: true, refusal: null }, "sending"],
    [{ at: "declining", busy: false, refusal: W.declineFailed }, "available"],
  ],
  done: [
    [{ at: "done" }, "absent"],
    [{ at: "done", late: true }, "absent"],
  ],
  denied: [[{ at: "denied" }, "absent"]],
};

it.each(Object.values(declineStates).flat())("Not me in approval state %#", (state, expected) => {
  const { door } = draw(state);
  const decline = screen.queryByRole("button", { name: W.deny });
  if (expected === "absent") {
    expect(decline).toBeNull();
    return;
  }
  expect(decline).not.toBeNull();
  expect((decline as HTMLButtonElement).disabled).toBe(expected === "sending");
  fireEvent.click(decline!);
  expect(door.deny).toHaveBeenCalledTimes(expected === "sending" ? 0 : 1);
  expect(door.confirm).not.toHaveBeenCalled();
});
