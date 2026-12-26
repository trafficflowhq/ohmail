// @vitest-environment jsdom
import { act, cleanup, render } from "@testing-library/react";
import { afterEach, expect, it } from "vitest";
import { sightOf, useHoursScroller } from "../../src/calendar/grid/index.js";

afterEach(cleanup);

it("draws again as the hours scroll only when an event goes out of sight or comes back", () => {
  const blocks = [{ from: 540, to: 600 }] as unknown as Parameters<typeof sightOf>[0][number]["blocks"];
  const drawn: (number | null)[] = [];
  function Hours() {
    const hours = useHoursScroller({
      hours: { from: 0, to: 1440 },
      hourDefault: 60,
      fixedHourHeight: true,
      room: "one",
      spanKey: "day",
      openId: null,
      openTop: () => null,
      sight: (view) => sightOf([{ blocks }], view, 15),
    });
    drawn.push(hours.inView && Math.round(hours.inView.from));
    return <div data-testid="hours" ref={hours.ref} onScroll={hours.onScroll} />;
  }
  const el = render(<Hours />).getByTestId("hours");
  Object.defineProperty(el, "clientHeight", { value: 480 });
  const to = (top: number) =>
    act(() => {
      el.scrollTop = top;
      el.dispatchEvent(new Event("scroll", { bubbles: true }));
    });
  // The event ends at ten: until the view begins there, it stays in sight.
  for (let top = 100; top < 600; top += 20) to(top);
  expect(drawn).toEqual([null, 100]);
  to(600);
  to(620);
  expect(drawn).toEqual([null, 100, 600]);
  to(580);
  expect(drawn).toEqual([null, 100, 600, 580]);
});

it("shows an event again that was moved while its hour was out of sight", () => {
  let blocks = [{ from: 540, to: 600 }] as unknown as Parameters<typeof sightOf>[0][number]["blocks"];
  const drawn: (number | null)[] = [];
  function Hours() {
    const hours = useHoursScroller({
      hours: { from: 0, to: 1440 },
      hourDefault: 60,
      fixedHourHeight: true,
      room: "one",
      spanKey: "day",
      openId: null,
      openTop: () => null,
      sight: (view) => sightOf([{ blocks }], view, 15),
    });
    drawn.push(hours.inView && Math.round(hours.inView.from));
    return <div data-testid="hours" ref={hours.ref} onScroll={hours.onScroll} />;
  }
  const drawnPage = render(<Hours />);
  const el = drawnPage.getByTestId("hours");
  Object.defineProperty(el, "clientHeight", { value: 480 });
  const to = (top: number) =>
    act(() => {
      el.scrollTop = top;
      el.dispatchEvent(new Event("scroll", { bubbles: true }));
    });
  to(300);
  // In sight at nine; moved to three in the morning it stands above the view.
  blocks = [{ from: 180, to: 240 }] as unknown as typeof blocks;
  drawnPage.rerender(<Hours />);
  drawn.length = 0;
  // Scrolled back up to it: one event in sight again, as many as before it was moved.
  to(100);
  expect(drawn).toEqual([100]);
});

it("brings what is earlier and what is later into view clear of the line that names them", () => {
  let show!: ReturnType<typeof useHoursScroller>["show"];
  function Hours() {
    const hours = useHoursScroller({
      hours: { from: 0, to: 1440 },
      hourDefault: 28,
      fixedHourHeight: true,
      edgePx: 34,
      room: "one",
      spanKey: "day",
      openId: null,
      openTop: () => null,
    });
    show = hours.show;
    return <div data-testid="hours" ref={hours.ref} onScroll={hours.onScroll} />;
  }
  const el = render(<Hours />).getByTestId("hours");
  Object.defineProperty(el, "clientHeight", { value: 400 });
  act(() => show(600, "below"));
  // The hour that begins at 600 stands whole above the line at the foot.
  expect(600 + 28 - el.scrollTop).toBeLessThanOrEqual(400 - 34);
  act(() => show(100, "above"));
  expect(100 - el.scrollTop).toBeGreaterThanOrEqual(34);
});
