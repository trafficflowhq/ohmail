/** @vitest-environment jsdom */
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { Frame } from "../../src/frame/Frame.js";
import { NONE, type AwayWire } from "../../src/host/index.js";
import { AwaySettings, awayFeedOver } from "../../src/settings/away/index.js";
import { SAVE_WAIT_MS } from "../../src/settings/away/notice.js";
import { PANE_IDS, type SettingsPanes } from "../../src/settings/contract.js";
import { paneOf } from "../../src/settings/facts.js";
import { settingsPlace } from "../../src/settings/place.js";
import { TextProvider, type Messages } from "../../src/text/index.js";
import { fakeHost, NO_ENGINE } from "../support/fake-host.js";
import { fakeAddress } from "../support/fake-window.js";
import { FRAME_WORDS } from "../support/frame-words.js";
import { ACTING_WORDS, said } from "./acting/words.js";

/**
 * WHAT THE AWAY FORM BELIEVES. Its answers can come late, out of order, from a server one release older, or never. The
 * newest word counts, and a change on its way to the install that organizes is asked after until it is answered.
 */
type Row = Awaited<ReturnType<AwayWire["state"]>>;
type Echo = Awaited<ReturnType<AwayWire["save"]>>;
const OFF: Row = {
  enabled: false,
  body: "Back Monday",
  startsAt: null,
  endsAt: null,
  audience: "screened_in",
  throttle: "per_day",
  piles: ["INBOX"],
  updatedAt: "2026-11-10T08:00:00.000Z",
};
const ON: Row = { ...OFF, enabled: true };
const MOVED = "2026-11-16T09:01:00.000Z";
const ASKED = { state: "asked", holder: null, refusal: null } as const;
const REFUSED = { state: "refused", holder: "the laptop", refusal: "other" } as const;
const WAITS = { ...OFF, change: ASKED, asked: ON } as Row;
const POLL = 20_000;
const away = (key: string) => said("en", "away", key);
const seen = (words: string) => (document.body.textContent ?? "").includes(words);
const on = () => screen.getByRole("switch", { name: away("title") }).getAttribute("aria-checked") === "true";
const field = () => screen.getByRole<HTMLTextAreaElement>("textbox", { name: away("bodyLabel") });

/** A server whose every read waits until the case answers it, in any order. */
function server() {
  const reads: ((row: Row) => Promise<void>)[] = [];
  const saves: (Echo | Error)[] = [];
  const wire: AwayWire = {
    state: () =>
      new Promise<Row>((resolve) => {
        reads.push((row) =>
          act(async () => {
            resolve(row);
          }),
        );
      }),
    save: async () => {
      const echo = saves.shift()!;
      if (echo instanceof Error) throw echo;
      return echo;
    },
  };
  return { reads, saves, wire };
}

const PANES = {
  ...Object.fromEntries(PANE_IDS.map((id) => [id, NONE])),
  away: paneOf("away", { Body: AwaySettings }),
} as unknown as SettingsPanes;

async function open(wire: AwayWire): Promise<void> {
  const { host } = fakeHost({
    engine: NO_ENGINE,
    service: "managed",
    scope: "owner",
    address: fakeAddress("#/settings/away"),
    places: {
      settings: {
        ...settingsPlace(PANES, () => ({ startAt: null, go: () => {} })),
        rail: { group: "more", icon: "settings", label: "title" },
      },
    },
    wires: { away: wire },
  });
  const words: Messages = { ...FRAME_WORDS.en, ...ACTING_WORDS.en };
  render(
    <TextProvider locale="en" messages={words} timeZone="UTC">
      <Frame host={{ ...host, capabilities: { ...host.capabilities, awayRunsOn: "service" } }} />
    </TextProvider>,
  );
  await act(async () => {});
}
const focus = () =>
  act(async () => {
    window.dispatchEvent(new Event("focus"));
  });
const wait = (ms: number) =>
  act(async () => {
    vi.advanceTimersByTime(ms);
  });
const press = (name: string) =>
  act(async () => {
    fireEvent.click(screen.getAllByRole("button", { name }).at(-1)!);
  });
const save = () => press(away("save"));
const flip = () =>
  act(async () => {
    fireEvent.click(screen.getByRole("switch", { name: away("title") }));
  });

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["setInterval", "clearInterval"] });
  Element.prototype.animate ??= () => ({ cancel() {} }) as unknown as Animation;
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

it("keeps the newer answer when an older read comes back after it", async () => {
  const { reads, wire } = server();
  await open(wire);
  await reads[0]!(WAITS);
  await wait(POLL);
  await focus();
  const applied = { ...ASKED, state: "applied" } as const;
  await reads[2]!({ ...ON, body: "Back Friday", change: applied, updatedAt: MOVED } as Row);
  await reads[1]!({
    ...OFF,
    body: "Back Tuesday",
    change: applied,
    updatedAt: "2026-11-16T09:00:30.000Z",
  } as Row);
  expect(field().value).toBe("Back Friday");
  expect(on()).toBe(true);
});

it("opens on what was saved meanwhile, not on the read that began before it", async () => {
  const { reads, saves, wire } = server();
  const feed = awayFeedOver(wire);
  await open(feed.wire);
  saves.push({ ...ON, body: "Back Friday", updatedAt: MOVED });
  await act(async () => {
    await feed.wire.save(ON);
  });
  await reads[0]!(OFF);
  expect(field().value).toBe("Back Friday");
  expect(on()).toBe(true);
  expect(feed.read()?.body).toBe("Back Friday");
});

it("asks after a change it first heard of when the window was looked at again", async () => {
  const { reads, wire } = server();
  await open(wire);
  await reads[0]!(OFF);
  await wait(POLL);
  expect(reads).toHaveLength(1);
  await focus();
  await reads[1]!(WAITS);
  expect(on()).toBe(true);
  expect(seen(away("asked"))).toBe(true);
  await wait(POLL);
  expect(reads).toHaveLength(3);
  await reads[2]!({ ...ON, change: { ...ASKED, state: "applied" }, updatedAt: MOVED } as Row);
  expect(seen(away("applied"))).toBe(true);
  await wait(POLL);
  expect(reads).toHaveLength(3);
});

it("hears the refusal from a server that does not repeat what was asked", async () => {
  const { reads, wire } = server();
  await open(wire);
  await reads[0]!({ ...OFF, change: ASKED } as Row);
  expect(seen(away("asked"))).toBe(true);
  await wait(POLL);
  await reads[1]!({ ...OFF, change: REFUSED } as Row);
  expect(seen(away("asked"))).toBe(false);
  expect(seen("the laptop")).toBe(true);
});

it("keeps asking after the first change when a second save could not be written", async () => {
  const { reads, saves, wire } = server();
  await open(wire);
  await reads[0]!(WAITS);
  await act(async () => {
    fireEvent.change(field(), { target: { value: "Later words" } });
  });
  expect(seen(away("unsavedWaiting"))).toBe(true);
  saves.push(new Error("no connection"));
  await save();
  expect(seen(away("failedStillOff"))).toBe(true);
  await wait(POLL);
  expect(reads).toHaveLength(2);
  await reads[1]!({ ...ON, change: { ...ASKED, state: "applied" }, updatedAt: MOVED } as Row);
  expect(seen(away("applied"))).toBe(true);
  expect(seen(away("on"))).toBe(true);
  expect(field().value).toBe("Later words");
});

it("takes a change that nobody answered back to words that are not saved", async () => {
  const { reads, wire } = server();
  await open(wire);
  await reads[0]!(WAITS);
  for (let n = 1; n <= 12; n++) {
    await wait(POLL);
    await reads[n]!(WAITS);
  }
  await wait(POLL);
  expect(reads).toHaveLength(13);
  await focus();
  await reads[13]!(OFF);
  expect(seen(away("asked"))).toBe(false);
  expect(seen(away("unsavedStillOff"))).toBe(true);
  expect(on()).toBe(true);
});

it("believes an older server that says applied and keeps showing its own row", async () => {
  const { reads, saves, wire } = server();
  await open(wire);
  await reads[0]!(OFF);
  await flip();
  saves.push({ ...OFF, change: ASKED, pending: true } as Echo);
  await save();
  await wait(POLL);
  await reads[1]!({ ...OFF, change: { ...ASKED, state: "applied" } } as Row);
  expect(seen(away("applied"))).toBe(true);
  expect(seen(away("changedElsewhere"))).toBe(false);
  expect(on()).toBe(true);
  expect(seen(away("on"))).toBe(true);
});

it("says a refusal that the answer to the save already carries", async () => {
  const { reads, saves, wire } = server();
  await open(wire);
  await reads[0]!(OFF);
  await flip();
  saves.push({ ...OFF, change: REFUSED, pending: true } as Echo);
  await save();
  expect(seen(away("asked"))).toBe(false);
  expect(seen("the laptop")).toBe(true);
  expect(on()).toBe(true);
  await wait(POLL);
  expect(reads).toHaveLength(1);
});

it("keeps what an older server applied, however often that server repeats its own row", async () => {
  const { reads, saves, wire } = server();
  await open(wire);
  await reads[0]!(OFF);
  await flip();
  saves.push({ ...OFF, change: ASKED, pending: true } as Echo);
  await save();
  const applied = { ...OFF, change: { ...ASKED, state: "applied" } } as Row;
  await wait(POLL);
  await reads[1]!(applied);
  await focus();
  await reads[2]!(applied);
  expect(on()).toBe(true);
  expect(seen(away("on"))).toBe(true);
  expect(seen(away("changedElsewhere"))).toBe(false);
});

it("still knows what an older server applied when the next words are saved, and when those are refused", async () => {
  const { reads, saves, wire } = server();
  await open(wire);
  await reads[0]!(OFF);
  await flip();
  saves.push({ ...OFF, change: ASKED, pending: true } as Echo);
  await save();
  await wait(POLL);
  await reads[1]!({ ...OFF, change: { ...ASKED, state: "applied" } } as Row);
  await act(async () => {
    fireEvent.change(field(), { target: { value: "Back Sunday" } });
  });
  saves.push({ ...OFF, change: ASKED, pending: true } as Echo);
  await save();
  expect(seen(away("asked"))).toBe(true);
  expect(seen(away("off"))).toBe(false);
  await wait(POLL);
  await reads[2]!({ ...OFF, change: REFUSED } as Row);
  expect(seen(away("unsavedStillOff"))).toBe(false);
  expect(seen(away("unsavedStillOn"))).toBe(true);
  expect(field().value).toBe("Back Sunday");
});

it("never shows words as applied whose own save failed", async () => {
  const { reads, saves, wire } = server();
  await open(wire);
  await reads[0]!({ ...OFF, change: ASKED } as Row);
  await act(async () => {
    fireEvent.change(field(), { target: { value: "Later words" } });
  });
  await flip();
  saves.push(new Error("no connection"));
  await save();
  await wait(POLL);
  await reads[1]!({ ...OFF, change: { ...ASKED, state: "applied" } } as Row);
  expect(seen(away("on"))).toBe(false);
  expect(seen(away("unsavedStillOff"))).toBe(true);
  expect(field().value).toBe("Later words");
});

it("stands on a save that was still under way when the form was opened again", async () => {
  const { reads, wire } = server();
  let done: (echo: Echo) => void = () => {};
  const feed = awayFeedOver({ ...wire, save: () => new Promise((resolve) => (done = resolve)) });
  await open(feed.wire);
  await reads[0]!(OFF);
  await flip();
  await save();
  cleanup();
  await open(feed.wire);
  expect(reads, "asked only after the save").toHaveLength(1);
  await act(async () => {
    done({ ...WAITS, pending: true } as Echo);
  });
  expect(reads).toHaveLength(2);
  await reads[1]!(WAITS);
  expect(on()).toBe(true);
  expect(seen(away("asked"))).toBe(true);
  await wait(POLL);
  expect(reads).toHaveLength(3);
});

it("opens again although a save never answers", async () => {
  vi.useRealTimers();
  vi.useFakeTimers({ toFake: ["setInterval", "clearInterval", "setTimeout", "clearTimeout"] });
  const { reads, wire } = server();
  const feed = awayFeedOver({ ...wire, save: () => new Promise(() => {}) });
  void feed.wire.save(ON);
  await open(feed.wire);
  expect(reads).toHaveLength(0);
  await wait(SAVE_WAIT_MS);
  await act(async () => {});
  expect(reads).toHaveLength(1);
  await reads[0]!(OFF);
  expect(field().value).toBe("Back Monday");
});

it("asks twelve times for one change, and not at all while the window is hidden", async () => {
  const { reads, wire } = server();
  await open(wire);
  await reads[0]!(WAITS);
  const hidden = vi.spyOn(document, "hidden", "get").mockReturnValue(true);
  await wait(3 * POLL);
  expect(reads).toHaveLength(1);
  hidden.mockRestore();
  for (let n = 1; n <= 12; n++) {
    await wait(POLL);
    // The responder in force moves meanwhile; what was asked stays the same.
    await reads[n]!({ ...WAITS, body: `Version ${n}` });
  }
  await wait(3 * POLL);
  expect(reads).toHaveLength(13);
});
