/** @vitest-environment jsdom */
/**
 * TYPING LEAVES THE ADDRESS ALONE. While the person types, the field and the results follow each key and the
 * address is not touched: the question reaches it once the typing pauses, written with replace (the pause itself
 * is the settle in link.ts). A key pressed while the address is on its way stays in the field; a new address
 * from outside wins at once.
 */
import { act, cleanup, renderHook } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { useSearchLive } from "../../src/search/live.js";

type Open = (hit: unknown, words: Record<string, string>) => void;
const world = vi.hoisted(() => ({ openMatches: false as boolean | undefined, open: undefined as unknown }));

vi.mock("../../src/engine/context.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../src/engine/context.js")>()),
  useEngine: () => ({ read: () => ({ stampOf: () => 1 }), messageIsGone: () => false }),
  useDemoMode: () => false,
  useDerivedVersion: () => 1,
  atStamp: (_s: number, value: unknown) => value,
}));
vi.mock("../../src/reading/presented-mirror.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../src/reading/presented-mirror.js")>()),
  usePresented: () => ({ get: () => undefined }),
}));
vi.mock("../../src/consent/partition.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../src/consent/partition.js")>()),
  usePartition: () => ({ consentView: null, ownAddresses: [] }),
}));
vi.mock("../../src/consent/consent-row.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../src/consent/consent-row.js")>()),
  useConsent: () => ({ foldersEnabled: false }),
}));
vi.mock("../../src/mail-state/mail-state-binding.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../src/mail-state/mail-state-binding.js")>()),
  useMailState: () => ({ mailboxes: [] }),
}));
vi.mock("../../src/session/day-clock.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../src/session/day-clock.js")>()),
  useDayClock: () => new Date("2026-08-01T09:00:00.000Z"),
}));
vi.mock("../../src/keys/zone-nav.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../src/keys/zone-nav.js")>()),
  useZoneNav: () => {},
}));
vi.mock("../../src/search/live-open.js", async (importOriginal) => {
  const { useSearchOpen } = await importOriginal<typeof import("../../src/search/live-open.js")>();
  return {
    useSearchOpen: (...args: Parameters<typeof useSearchOpen>) => (world.open = useSearchOpen(...args)),
  };
});

/* The list's store and keys, stood in for as the reload test does; the answer of an open result is standable. */
vi.mock("../../src/search/slots.js", () => ({
  useResultSlots: () => ({
    length: 0,
    offset: 0,
    storeLength: 0,
    found: 0,
    hitAt: () => null,
    result: null,
    openMatches: world.openMatches,
    paint: { shown: [], shownExact: [] },
    store: {
      walker: { atEnd: () => true, atBound: () => true },
      rev: 0,
      ready: { totalExact: true },
      passState: "answered",
      available: true,
      retry: () => {},
      question: 0,
      askedText: { current: null },
    },
  }),
}));
vi.mock("../../src/search/store-pass.js", () => ({ useStoreWindow: () => ({ win: {}, want: () => {} }) }));
vi.mock("../../src/search/keys.js", () => ({ useSearchKeys: () => {} }));

type Live = Parameters<typeof useSearchLive>;
const t = (key: string) => key;

/** One mounted search: the frame's go is a spy, and the route only changes when a test says it arrives. */
function mount(words: Record<string, string>, open: string | null = null) {
  vi.useFakeTimers();
  const go = vi.fn();
  const own = {
    holds: { held: new Set<string>(), places: new Map<string, string>() },
    rememberedQuery: { current: "" },
    zone: "UTC",
    tagsEnabled: false,
    searchBy: "words",
    t,
    shortcuts: t,
    boxRef: { current: null },
    scrollerRef: { current: null },
    junkWire: false,
    exit: () => {},
  } as unknown as Live[1];
  const frame = (routeWords: Record<string, string>, routeOpen: string | null) =>
    ({
      route: { place: "search", sub: null, open: routeOpen, words: routeWords },
      plan: { columns: 1 },
      scope: false,
      commands: { go, open: vi.fn() },
    }) as unknown as Live[0];
  const view = renderHook(({ routeWords, routeOpen }) => useSearchLive(frame(routeWords, routeOpen), own), {
    initialProps: { routeWords: words, routeOpen: open },
  });
  return {
    go,
    /** The field's value, as the seat's input reads it. */
    field: () => view.result.current.model.query,
    type: (text: string) => act(() => view.result.current.model.type(text)),
    /** A new route arriving from the frame, with words the shell has settled on. */
    arrive: (routeWords: Record<string, string>, routeOpen: string | null = null) =>
      act(() => view.rerender({ routeWords, routeOpen })),
    settle: () => act(() => vi.advanceTimersByTime(1000)),
    unmount: () => {
      view.unmount();
      vi.useRealTimers();
    },
  };
}

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  world.openMatches = false;
});

describe("typing leaves the address alone", () => {
  it("writes the address once a second of quiet, with replace, and not with each key", () => {
    const seat = mount({ q: "invoice" });
    for (const typed of ["invoice ", "invoice j", "invoice ju", "invoice jun", "invoice june"]) {
      seat.type(typed);
      expect(seat.field()).toBe(typed);
      expect(seat.go).not.toHaveBeenCalled();
    }
    seat.settle();
    expect(seat.go).toHaveBeenCalledTimes(1);
    const [route, options] = seat.go.mock.calls[0] as [
      { words: Record<string, string> },
      { replace: boolean },
    ];
    expect(route.words.q).toBe("invoice june");
    expect(options.replace).toBe(true);
    seat.unmount();
  });

  it("keeps a key pressed while the address is on its way, and the address follows a second later", () => {
    const seat = mount({ q: "invoice" });
    seat.type("invoice ju");
    seat.settle();
    expect(seat.go).toHaveBeenCalledTimes(1);
    // The route has not come back yet: a key now stays in the field.
    seat.type("invoice jun");
    expect(seat.field()).toBe("invoice jun");
    seat.arrive({ q: "invoice ju" });
    expect(seat.field()).toBe("invoice jun");
    expect(seat.go).toHaveBeenCalledTimes(1);
    seat.settle();
    expect(seat.go).toHaveBeenCalledTimes(2);
    const [route] = seat.go.mock.calls[1] as [{ words: Record<string, string> }];
    expect(route.words.q).toBe("invoice jun");
    seat.unmount();
  });

  it("lets a new address from outside win over what was typed", () => {
    const seat = mount({ q: "invoice" });
    seat.type("invoice ju");
    expect(seat.field()).toBe("invoice ju");
    seat.arrive({ q: "receipt" });
    expect(seat.field()).toBe("receipt");
    seat.unmount();
  });

  it("closes an open result with the same call a keypress made before", () => {
    const seat = mount({ q: "invoice" }, "one");
    world.openMatches = false;
    seat.type("invoice j");
    expect(seat.go).toHaveBeenCalledTimes(1);
    const [route, options] = seat.go.mock.calls[0] as [
      { open: string | null },
      { replace: boolean; history?: string },
    ];
    expect(route.open).toBe(null);
    expect(options.replace).toBe(true);
    expect(options.history).toBe("dismiss-preview");
    seat.unmount();
  });

  it("leaves the address plain a second after the field is emptied", () => {
    const seat = mount({ q: "invoice" });
    seat.type("");
    expect(seat.go).not.toHaveBeenCalled();
    seat.settle();
    expect(seat.go).toHaveBeenCalledTimes(1);
    const [route] = seat.go.mock.calls[0] as [{ words: Record<string, string> }];
    expect(Object.values(route.words).every((value) => value === "")).toBe(true);
    expect(seat.field()).toBe("");
    seat.unmount();
  });

  it("keeps the newer of two searches written one after the other", () => {
    const seat = mount({ q: "invoice" });
    for (const typed of ["März", "April"]) {
      seat.type(typed);
      seat.settle();
    }
    expect(seat.go).toHaveBeenCalledTimes(2);
    seat.arrive({ q: "März" });
    expect(seat.field()).toBe("April");
    seat.arrive({ q: "April" });
    expect(seat.field()).toBe("April");
    seat.settle();
    expect(seat.go).toHaveBeenCalledTimes(2);
    seat.unmount();
  });

  it("follows Back to words it once wrote itself", () => {
    const seat = mount({ q: "invoice" });
    seat.type("März");
    seat.settle();
    seat.arrive({ q: "März" });
    seat.arrive({ q: "April" });
    expect(seat.field()).toBe("April");
    seat.arrive({ q: "März" });
    expect(seat.field()).toBe("März");
    seat.unmount();
  });

  it.each([[{ q: "Mai", files: "1" }], [{}]])(
    "writes nothing into an address nobody typed over: %o",
    (words) => {
      const seat = mount({ q: "invoice" });
      seat.type("April");
      seat.arrive(words as Record<string, string>);
      seat.settle();
      seat.settle();
      expect(seat.go).not.toHaveBeenCalled();
      seat.type("Maie");
      seat.settle();
      expect(seat.go).toHaveBeenCalledTimes(1);
      seat.unmount();
    },
  );

  it("keeps a key when the same address is handed down again, and still writes it", () => {
    const seat = mount({ q: "invoice" });
    seat.type("invoice j");
    seat.arrive({ q: "invoice" });
    expect(seat.field()).toBe("invoice j");
    seat.settle();
    expect(seat.go).toHaveBeenCalledTimes(1);
    seat.unmount();
  });

  it("takes an address that differs from its own write in a filter alone as a new one", () => {
    const seat = mount({ q: "invoice" });
    seat.type("April");
    seat.settle();
    seat.type("Aprilx");
    seat.arrive({ q: "April", files: "1" });
    expect(seat.field()).toBe("April");
    seat.settle();
    expect(seat.go).toHaveBeenCalledTimes(1);
    seat.unmount();
  });

  it("keeps a key pressed while a result opens", () => {
    const seat = mount({ q: "invoice" });
    seat.type("April");
    act(() => (world.open as Open)({ message: { id: "letter" } }, { q: "April" }));
    expect(seat.go).toHaveBeenCalledTimes(2);
    seat.type("Aprilx");
    seat.arrive({ q: "April" }, "letter");
    expect(seat.field()).toBe("Aprilx");
    seat.unmount();
  });

  it("counts the writes before the one that came back as answered", () => {
    const seat = mount({ q: "invoice" });
    for (const typed of ["April", "Aprils"]) {
      seat.type(typed);
      seat.settle();
    }
    seat.arrive({ q: "Aprils" });
    seat.type("Aprilsx");
    seat.arrive({ q: "April" });
    expect(seat.field()).toBe("April");
    seat.unmount();
  });
});
