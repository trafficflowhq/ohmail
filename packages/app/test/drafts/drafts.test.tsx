import { forgetQuick } from "@ohmail/app-logic/lists/quick-find";
/** @vitest-environment jsdom */
import type { EngineDraft } from "@ohmail/wire";
import words from "../../messages/drafts.en.json" with { type: "json" };
import { act, cleanup, fireEvent, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { PressVerdict } from "@ohmail/client-engine";
import { draftsOwed, useDraftsList, type DraftsDoor } from "@ohmail/app-logic/drafts";
import { UNDO_MS } from "@ohmail/app-logic/press/undo-window";
import type { UndoToastOptions } from "@ohmail/app-logic/press/undo-door";
import { PullContext } from "@ohmail/app-logic/session/pull-new-mail";
import { DraftsAbove, DraftsList, DraftsReading, useDiscardWords } from "../../src/drafts/index.js";
import { at, DESKTOP, draft, draw, inWords, pane, PHONE, stamp } from "../places/lists-world.js";
import { wideWindow } from "../ohbox/setup.js";
import { FrameContext, type FrameInner } from "../../src/frame/commands.js";
import { WriteAbove, type WriteBeside, type Writing } from "../../src/write/index.js";
import { fakeHost, NO_ENGINE } from "../support/fake-host.js";
import type { ReactNode } from "react";

interface Seen {
  opened: string[];
  read: string[];
  cancelled: string[];
  edited: string[];
  discarded: string[];
  resolved: Array<[string, string]>;
  again: string[];
  said: { message: string; options?: UndoToastOptions }[];
}

function door(seen: Seen, over: Partial<DraftsDoor> = {}): DraftsDoor {
  return {
    open: (d) => seen.opened.push(d.id),
    decide: () => ({ kind: "go" }),
    withdrawWaiting: async () => "none",
    discard: async (id): Promise<PressVerdict> => {
      seen.discarded.push(id);
      return { kind: "applied" };
    },
    readScheduled: (id) => seen.read.push(id),
    cancelSchedule: (id) => seen.cancelled.push(id),
    editScheduled: (d) => seen.edited.push(d.id),
    resolve: (id, outcome) => seen.resolved.push([id, outcome]),
    sendAgain: (d) => seen.again.push(d.id),
    repliesHere: () => false,
    heldHere: new Set(),
    waiting: new Set(),
    notSent: new Map(),
    ...over,
  };
}

function Drafts(props: {
  drafts: EngineDraft[];
  scheduled?: EngineDraft[];
  seen: Seen;
  door?: Partial<DraftsDoor>;
  open?: string | null;
  settled?: boolean;
  /** What the mail facts say of the account, as the seat reads them. */
  mail?: { owed: boolean; key: string };
  phone?: boolean;
  /** Write's address: the same list, beside the letter in the editor. */
  place?: "drafts" | "write";
}) {
  const model = useDraftsList({
    drafts: props.drafts,
    scheduled: props.scheduled ?? [],
    settled: props.settled ?? true,
    owed: props.mail ? draftsOwed(props.mail) : false,
    door: door(props.seen, props.door),
    report: (message, options) => props.seen.said.push({ message, options }),
    words: {
      discarded: "Discarded",
      undo: "Undo",
      changed: "This draft changed and was kept.",
      unsupported: "This server cannot safely discard this draft yet",
      notSent: "Discarded. Nothing was sent.",
      refused: (r) => r ?? "Refused",
      queued: (w) => w,
    },
    stamp,
    appointment,
    now: new Date(at(2, 10)),
  });
  const p = pane(props.place ?? "drafts", { open: props.open ?? null }, props.phone ? PHONE : undefined);
  return (
    <DraftsAbove model={model}>
      <DraftsList {...p} />
      <DraftsReading {...p} />
    </DraftsAbove>
  );
}

/** The frame's address around both columns, as the app's own frame stands it. */
function InFrame({
  place,
  open = () => undefined,
  children,
}: {
  place: "drafts" | "write";
  open?: (letter: string | null) => void;
  children: ReactNode;
}) {
  const { host } = fakeHost({ engine: NO_ENGINE, service: "self", scope: "a" });
  const inner = {
    api: { host, route: pane(place).route, plan: DESKTOP, commands: { go: () => undefined, open } },
  } as unknown as FrameInner;
  return <FrameContext.Provider value={inner}>{children}</FrameContext.Provider>;
}

/** The letter in the editor, as Write hands it to the list beside it: unsaved, or bound to its saved draft. */
function editorLetter(
  subject: string,
  body: string,
  to: { name: string; address: string } | null,
  draftId: string | null = null,
): Writing {
  return {
    compose: { subject, body },
    plan: { addresses: to ? [to] : [], cc: { addresses: [] }, bcc: { addresses: [] }, mutation: { draftId } },
    composeSend: { phase: "idle" },
    discardCompose: () => undefined,
  } as unknown as Writing;
}

const openRows = () =>
  screen
    .getAllByRole("button")
    .filter((button) => button.matches(".oh-row-open"))
    .map((button) => button.getAttribute("aria-label"));

/** The seat's appointment: a time to come, printed apart from a row's past stamp. */
const appointment = (iso: string): string => `due ${iso.slice(5, 16).replace("T", " ")}`;

const fresh = (): Seen => ({
  opened: [],
  read: [],
  cancelled: [],
  edited: [],
  discarded: [],
  resolved: [],
  again: [],
  said: [],
});
it("offers the list's Pull new mail action from Drafts More", () => {
  const pull = vi.fn();
  draw(
    <PullContext value={{ available: true, pull, pulling: false }}>
      <Drafts drafts={[]} seen={fresh()} />
    </PullContext>,
  );
  fireEvent.click(screen.getByRole("button", { name: words.drafts.listMenu }));
  fireEvent.click(screen.getByRole("menuitem", { name: /pull new mail/i }));
  expect(pull).toHaveBeenCalledOnce();
});

it("dismissing Drafts More consumes the whole tap over Discard", async () => {
  const seen = fresh();
  const { container } = draw(
    <PullContext value={{ available: true, pull: () => {}, pulling: false }}>
      <Drafts drafts={[draft({ id: "d1", subject: "Keep this draft" })]} seen={seen} phone />
    </PullContext>,
  );
  const more = screen.getByRole("button", { name: words.drafts.listMenu });
  const discard = screen.getByRole("button", { name: "Discard" });
  fireEvent.click(more);
  const veil = container.querySelector("[data-veil]")!;
  const down = new MouseEvent("pointerdown", { bubbles: true, cancelable: true });
  Object.defineProperty(down, "pointerType", { value: "touch" });
  fireEvent(veil, down);
  // A browser can hit the Discard button if the veil is removed before the tap finishes.
  fireEvent.click(veil.isConnected ? veil : discard);
  await flush();
  expect(seen.said).toEqual([]);
  expect(seen.opened).toEqual([]);
  expect(more.getAttribute("aria-expanded")).toBe("false");
  expect(screen.getByRole("button", { name: /Keep this draft/ })).toBeTruthy();
});

const flush = () =>
  act(async () => {
    await Promise.resolve();
    await Promise.resolve();
  });

beforeEach(() => {
  wideWindow();
  vi.useFakeTimers();
});
afterEach(() => {
  forgetQuick();
  cleanup();
  vi.useRealTimers();
});

describe("Drafts lists the sends set for later first, then the drafts", () => {
  it("leaves the oldest draft above the phone navigation dock", () => {
    const seen = fresh();
    draw(<Drafts seen={seen} drafts={[draft({ id: "oldest", subject: "The oldest draft" })]} phone />);

    expect(
      document.querySelector('[data-phone-list-padding="dock"]'),
      "the phone Drafts sheet leaves room to reach its last row above navigation",
    ).not.toBeNull();
  });

  it("puts the soonest scheduled send first, says when it sends, and offers Cancel send, not Discard", () => {
    const seen = fresh();
    draw(
      <Drafts
        seen={seen}
        drafts={[draft({ id: "d1", subject: "Half a letter" })]}
        scheduled={[
          draft({ id: "s-late", subject: "Later one", status: "scheduled", sendAt: at(9) }),
          draft({ id: "s-soon", subject: "Sooner one", status: "scheduled", sendAt: at(4) }),
        ]}
      />,
    );
    const scheduled = screen.getByRole("list", { name: "Scheduled" });
    const rows = scheduled.querySelectorAll("[data-id]");
    expect([...rows].map((r) => r.getAttribute("data-id"))).toEqual(["s-soon", "s-late"]);
    // Its time stands beside the name, in the slot of every other row's; the subject has the line below.
    expect(rows[0]!.querySelector(".oh-row-when")?.textContent).toBe(appointment(at(4)));
    expect(
      within(scheduled).getByLabelText(`Sends ${appointment(at(4))}`),
      "spoken with its verb",
    ).toBeTruthy();
    // A press opens it to read: nothing is taken off.
    fireEvent.click(rows[0]!);
    expect([seen.read, seen.edited, seen.cancelled]).toEqual([["s-soon"], [], []]);
    fireEvent.click(screen.getAllByRole("button", { name: "Cancel send" })[0]!);
    expect(seen.cancelled).toEqual(["s-soon"]);
    expect(scheduled.textContent).not.toContain("Discard");
  });

  it("read while it is taken back or sent elsewhere, says which in its place, and offers only what still stands", () => {
    const seen = fresh();
    const row = draft({
      id: "s1",
      subject: "Studio visit",
      body: "See you at the kiln",
      status: "scheduled",
      sendAt: at(4),
    });
    let letter: ReturnType<NonNullable<DraftsDoor["scheduled"]>> = { row, stand: "scheduled" };
    const reading = () => (
      <Drafts seen={seen} drafts={[]} scheduled={[row]} open="s1" door={{ scheduled: () => letter }} />
    );
    const view = draw(reading());
    const verbs = () =>
      [words.drafts.scheduledEdit, words.drafts.scheduledCancel].filter(
        (name) => within(sheet()).queryByRole("button", { name }) !== null,
      );
    const sheet = () =>
      screen
        .getByText("See you at the kiln", { selector: ".oh-message *" })
        .closest<HTMLElement>(".oh-sheet")!;
    expect(sheet().textContent).toContain(`Sends ${appointment(at(4))}`);
    expect(verbs()).toEqual(["Edit", "Cancel send"]);

    // Edit without a connection: the cancel waits, and when it lands the letter is still here and says what it is.
    fireEvent.click(within(sheet()).getByRole("button", { name: words.drafts.scheduledEdit }));
    letter = { row, stand: "cancelling" };
    view.rerender(inWords(reading(), "en"));
    expect(sheet().textContent).toContain(words.drafts.scheduleCancelQueued);
    expect(verbs()).toEqual([]);

    letter = { row: { ...row, status: "draft", sendAt: null }, stand: "draft" };
    view.rerender(inWords(reading(), "en"));
    expect(sheet().textContent).toContain(words.drafts.scheduledNowDraft);
    expect(verbs()).toEqual(["Edit"]);

    letter = { row: { ...letter.row, sendError: "The mail server refused it" }, stand: "draft" };
    view.rerender(inWords(reading(), "en"));
    expect(sheet().textContent).toContain("The mail server refused it");

    letter = { row: { ...row, status: "sent", body: null }, stand: "sent" };
    view.rerender(inWords(reading(), "en"));
    expect(sheet().textContent).toContain(words.drafts.scheduledGone);
    expect(verbs()).toEqual([]);
  });

  it("leads back to the list from a scheduled letter on a phone", () => {
    const row = draft({ id: "s1", subject: "Studio visit", status: "scheduled", sendAt: at(4) });
    const open = vi.fn();
    draw(
      <InFrame place="drafts" open={open}>
        <Drafts
          seen={fresh()}
          drafts={[]}
          scheduled={[row]}
          open="s1"
          door={{ scheduled: () => ({ row, stand: "scheduled" }) }}
          phone
        />
      </InFrame>,
    );
    fireEvent.click(screen.getByRole("button", { name: words.drafts.title }));
    expect(open).toHaveBeenCalledWith(null);
  });

  it("keeps the body preview and Cancel send when a scheduled draft has no send time", () => {
    const seen = fresh();
    const body = "The revised plans are ready.";
    draw(
      <Drafts
        seen={seen}
        drafts={[]}
        scheduled={[
          draft({ id: "scheduled-without-time", subject: "Revised plans", body, status: "scheduled" }),
        ]}
        phone
      />,
    );
    const scheduled = within(screen.getByRole("region", { name: "Scheduled" }));
    const cancel = scheduled.getByRole("button", { name: "Cancel send" });
    expect(scheduled.getByText(body)).toBeTruthy();
    fireEvent.click(cancel);
    expect(seen.cancelled).toEqual(["scheduled-without-time"]);
  });

  it("a row with nobody to send to says so, and a press opens it through the door", () => {
    const seen = fresh();
    draw(<Drafts seen={seen} drafts={[draft({ id: "d1", to: [] })]} />);
    expect(screen.getByText("Who is it for?")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: /Who is it for\?/ }));
    expect(seen.opened).toEqual(["d1"]);
  });

  it("a letter that did not go says so on its row as a line that is read under a pointer too, and an ordinary draft's preview stays one line", () => {
    const seen = fresh();
    const said = "Not sent. Sending did not work, but your draft is kept, so try again.";
    draw(
      <Drafts
        seen={seen}
        drafts={[
          draft({ id: "d1", subject: "Refused" }),
          draft({ id: "d2", subject: "Plain", body: "Just a draft." }),
        ]}
        door={{ notSent: new Map([["d1", said]]) }}
      />,
    );
    const refused = document.querySelector('.dr-row[data-id="d1"]')!;
    expect(refused.textContent).toContain(said);
    /* A row with its own Discard hides its second line under a pointer, except a line marked to be read. */
    expect(refused.querySelector(".oh-row")?.hasAttribute("data-preview-wrap")).toBe(true);
    const plain = document.querySelector('.dr-row[data-id="d2"]')!;
    expect(plain.querySelector(".oh-row")?.hasAttribute("data-preview-wrap")).toBe(false);
  });

  it("says it is loading while the mirror is owed, and empty only once it is read", () => {
    const seen = fresh();
    const view = draw(<Drafts seen={seen} drafts={[]} settled={false} />);
    expect(document.body.textContent).toContain("Loading your drafts");
    expect(document.body.textContent).not.toContain("No drafts");
    view.unmount();
    draw(<Drafts seen={seen} drafts={[]} />);
    expect(
      screen.getAllByRole("paragraph").filter((paragraph) => paragraph.textContent === "No drafts"),
    ).toHaveLength(1);
  });

  it("says at once that it is empty while a mailbox import is still running, and loads only for its own first read", () => {
    const seen = fresh();
    const view = draw(<Drafts seen={seen} drafts={[]} mail={{ owed: true, key: "importing" }} />);
    expect(document.body.textContent).not.toContain("Loading your drafts");
    expect(document.body.textContent).toContain("No drafts");
    view.unmount();
    draw(<Drafts seen={seen} drafts={[]} mail={{ owed: true, key: "syncing" }} />);
    expect(document.body.textContent).toContain("Loading your drafts");
  });

  it("speaks German", () => {
    const seen = fresh();
    draw(<Drafts seen={seen} drafts={[draft({ id: "d1" })]} />, "de");
    expect(screen.getByRole("button", { name: "Verwerfen" })).toBeTruthy();
  });
});

describe("Discard is one press, with Undo", () => {
  it("hides the row at the press, offers Undo, and sends the delete only when the window closes", async () => {
    const seen = fresh();
    draw(
      <Drafts seen={seen} drafts={[draft({ id: "d1", subject: "Half a letter" }), draft({ id: "d2" })]} />,
    );
    fireEvent.click(screen.getAllByRole("button", { name: "Discard" })[0]!);
    await flush();
    expect(screen.queryByText("Half a letter")).toBeNull();
    expect(seen.said.at(-1)?.message).toBe("Discarded");
    expect(seen.discarded).toEqual([]);
    await act(async () => {
      vi.advanceTimersByTime(UNDO_MS);
    });
    await flush();
    expect(seen.discarded).toEqual(["d1"]);
    expect(seen.resolved).toEqual([]);
  });

  it("Undo brings the row back and nothing is deleted", async () => {
    const seen = fresh();
    draw(<Drafts seen={seen} drafts={[draft({ id: "d1", subject: "Half a letter" })]} />);
    fireEvent.click(screen.getByRole("button", { name: "Discard" }));
    await flush();
    act(() => seen.said.at(-1)?.options?.onAction?.());
    expect(screen.getByText("Half a letter")).toBeTruthy();
    await act(async () => {
      vi.advanceTimersByTime(UNDO_MS * 2);
    });
    expect(seen.discarded).toEqual([]);
  });

  it("a refusal stays in the row it was refused for, and hides nothing", async () => {
    const seen = fresh();
    draw(
      <Drafts
        seen={seen}
        drafts={[
          draft({ id: "d1", subject: "First held letter", status: "unverified" }),
          draft({ id: "d2", subject: "Second held letter", status: "unverified" }),
        ]}
        door={{ decide: () => ({ kind: "refuse", why: "still-sending" }) }}
      />,
    );
    const first = screen.getByRole("button", { name: /First held letter/ }).closest<HTMLElement>(".dr-row")!;
    const second = screen
      .getByRole("button", { name: /Second held letter/ })
      .closest<HTMLElement>(".dr-row")!;
    const discard = within(second).getByRole("button", { name: "Discard" });
    discard.focus();
    fireEvent.click(discard);
    await flush();
    const refusal = within(second).getByRole("alert");
    expect(refusal.textContent).toBe(words.drafts.discardStillSending);
    expect(document.activeElement).toBe(refusal);
    expect(within(first).queryByRole("alert")).toBeNull();
    expect(seen.discarded).toEqual([]);
  });

  it("leaves focus on the next draft when a delayed refusal arrives", async () => {
    const seen = fresh();
    let refuse!: (result: "unknown") => void;
    const answer = new Promise<"unknown">((resolve) => {
      refuse = resolve;
    });
    draw(
      <Drafts
        seen={seen}
        drafts={[draft({ id: "d1", subject: "First letter" }), draft({ id: "d2", subject: "Next letter" })]}
        door={{ withdrawWaiting: () => answer }}
      />,
    );
    const [discard, next] = screen.getAllByRole("button", { name: "Discard" });
    discard!.focus();
    fireEvent.click(discard!);
    next!.focus();
    await act(async () => {
      refuse("unknown");
    });
    const first = screen.getByRole("button", { name: /First letter/ }).closest<HTMLElement>(".dr-row")!;
    expect(within(first).getByRole("alert").textContent).toBe(words.drafts.discardCancelUnknown);
    expect(document.activeElement).toBe(next);
    expect(seen.discarded).toEqual([]);
  });

  it("keeps the draft when this browser cannot read its own send records and names a way forward", async () => {
    const seen = fresh();
    draw(
      <Drafts
        seen={seen}
        drafts={[draft({ id: "d1", subject: "My letter" })]}
        door={{ decide: () => ({ kind: "refuse", why: "unknown-jar" }) }}
      />,
    );
    fireEvent.click(screen.getByRole("button", { name: "Discard" }));
    await flush();
    expect(screen.getByRole("alert").textContent).toBe(words.drafts.discardUnknownJar);
    expect(screen.getByRole("button", { name: /My letter/ })).toBeTruthy();
    expect(seen.discarded).toEqual([]);
  });
});

describe("a send nobody could confirm", () => {
  function answers(sentence: string): void {
    const panel = screen.getByRole("toolbar", { name: words.drafts.heldActs });
    expect(within(panel).getByText(sentence)).toBeTruthy();
    expect(within(panel).getByRole("button", { name: words.drafts.sendAgain })).toBeTruthy();
    expect(within(panel).getByRole("button", { name: words.drafts.heldItWasSent })).toBeTruthy();
  }

  it("says so on its row, and open, stands Send again and It was sent beside Discard", () => {
    const seen = fresh();
    const drafts = [
      draft({ id: "h1", subject: "Sent or not", status: "unverified", updatedAt: at(1) }),
      draft({ id: "p1", subject: "Ordinary draft" }),
    ];
    const show = (open: string) => <Drafts seen={seen} open={open} drafts={drafts} />;
    const view = draw(show("h1"));
    const panel = screen.getByRole("toolbar", { name: words.drafts.heldActs });
    expect(within(panel).getByText(words.drafts.heldNotInSent)).toBeTruthy();
    expect(
      within(panel)
        .getAllByRole("button")
        .map((b) => b.getAttribute("aria-label") ?? b.textContent),
    ).toEqual([words.drafts.sendAgain, words.drafts.heldItWasSent, words.drafts.discard]);
    fireEvent.click(screen.getByRole("button", { name: "Send again" }));
    expect(seen.again).toEqual(["h1"]);
    expect(seen.resolved).toEqual([]);
    fireEvent.click(screen.getByRole("button", { name: "It was sent" }));
    expect(seen.resolved).toEqual([["h1", "arrived"]]);
    view.rerender(inWords(show("p1")));
    expect(screen.queryByRole("toolbar", { name: words.drafts.heldActs })).toBeNull();
  });

  it("offers both answers and Discard when the phone reader has to fold the actions", () => {
    const width = vi.spyOn(HTMLElement.prototype, "clientWidth", "get").mockReturnValue(390);
    const content = vi.spyOn(HTMLElement.prototype, "scrollWidth", "get").mockImplementation(function (
      this: HTMLElement,
    ) {
      if (this.getAttribute("aria-label") !== words.drafts.heldActs) return 0;
      const buttons = [...this.querySelectorAll("button")].filter((button) => !button.hidden);
      return (
        240 +
        buttons.reduce(
          (total, button) => total + (button.getAttribute("aria-haspopup") === "menu" ? 40 : 95),
          0,
        )
      );
    });
    try {
      const seen = fresh();
      draw(<Drafts seen={seen} open="held" drafts={[draft({ id: "held", status: "unverified" })]} phone />);
      const panel = within(screen.getByRole("toolbar", { name: words.drafts.heldActs }));
      expect(panel.getByRole("button", { name: words.drafts.sendAgain })).toBeTruthy();
      const more = panel.getByRole("button", { name: "More" });
      fireEvent.click(more);
      expect(screen.getByRole("menuitem", { name: words.drafts.discard })).toBeTruthy();
      fireEvent.click(screen.getByRole("menuitem", { name: words.drafts.heldItWasSent }));
      expect(seen.resolved).toEqual([["held", "arrived"]]);
      expect(seen.again).toEqual([]);
      expect(seen.discarded).toEqual([]);
    } finally {
      content.mockRestore();
      width.mockRestore();
    }
  });

  it("a row this browser holds by its own record is held too, though the server calls it a draft", () => {
    const seen = fresh();
    const held = draft({ id: "h1", subject: "Sent or not", updatedAt: "2026-08-02T09:55:00.000Z" });
    const ordinary = draft({ id: "h2", subject: "Another letter" });
    const show = (open: string) => (
      <Drafts seen={seen} open={open} drafts={[held, ordinary]} door={{ heldHere: new Set(["h1"]) }} />
    );
    const view = draw(show("h1"));
    expect(screen.getByRole("button", { name: /Sent or not/ }).getAttribute("aria-description")).toBe(
      `Unconfirmed, ${words.drafts.heldChecking}`,
    );
    expect(
      screen.getByRole("button", { name: /Another letter/ }).getAttribute("aria-description"),
    ).toBeNull();
    answers(words.drafts.heldChecking);
    view.rerender(inWords(show("h2")));
    expect(screen.queryByRole("toolbar", { name: words.drafts.heldActs })).toBeNull();
  });

  it("checking Sent ends after twenty minutes, and both answers remain available", () => {
    const seen = fresh();
    const drafts = [
      draft({ id: "recent", subject: "Recent", status: "unverified", updatedAt: "2026-08-02T09:41:00.000Z" }),
      draft({ id: "old", subject: "Earlier", status: "unverified", updatedAt: "2026-08-02T09:39:00.000Z" }),
    ];
    const show = (open: string) => <Drafts seen={seen} drafts={drafts} open={open} />;
    const view = draw(show("recent"));
    expect(screen.getByRole("button", { name: /Recent/ }).getAttribute("aria-description")).toBe(
      `Unconfirmed, ${words.drafts.heldChecking}`,
    );
    expect(screen.getByRole("button", { name: /Earlier/ }).getAttribute("aria-description")).toBe(
      `Unconfirmed, ${words.drafts.heldNotInSent}`,
    );
    answers(words.drafts.heldChecking);
    view.rerender(inWords(show("old")));
    answers(words.drafts.heldNotInSent);
    expect(document.body.textContent).not.toContain("Did this message arrive");
    expect(document.body.textContent).not.toContain("over a week");
  });

  function expectHeldAnswers(status: EngineDraft["status"], updatedAt: string, sentence: string): void {
    const seen = fresh();
    const drafts = [
      draft({ id: "h1", subject: "Held letter", body: "The held letter body", status, updatedAt }),
      draft({ id: "p1", subject: "Ordinary draft" }),
    ];
    const show = (open: string) => <Drafts seen={seen} open={open} drafts={drafts} />;
    const view = draw(show("h1"));
    expect(screen.getByRole("button", { name: /Held letter/ }).getAttribute("aria-description")).toBe(
      `Unconfirmed, ${sentence}`,
    );
    expect(screen.getByRole("article").textContent).toContain("The held letter body");
    answers(sentence);
    fireEvent.click(screen.getByRole("button", { name: words.drafts.sendAgain }));
    expect(seen.again).toEqual(["h1"]);
    expect(seen.resolved).toEqual([]);
    fireEvent.click(screen.getByRole("button", { name: words.drafts.heldItWasSent }));
    expect(seen.resolved).toEqual([["h1", "arrived"]]);
    view.rerender(inWords(show("p1")));
    expect(screen.queryByRole("toolbar", { name: words.drafts.heldActs })).toBeNull();
  }

  it("the row and its two answers explain an unreadable time", () => {
    expectHeldAnswers("unverified", "unreadable", words.drafts.heldNotInSent);
  });

  it("the row and its two answers explain an interrupted send", () => {
    expectHeldAnswers("sending", "2026-08-02T09:59:00.000Z", words.drafts.heldInterrupted);
  });

  it("a send waiting to go says so, and is not a held row", () => {
    const seen = fresh();
    draw(<Drafts seen={seen} open="w1" drafts={[draft({ id: "w1" })]} door={{ waiting: new Set(["w1"]) }} />);
    expect(screen.getByText("Waiting to send.")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Send again" })).toBeNull();
  });
});

describe("the window's words", () => {
  it("are Drafts' own, in both languages, the server's sentence quoted when it names one", () => {
    const said: string[] = [];
    function Words() {
      const w = useDiscardWords();
      said.push(w.discarded, w.undo, w.refused("frozen"), w.refused(null), w.queued("organizer"));
      return null;
    }
    draw(<Words />, "de");
    expect(said[0]).toBe("Verworfen");
    expect(said[1]).toBe("Rückgängig");
    expect(said[2]).toContain("frozen");
    expect(said[3]).not.toContain("frozen");
    expect(said[4]).not.toBe("");
  });
});

it("a touch hold opens only the selected draft actions", async () => {
  const seen = fresh();
  draw(
    <Drafts
      drafts={[
        draft({ id: "first", subject: "First letter" }),
        draft({ id: "second", subject: "Second letter" }),
      ]}
      seen={seen}
      phone
    />,
  );
  const first = screen.getByRole("button", { name: /First letter/ });
  const second = screen.getByRole("button", { name: /Second letter/ });
  const touch = (el: HTMLElement, type: string) => {
    const event = new MouseEvent(type, { bubbles: true, cancelable: true, clientX: 90, clientY: 120 });
    Object.assign(event, { pointerType: "touch", pointerId: 1, isPrimary: true });
    fireEvent(el, event);
  };
  touch(first, "pointerdown");
  act(() => vi.advanceTimersByTime(760));
  expect(screen.queryByRole("menu")).toBeNull();
  touch(first, "pointerup");
  fireEvent.click(first, { detail: 1 });
  expect(seen.opened).toEqual([]);
  const menu = screen.getByRole("menu");
  expect(within(menu).getByRole("menuitem", { name: "Discard" })).toBeTruthy();
  fireEvent.click(within(menu).getByRole("menuitem", { name: "Open" }));
  expect(seen.opened).toEqual(["first"]);
  touch(second, "pointerdown");
  act(() => vi.advanceTimersByTime(80));
  touch(second, "pointerup");
  fireEvent.click(second, { detail: 1 });
  expect(screen.queryByRole("menu")).toBeNull();
  expect(seen.opened).toEqual(["first", "second"]);
});

it("filters a held draft out of both panes until the field clears", () => {
  const seen = fresh();
  draw(
    <Drafts
      seen={seen}
      open="held"
      drafts={[
        draft({ id: "held", subject: "Market date", status: "unverified" }),
        draft({ id: "other", subject: "Glaze order" }),
      ]}
    />,
  );
  const field = screen.getByRole("textbox", { name: "Search Drafts" });
  fireEvent.change(field, { target: { value: "market" } });
  expect(screen.getAllByRole("button").filter((button) => button.matches(".oh-row-open"))).toHaveLength(1);
  expect(screen.getByRole("button", { name: "Send again" })).toBeTruthy();
  fireEvent.change(field, { target: { value: "glaze" } });
  expect(screen.queryByText("Market date")).toBeNull();
  expect(screen.queryByRole("button", { name: "Send again" })).toBeNull();
  fireEvent.keyDown(field, { key: "Escape" });
  expect(screen.getAllByRole("button").filter((button) => button.matches(".oh-row-open"))).toHaveLength(2);
  expect(screen.getByRole("button", { name: "Send again" })).toBeTruthy();
  expect(seen.opened).toEqual([]);
});

it("walks filtered draft rows without entering an editor", () => {
  const seen = fresh();
  draw(
    <Drafts
      seen={seen}
      drafts={[
        draft({ id: "one", subject: "Glaze order" }),
        draft({ id: "two", subject: "Market date" }),
        draft({ id: "three", subject: "Glaze plans" }),
      ]}
    />,
  );
  const field = screen.getByRole("textbox", { name: "Search Drafts" });
  fireEvent.change(field, { target: { value: "glaze" } });
  fireEvent.keyDown(field, { key: "ArrowDown" });
  const key = (key: string) => fireEvent.keyDown(document.activeElement!, { key });
  expect(document.activeElement).toBe(screen.getByRole("button", { name: /Glaze order/ }));
  for (const [next, prev] of [
    ["j", "k"],
    ["ArrowDown", "ArrowUp"],
  ] as const) {
    key(next);
    expect(document.activeElement).toBe(screen.getByRole("button", { name: /Glaze plans/ }));
    key(prev);
    expect(document.activeElement).toBe(screen.getByRole("button", { name: /Glaze order/ }));
  }
  expect(seen.opened).toEqual([]);
});

describe("the field stands in one place in every state", () => {
  it.each([
    ["a window", false],
    ["a phone", true],
  ] as const)(
    "on %s: with drafts, beside the editor, while searching, after Discard and with none",
    async (_, phone) => {
      const seen = fresh();
      const drafts = [
        draft({ id: "one", subject: "Glaze order" }),
        draft({ id: "two", subject: "Market date" }),
      ];
      const show = (place: "drafts" | "write") => (
        <InFrame place={place}>
          <Drafts seen={seen} drafts={drafts} place={place} phone={phone} />
        </InFrame>
      );
      const view = draw(show("drafts"));
      const field = screen.getByRole("textbox", { name: "Search Drafts" });
      const row = screen.getByRole("button", { name: /Glaze order/ });
      row.focus();
      view.rerender(inWords(show("write")));
      expect(screen.getByRole("textbox", { name: "Search Drafts" })).toBe(field);
      expect(document.activeElement).toBe(row);

      fireEvent.change(field, { target: { value: "market" } });
      expect(openRows()).toEqual([expect.stringContaining("Market date")]);
      fireEvent.change(field, { target: { value: "kiln" } });
      expect(openRows()).toEqual([]);
      expect(screen.getByText("Nothing in Drafts matches “kiln”.")).toBeTruthy();
      expect(document.body.textContent).not.toContain("No drafts");
      fireEvent.keyDown(field, { key: "Escape" });
      expect(openRows()).toHaveLength(2);

      view.rerender(inWords(show("drafts")));
      for (const discard of screen.getAllByRole("button", { name: "Discard" })) fireEvent.click(discard);
      await flush();
      expect(openRows()).toEqual([]);
      expect(document.body.textContent).toContain("No drafts");
      expect(screen.getByRole("textbox", { name: "Search Drafts" })).toBe(field);
    },
  );

  it("keeps the editor's own letter whatever the field holds, while the other rows narrow", () => {
    const letter = editorLetter("Kiln schedule", "Firing on Friday", {
      name: "Ida Brenner",
      address: "ida@studio.example",
    });
    draw(
      <InFrame place="write">
        <WriteAbove writing={letter} beside={{} as WriteBeside}>
          <Drafts
            seen={fresh()}
            drafts={[
              draft({ id: "one", subject: "Glaze order" }),
              draft({ id: "two", subject: "Market date" }),
            ]}
            place="write"
          />
        </WriteAbove>
      </InFrame>,
    );
    const field = screen.getByRole("textbox", { name: "Search Drafts" });
    expect(openRows()).toHaveLength(3);
    for (const words of ["kiln", "friday", "brenner", "studio.example"]) {
      fireEvent.change(field, { target: { value: words } });
      expect(openRows(), words).toEqual([expect.stringContaining("Kiln schedule")]);
      expect(screen.queryByText(/Nothing in Drafts matches/), words).toBeNull();
    }
    fireEvent.change(field, { target: { value: "glaze" } });
    expect(openRows()).toEqual([
      expect.stringContaining("Kiln schedule"),
      expect.stringContaining("Glaze order"),
    ]);
    fireEvent.change(field, { target: { value: "invoice" } });
    expect(openRows()).toEqual([expect.stringContaining("Kiln schedule")]);
    expect(screen.getByText("Nothing in Drafts matches “invoice”.")).toBeTruthy();
  });

  it("keeps a saved draft open in the editor with its Discard, matched by what the editor holds now", () => {
    // The saved copy still says "Glaze order"; the editor already says "Kiln plans".
    const letter = editorLetter("Kiln plans", "Firing on Friday", null, "one");
    draw(
      <InFrame place="write">
        <WriteAbove writing={letter} beside={{} as WriteBeside}>
          <Drafts
            seen={fresh()}
            drafts={[
              draft({ id: "one", subject: "Glaze order" }),
              draft({ id: "two", subject: "Market date" }),
            ]}
            place="write"
          />
        </WriteAbove>
      </InFrame>,
    );
    const field = screen.getByRole("textbox", { name: "Search Drafts" });
    fireEvent.change(field, { target: { value: "market" } });
    expect(openRows()).toEqual([
      expect.stringContaining("Glaze order"),
      expect.stringContaining("Market date"),
    ]);
    const open = screen.getByRole("button", { name: /Glaze order/ }).closest<HTMLElement>(".dr-row")!;
    expect(within(open).getByRole("button", { name: "Discard" })).toBeTruthy();
    fireEvent.change(field, { target: { value: "kiln" } });
    expect(openRows()).toEqual([expect.stringContaining("Glaze order")]);
    expect(screen.queryByText(/Nothing in Drafts matches/)).toBeNull();
    fireEvent.change(field, { target: { value: "invoice" } });
    expect(openRows()).toEqual([expect.stringContaining("Glaze order")]);
    expect(screen.getByText("Nothing in Drafts matches “invoice”.")).toBeTruthy();
  });

  it("keeps words left over from a Drafts search beside a new letter, and the letter's row with them", () => {
    const letter = editorLetter("", "", null);
    const drafts = [
      draft({ id: "one", subject: "Glaze order" }),
      draft({ id: "two", subject: "Market date" }),
    ];
    const show = (place: "drafts" | "write") => (
      <InFrame place={place}>
        <WriteAbove writing={letter} beside={{} as WriteBeside}>
          <Drafts seen={fresh()} drafts={drafts} place={place} />
        </WriteAbove>
      </InFrame>
    );
    const view = draw(show("drafts"));
    const field = screen.getByRole<HTMLInputElement>("textbox", { name: "Search Drafts" });
    fireEvent.change(field, { target: { value: "glaze" } });
    expect(openRows()).toEqual([expect.stringContaining("Glaze order")]);
    view.rerender(inWords(show("write")));
    expect(screen.getByRole("textbox", { name: "Search Drafts" })).toBe(field);
    expect(field.value).toBe("glaze");
    expect(openRows()).toEqual([
      expect.stringContaining("Who is it for?"),
      expect.stringContaining("Glaze order"),
    ]);
    expect(screen.queryByText(/Nothing in Drafts matches/)).toBeNull();
  });

  it("says in German that nothing matches, and that there are none", () => {
    const view = draw(
      <Drafts seen={fresh()} drafts={[draft({ id: "one", subject: "Glasur" })]} place="write" />,
      "de",
    );
    fireEvent.change(screen.getByRole("textbox", { name: "In „Entwürfe“ suchen" }), {
      target: { value: "Markt" },
    });
    expect(screen.getByText("Nichts in Entwürfen passt zu „Markt“.")).toBeTruthy();
    view.unmount();
    forgetQuick();
    draw(<Drafts seen={fresh()} drafts={[]} />, "de");
    expect(screen.getByRole("textbox", { name: "In „Entwürfe“ suchen" })).toBeTruthy();
    expect(document.body.textContent).toContain("Keine Entwürfe");
  });
});
