/** @vitest-environment jsdom */
import { cleanup, render, type RenderResult } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { PullContext, type PullBinding } from "@ohmail/app-logic/session/pull-new-mail";
import frameEn from "../../messages/frame.en.json" with { type: "json" };
import { FrameContext, type FrameInner } from "../../src/frame/commands.js";
import { useGroundPull } from "../../src/touch/ground-pull.js";
import { ListTouch } from "../../src/touch/ListTouch.js";
import { TextProvider } from "../../src/text/index.js";
import { FRAME_WORDS } from "../support/frame-words.js";

/*
 * ON A TABLET OR A NARROW COMPUTER, after Pull new mail from the list's menu the hidden status alone speaks: it
 * announces the wait, then the arrivals. The visible notice stands while the check runs and has no live region.
 */

afterEach(cleanup);

interface WorldPlan {
  pointer: "coarse" | "fine";
  device: "desktop" | "fold" | "phone";
  columns: 1 | 2;
}

function Inner() {
  const ground = useGroundPull();
  return (
    <ListTouch scroller={{ current: null }} pull={ground}>
      <span>the list</span>
    </ListTouch>
  );
}

function world(plan: WorldPlan, binding: PullBinding) {
  return (
    <PullContext.Provider value={binding}>
      <FrameContext.Provider value={{ api: { plan } } as unknown as FrameInner}>
        <TextProvider locale="en" messages={{ ...FRAME_WORDS.en, sync: frameEn.sync }} timeZone="UTC">
          <Inner />
        </TextProvider>
      </FrameContext.Provider>
    </PullContext.Provider>
  );
}

function pulling(plan: WorldPlan) {
  const pull = vi.fn();
  const view: RenderResult = render(world(plan, { available: true, pulling: true, pull }));
  return { ...view, pull };
}

const statuses = (container: HTMLElement) => container.querySelectorAll('[role="status"]');
const notice = (container: HTMLElement) => container.querySelector(".tc-pull-notice");

describe("the list's arrival news on a tablet and a narrow computer", () => {
  it.each([
    ["a tablet", { pointer: "coarse", device: "fold", columns: 2 }],
    ["a narrow computer", { pointer: "fine", device: "phone", columns: 1 }],
  ] as const)("%s hears the pull and the arrivals from one status", (_name, plan) => {
    const view = pulling(plan);
    expect(statuses(view.container)).toHaveLength(1);
    const standing = statuses(view.container)[0];
    const bar = notice(view.container);
    expect(bar).not.toBeNull();
    expect(bar?.hasAttribute("aria-live")).toBe(false);

    view.rerender(world(plan, { available: true, pulling: false, pull: view.pull, arrived: 2 }));
    expect(statuses(view.container)).toHaveLength(1);
    expect(statuses(view.container)[0]).toBe(standing);
    expect(standing.textContent).toBe("2 new messages");
    expect(notice(view.container)).toBeNull();
  });

  it("leaves a wide desktop list quiet", () => {
    const view = pulling({ pointer: "fine", device: "desktop", columns: 2 });
    expect(statuses(view.container)).toHaveLength(0);
    expect(notice(view.container)).toBeNull();
    view.rerender(
      world(
        { pointer: "fine", device: "desktop", columns: 2 },
        {
          available: true,
          pulling: false,
          pull: view.pull,
          arrived: 2,
        },
      ),
    );
    expect(statuses(view.container)).toHaveLength(0);
    expect(notice(view.container)).toBeNull();
  });
});
