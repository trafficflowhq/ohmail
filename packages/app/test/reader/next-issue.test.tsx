/** @vitest-environment jsdom */
import { act, cleanup, renderHook } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ListMeetingContext, type ListMeeting, type ListVisit } from "@ohmail/app-logic/reading";
import type { StreamModel } from "@ohmail/app-logic/streams";
import type { EngineMessage } from "@ohmail/wire";
import { FrameContext, type FrameInner } from "../../src/frame/commands.js";
import { TextProvider } from "../../src/text/index.js";
import { StreamState } from "../../src/stream/StreamAbove.js";
import { NONE } from "../../src/host/index.js";
import { usePlaceMenu } from "../../src/reader/actions/PlaceMenu.js";
import screenerEn from "../../messages/screener.en.json" with { type: "json" };
const used = vi.hoisted(() => ({ last: "" }));
vi.mock("../../src/reader/contact/route-sender.js", () => {
  const stub = (how: string) => (_l: unknown, _d: unknown, step: { advance(): void }) => {
    used.last = how;
    step.advance();
  };
  return {
    ROUTE_PLACES: [],
    SPAM_KEY: "x",
    useSenderRoute: () => ({
      can: () => true,
      placeOf: () => "ohbox",
      lies: () => "ohmail/News",
      word: (dest: string) => dest,
      bringThere: stub("bringThere"),
      route: stub("route"),
    }),
  };
});
const letter = (id: string, from: string): EngineMessage =>
  ({ id, from: { address: from } }) as unknown as EngineMessage;
const first = letter("first", "issue@one.example.test");
const second = letter("second", "issue@one.example.test");
function meeting(step: () => void, openId: string): ListMeeting {
  const visit: ListVisit = {
    openId,
    unread: false,
    wiring: {} as ListVisit["wiring"],
    readSet: [],
    act: () => {},
    step: {
      up: { disabled: true, run: () => {}, label: "" },
      down: { disabled: false, run: step, label: "" },
    },
  };
  return { visit, blank: null };
}
function draw(ids: EngineMessage[], list: ListMeeting | null = null) {
  const opened = vi.fn();
  const modelOpen = vi.fn();
  const model = { items: ids, scroller: document.body, open: modelOpen } as unknown as StreamModel;
  const frame = {
    api: {
      host: { features: { reader: NONE }, device: { address: { read: () => "#place" } } },
      commands: { open: opened },
    },
  } as unknown as FrameInner;
  const view = renderHook(() => usePlaceMenu(ids[0], () => {}, false), {
    wrapper: ({ children }) => (
      <FrameContext.Provider value={frame}>
        <TextProvider locale="en" messages={screenerEn} timeZone="UTC">
          <StreamState model={model}>
            <ListMeetingContext.Provider value={list}>{children}</ListMeetingContext.Provider>
          </StreamState>
        </TextProvider>
      </FrameContext.Provider>
    ),
  });
  return { view, opened, modelOpen };
}
afterEach(cleanup);
describe("filing one letter of a sender", () => {
  it("files the open letter and opens the next letter of the same sender", () => {
    const rows = [first, second, letter("third", "issue@two.example.test")];
    const { view, opened, modelOpen } = draw(rows);
    act(() => view.result.current!.menu.choose("ohbox"));
    expect(used.last, "the checked place files by itself").toBe("bringThere");
    expect(modelOpen.mock.calls).toEqual([["second"]]);
    expect(opened, "no fallback close while a letter of the sender follows").not.toHaveBeenCalled();
    rows.length = 2;
    act(() => view.result.current!.menu.choose("ohbox"));
    expect(modelOpen.mock.calls).toEqual([["second"], ["second"]]);
  });
  it("a change of the sender's rule still walks past the sender", () => {
    const { view, modelOpen } = draw([first, second, letter("third", "issue@two.example.test")]);
    act(() => view.result.current!.menu.choose("receipts"));
    expect(used.last, "another place routes the sender").toBe("route");
    expect(modelOpen.mock.calls).toEqual([["third"]]);
  });
  it("gives the list's own step the walk of a single letter", () => {
    const step = vi.fn();
    const { view, modelOpen } = draw([first, second], meeting(step, "first"));
    act(() => view.result.current!.menu.choose("ohbox"));
    expect(step, "the list walks the single letter itself").toHaveBeenCalledTimes(1);
    expect(modelOpen, "the stream's walk is not taken").not.toHaveBeenCalled();
  });
});
