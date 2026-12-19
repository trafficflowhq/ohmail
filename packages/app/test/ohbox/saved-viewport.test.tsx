/** @vitest-environment jsdom */
import { expect, it } from "vitest";
import { acceptsSavedOhbox, refreshSavedDates } from "../../src/ohbox/SavedOhbox.js";
import { displayTime } from "@ohmail/app-logic/text/format";

const savedAt = new Date(2026, 8, 1, 11).getTime();
const row = { id: "one", who: "Jun", subject: "Plans", preview: "Saturday", when: "11:00", at: savedAt };
const group = { label: "New", rows: [row] };
const saved = { savedAt, groups: [group], anchor: { id: "one", offset: 0 } };

it("limits the entire saved viewport and rejects invalid optional fields", () => {
  expect(acceptsSavedOhbox(saved)).toBe(true);
  expect(acceptsSavedOhbox({ ...saved, groups: [group, { ...group, rows: Array(40).fill(row) }] })).toBe(
    false,
  );
  for (const change of [{ at: NaN }, { address: 4 }, { unread: "true" }, { offset: Infinity }]) {
    expect(acceptsSavedOhbox({ ...saved, groups: [{ ...group, rows: [{ ...row, ...change }] }] })).toBe(
      false,
    );
  }
});

it("uses the live stamp after midnight", () => {
  const now = new Date(2026, 8, 2, 9);
  expect(refreshSavedDates(saved, now).groups[0].rows[0].when).toBe(
    displayTime({ date: new Date(savedAt).toISOString() }, now),
  );
});

it("holds the visible chips, both people, attachment, conversation marks and full heading", async () => {
  const { createElement: h } = await import("react");
  const { renderToStaticMarkup } = await import("react-dom/server");
  const { SavedOhboxList } = await import("../../src/ohbox/SavedOhbox.js");
  const decorated = {
    ...row,
    address: "example",
    file: "Attached",
    people: [
      { name: "Jun", address: "example" },
      { name: "Mia", address: "second" },
    ],
    mailbox: { label: "Studio", title: "Studio mail" },
    senderCheck: { label: "Check", title: "Check sender" },
    tag: { name: "Workshop", hue: 110 },
    squares: ["seen", "unseen"] as const,
    squaresLabel: "Two",
  };
  const view = { ...saved, groups: [{ label: "New", hot: true, count: "51", rows: [decorated] }] };
  const el = document.createElement("div");
  el.innerHTML = renderToStaticMarkup(
    h(SavedOhboxList, {
      title: "Ohbox",
      saved: view,
      startup: {
        mirror: true,
        launch: { saved: view, pressed: null },
        save: () => {},
      },
    }),
  );
  expect(el.querySelector(".oh-groupheading-count")?.textContent).toBe("51");
  expect(el.querySelector(".oh-groupheading .oh-dot")?.getAttribute("data-kind")).toBe("hot");
  for (const label of ["Check", "Studio", "Workshop", "Attached", "Two"])
    expect(el.innerHTML).toContain(label);
  expect(el.querySelectorAll(".oh-avatar")).toHaveLength(2);
  expect(acceptsSavedOhbox(view)).toBe(true);
  for (const invalid of [
    { squares: ["other"] },
    { people: [{}] },
    { tag: { name: "Test", hue: NaN } },
    { mailbox: 5 },
  ]) {
    expect(
      acceptsSavedOhbox({ ...view, groups: [{ label: "New", rows: [{ ...decorated, ...invalid }] }] }),
    ).toBe(false);
  }
});

it("retains the way back to the top only for a deeply scrolled mirror viewport", async () => {
  const { takeSavedOhbox } = await import("../../src/ohbox/SavedOhbox.js");
  const scroller = document.createElement("div");
  scroller.innerHTML = '<div class="oh-rows"><div class="oh-row" data-id="first"></div></div>';
  Object.defineProperty(scroller, "clientHeight", { value: 600 });
  const node = scroller.querySelector(".oh-row")!;
  node.getBoundingClientRect = () => new DOMRect(0, 0, 360, 72);
  scroller.scrollTop = 301;
  const far = takeSavedOhbox(scroller, () => savedAt);
  expect(far?.jumpBack).toBe(true);
  expect(far?.top).toBe(301);
  expect(acceptsSavedOhbox({ ...far, jumpBack: 1 })).toBe(false);
  expect(takeSavedOhbox(scroller)?.jumpBack).toBeUndefined();
  scroller.scrollTop = 299;
  expect(takeSavedOhbox(scroller, () => savedAt)?.jumpBack).toBeUndefined();
});

it("keeps a press across a pane remount and cancels it on departure", async () => {
  const { render } = await import("@testing-library/react/pure");
  const { createElement: h, useContext } = await import("react");
  const { EngineContext } = await import("@ohmail/app-logic/engine/context");
  const { MirrorViewport, OhboxStartupContext } = await import("../../src/ohbox/SavedOhbox.js");
  const { useHandoff } = await import("../../src/ohbox/handoff.js");
  const launch = { saved, pressed: "one" };
  const startup = { mirror: true as const, launch, save() {} };
  const source = { current: () => startup, subscribe: () => () => {}, stop() {} };
  const model = {
    surface: "skeleton",
    picked: new Set(),
    listInput: { settled: false },
    navRows: [],
    listScrollerRef: { current: null },
  };
  function Pane() {
    const held = useHandoff(useContext(OhboxStartupContext)!, model as never, false);
    return held.held?.anchor.id ?? null;
  }
  const shell = (key: string | null) =>
    h(EngineContext.Provider, {
      value: { engine: { localCopyRead: () => false }, sync: { failures: 0 } } as never,
      children: h(MirrorViewport, { source, children: key ? h(Pane, { key }) : null }),
    });
  const view = render(shell("opening"));
  try {
    view.rerender(shell("mail"));
    await Promise.resolve();
    expect(launch.pressed).toBe("one");
    expect(launch.saved).toBe(saved);
    view.rerender(shell(null));
    await Promise.resolve();
    expect(launch.pressed).toBeNull();
    expect(launch.saved).toBeNull();
  } finally {
    view.unmount();
  }
});

it("replays a held press once from the local read even when the first published model already says settled", async () => {
  const { render } = await import("@testing-library/react/pure");
  const { createElement: h, useContext } = await import("react");
  const { EngineContext } = await import("@ohmail/app-logic/engine/context");
  const { MirrorViewport, OhboxStartupContext } = await import("../../src/ohbox/SavedOhbox.js");
  const { useHandoff } = await import("../../src/ohbox/handoff.js");
  const launch = { saved: { ...saved, atTop: true as const }, pressed: "one" };
  const startup = { mirror: true as const, launch, save() {} };
  const source = { current: () => startup, subscribe: () => () => {}, stop() {} };
  const opened: string[] = [];
  function Pane() {
    const model = {
      surface: "content",
      picked: new Set(),
      listInput: { settled: true },
      navRows: [{ members: [row], openTarget: row }],
      listScrollerRef: { current: document.createElement("div") },
      pressRow(target: { openTarget: { id: string } }, immediate?: true) {
        if (immediate) opened.push(target.openTarget.id);
      },
    };
    useHandoff(useContext(OhboxStartupContext)!, model as never, false);
    return null;
  }
  const shell = (read: boolean) =>
    h(EngineContext.Provider, {
      value: { engine: { localCopyRead: () => read }, sync: { failures: 0 } } as never,
      children: h(MirrorViewport, { source, children: h(Pane) }),
    });
  const view = render(shell(false));
  try {
    expect(launch.pressed).toBe("one");
    expect(opened).toEqual([]);
    view.rerender(shell(true));
    view.rerender(shell(true));
    expect(opened).toEqual(["one"]);
    expect(launch.pressed).toBeNull();
  } finally {
    view.unmount();
  }
});
