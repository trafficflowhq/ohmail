/** @vitest-environment jsdom */
import { act, cleanup, fireEvent, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { TICK_MS } from "@ohmail/app-logic/mailboxes/pane/rows";
import type { MailboxRow, OrganizerPeek } from "@ohmail/app-logic/mailboxes/pane/types";
import { A, M, NOW, WORDS, drawPane, fakePane, ok, refusal, row } from "./support.js";

/**
 * WHO ORGANIZES A MAILBOX, AS ITS OPENED ROW SAYS IT: one sentence for each standing, and one remedy at most, on the
 * hosted service and on a person's own server. A press here gives a mailbox away or takes it from another install, so
 * the row must never say the wrong holder nor offer the wrong press.
 */
type Word = keyof typeof M;
const settle = (): Promise<void> => act(async () => {});
const say = (key: Word, values: Record<string, string> = {}): string =>
  Object.entries(values).reduce((s, [k, v]) => s.replace(`{${k}}`, v), M[key] as string);
const text = (): string => document.body.textContent ?? "";
const press = (key: Word): HTMLElement | null => screen.queryByRole("button", { name: M[key] as string });

const DAY = 24 * 60;
/** An instant that many minutes before the pane's clock. */
const before = (minutes: number): string => new Date(NOW - minutes * 60_000).toISOString();

const LAPTOP = { kind: "local", name: "Studio laptop", since: before(6 * DAY) };
const reader = (over: Partial<MailboxRow> = {}): Partial<MailboxRow> => ({
  organizerRole: "reader",
  organizedBy: LAPTOP,
  organizerState: "held",
  organizerReleasedAt: null,
  ...over,
});
const OURS_LEFT = reader({
  organizedBy: { ...LAPTOP, kind: "cloud", name: null },
  organizedByThisInstall: true,
});

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date", "setInterval", "clearInterval", "setTimeout", "clearTimeout"] });
  vi.setSystemTime(NOW);
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

async function opened(
  over: Partial<MailboxRow>,
  service: "managed" | "self" = "managed",
  script: Parameters<typeof fakePane>[0] = {},
) {
  const pane = fakePane({
    list: [ok([row("mbx-a", A, over)])],
    allowance: [ok({ emailVerified: true, access: null })],
    ...script,
  });
  drawPane(pane.wire, { opened: "mbx-a", service });
  await settle();
  return pane;
}

/** Every press that changes who organizes a mailbox: a row offers the one named, and none of the others. */
const REMEDIES = ["releaseClaim", "organizerCheck", "organizeHere", "stopOrganizingHandBack"] as const;

const STANDINGS: readonly [
  what: string,
  over: Partial<MailboxRow>,
  managed: Word,
  self: Word,
  remedy: (typeof REMEDIES)[number] | null,
][] = [
  [
    "a claim of its own left behind",
    OURS_LEFT,
    "stateClaimLeftBehind",
    "stateClaimLeftBehindServer",
    "releaseClaim",
  ],
  [
    "another install that still checks in",
    reader(),
    "standDown_organized_elsewhere_local",
    "standDown_organized_elsewhere_local",
    "organizerCheck",
  ],
  [
    "another install that went quiet",
    reader({ organizerState: "stopped" }),
    "standDownLapsed",
    "standDownLapsed",
    "organizerCheck",
  ],
  [
    "another hosted service's claim",
    { ...OURS_LEFT, organizedByThisInstall: false },
    "standDown_organized_elsewhere_cloud",
    "standDownClaimedByServer",
    "organizerCheck",
  ],
  [
    "a stop on its way",
    { releaseRequestedAt: before(1) },
    "stopOrganizingPending",
    "stopOrganizingPending",
    null,
  ],
  [
    "a stop another install refused",
    { releaseRequestedAt: before(1), releaseRefusal: "sibling_lapse" },
    "stopOrganizingSiblingLapseCloud",
    "stopOrganizingSiblingLapseServer",
    null,
  ],
  [
    "a pause by the account",
    reader({ organizedBy: null, organizerParkedAt: before(DAY) }),
    "stateParked",
    "stateParked",
    null,
  ],
];

describe("one sentence and one remedy for each standing", () => {
  it.each(STANDINGS)("%s", async (_what, over, managed, self, remedy) => {
    for (const [service, sentence] of [
      ["managed", managed],
      ["self", self],
    ] as const) {
      await opened(over, service);
      expect(text(), service).toContain(M[sentence]);
      if (service === "self") expect(text(), "a person's own server is called Cloud").not.toContain("Cloud");
      const offered = REMEDIES.filter((key) =>
        press(key === "organizerCheck" && service === "self" ? "organizerCheckServer" : key),
      );
      expect(offered, service).toEqual(remedy === null ? [] : [remedy]);
      cleanup();
    }
  });

  it("a reader that never agreed to be organized is offered no release, however its claim stands", async () => {
    for (const service of ["managed", "self"] as const) {
      await opened({ ...OURS_LEFT, organizeConsentedAt: null }, service);
      expect(press("releaseClaim"), service).toBeNull();
      expect(text(), service).not.toContain(M.stateClaimLeftBehind);
      expect(text(), service).not.toContain(M.stateClaimLeftBehindServer);
      cleanup();
    }
  });

  it("a mailbox handed back says the day, and is taken again with one press and no check", async () => {
    const over = reader({ organizedBy: null, organizerReleasedAt: before(2 * DAY) });
    const pane = await opened(over, "managed", { organizeHere: [ok({ outcome: "authorized" })] });
    expect(text()).toMatch(/You stopped organizing this here on [^.]*14[^.]*\./);
    expect(REMEDIES.filter(press)).toEqual(["organizeHere"]);
    fireEvent.click(press("organizeHere")!);
    await settle();
    expect(pane.writes()).toEqual([{ verb: "organizeHere", args: ["mbx-a", {}] }]);
    expect(pane.of("organizer"), "nobody holds it, so nobody is asked").toEqual([]);
    expect(text()).toContain(M.organizerQueued);
  });

  it("a claim left behind is given up by the stop, never by a take-over", async () => {
    const pane = await opened(OURS_LEFT, "managed", { stopOrganizing: [ok({ outcome: "requested" })] });
    fireEvent.click(press("releaseClaim")!);
    expect(pane.writes()).toEqual([]);
    fireEvent.click(press("releaseClaimConfirm")!);
    await settle();
    expect(pane.writes()).toEqual([{ verb: "stopOrganizing", args: ["mbx-a"] }]);
  });
});

describe("what the check before a take-over promises", () => {
  const found = (active: boolean): OrganizerPeek => ({
    state: active ? "held" : "stopped",
    unreadable: 0,
    holders: [{ kind: "local", displayName: "Studio laptop", heartbeatAt: before(2 * DAY), active }],
  });
  it.each([
    ["a holder that still checks in is stopped", true, "organizerEffect", "organizerEffectServer"],
    [
      "a holder that went quiet is promised nothing",
      false,
      "organizerEffectLapsed",
      "organizerEffectLapsedServer",
    ],
  ] as const)("%s", async (_what, active, managed, self) => {
    for (const [service, effect] of [
      ["managed", managed],
      ["self", self],
    ] as const) {
      // The row's stored word is the other one: the sentence follows the fresh read.
      await opened(reader({ organizerState: active ? "stopped" : "held" }), service, {
        organizer: [ok(found(active))],
      });
      fireEvent.click(press(service === "self" ? "organizerCheckServer" : "organizerCheck")!);
      await settle();
      expect(text()).toContain(M[effect]);
      if (service === "self") expect(text()).not.toContain("Cloud");
      cleanup();
    }
  });
});

describe("the newest answer stands", () => {
  it("reads sent before a stop change nothing once the stop has answered, whichever arrives last", async () => {
    const later = <T,>() => {
      let answer!: (value: T) => void;
      return {
        read: new Promise<T>((resolve) => (answer = resolve)),
        answer: (value: T) => act(async () => answer(value)),
      };
    };
    type Read = NonNullable<NonNullable<Parameters<typeof fakePane>[0]>["list"]>[number] extends infer L
      ? Awaited<L>
      : never;
    const [first, second, after] = [later<Read>(), later<Read>(), later<Read>()];
    await opened({}, "managed", {
      list: [ok([row("mbx-a", A)]), first.read, second.read, after.read],
      stopOrganizing: [ok({ outcome: "requested" })],
    });
    await act(async () => void (await vi.advanceTimersByTimeAsync(2 * TICK_MS)));
    fireEvent.click(press("handBack")!);
    fireEvent.click(press("stopOrganizingConfirm")!);
    await settle();
    expect(text()).toContain(M.stopOrganizingQueuedCloud);

    await second.answer({
      ok: false,
      refusal: refusal("unavailable", {}, 503, "The service is down for a moment."),
    });
    expect(text()).toContain(M.stopOrganizingQueuedCloud);
    expect(text()).not.toContain("The service is down for a moment.");

    await after.answer(ok([row("mbx-a", A, { releaseRequestedAt: before(0) })]));
    await first.answer(ok([row("mbx-a", A)]));
    expect(text(), "a read from before the stop restored the row").toContain(M.stopOrganizingPending);
  });
});

describe("what a row says about its own mail server", () => {
  it.each([
    ["ECONNREFUSED", "err_connect"],
    ["MAILBOX_HOST_REFUSED", "err_host_refused"],
    ["MAILBOX_PORT_REFUSED", "err_port_refused"],
    ["MAILBOX_PLAINTEXT_REFUSED", "err_plaintext_refused"],
    ["MAILBOX_CREDENTIAL_UNREADABLE", "err_credential_unreadable"],
    ["MAILBOX_CREDENTIAL_FOREIGN_HOST", "err_credential_foreign_host"],
  ] as const)("%s", async (errorDetail, key) => {
    await opened({ status: "error", errorCode: "connect", errorDetail });
    expect(text()).toContain(M[key]);
  });

  it("mail that stopped for a reason this app does not know is said to have stopped, never to be up to date", async () => {
    await opened({ syncBlockedSince: before(120), syncBlockedReason: null });
    expect(text()).toContain(WORDS.sync.blockedUnknown);
    expect(text()).not.toContain(M.upToDate);
  });

  it("a mailbox that never synced is not up to date, and Sync now can be pressed again, taken or refused", async () => {
    const down = {
      ok: false as const,
      refusal: refusal("unavailable", {}, 503, "The service is down for a moment."),
    };
    const fresh = row("mbx-a", A, { lastSyncAt: null });
    const pane = await opened({}, "managed", {
      list: [1, 2, 3, 4].map(() => ok([fresh])),
      resync: [ok(null), down, ok(null)],
    });
    expect(text()).toContain("No mail yet — added");
    expect(text()).not.toContain(M.upToDate);
    for (const said of [M.syncNow, "The service is down for a moment.", M.syncNow]) {
      fireEvent.click(press("syncNow")!);
      await settle();
      expect(text()).toContain(said);
    }
    expect(pane.of("resync")).toHaveLength(3);
  });

  it("says how many messages were set aside, and nothing at zero or from a server that does not say", async () => {
    const said: (string | undefined)[] = [];
    for (const over of [{ setAside: 1 }, { setAside: 3 }, { setAside: 0 }, {}]) {
      await opened(over);
      said.push(/[^.]*set aside\./.exec(text())?.[0].match(/(One|\d+) messages?/)?.[0]);
      cleanup();
    }
    expect(said).toEqual(["One message", "3 messages", undefined, undefined]);
  });
});
