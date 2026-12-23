/** @vitest-environment jsdom */
/**
 * THE ROOT OPENS ONE OF TWO PAGES. A session the shell holds opens the shared views; the welcome, the list of servers
 * and a refusal open the door's page (`app/door.tsx`), never another screen; the launch instant and a connect in flight
 * stand on the page's ground, never on the list of servers; a connect that upgrades the store keeps its own screen.
 */
import { act, createElement as h } from "react";
import { design } from "@ohmail/tokens/design";
import { afterEach, describe, expect, it, vi } from "vitest";
import { mount, styleOf } from "./_rendered-dom";

const scene = vi.hoisted(() => ({ conn: null as unknown, drawn: [] as string[], pushed: [] as string[], scheme: "light" }));

vi.mock("react-native", async () => ({ ...(await import("./_rendered-dom")).rnDom, useColorScheme: () => scene.scheme }));
vi.mock("../src/ui/base", () => ({
  Txt: (p: { children?: unknown }) => h("span", null, p.children as never),
  Button: (p: { label: string; onPress: () => void }) => h("button", { onClick: p.onPress }, p.label),
}));
vi.mock("expo-router", () => ({ router: { push: (to: string) => void scene.pushed.push(to) }, Redirect: ({ href }: { href: string }) => (scene.drawn.push(href), null) }));
vi.mock("../src/net/connection", () => ({ useConnection: () => scene.conn }));
vi.mock("../src/ui/Skeleton", () => ({ BootShell: () => (scene.drawn.push("the upgrade's own screen"), null) }));
vi.mock("../src/ui/ErrorBoundary", () => ({ SurfaceBoundary: ({ children }: { children: unknown }) => children }));

import Root from "../app/index";
import type { ConnectionState } from "../src/net/connection";
import { refuse } from "../src/refusal";
import { Copy } from "../src/copy";
import { takeDoorAsk } from "../src/shell/door-at";
import { START_SLOW_MS } from "../src/shell/Start";

afterEach(() => {
  scene.conn = null;
  scene.drawn.splice(0);
  scene.pushed.splice(0);
  vi.useRealTimers();
  document.body.innerHTML = "";
});

const reached = (state: ConnectionState, paired: number): string | undefined => {
  scene.conn = { state, profiles: Array.from({ length: paired }, (_, i) => ({ id: `row-${i}` })) };
  scene.drawn.splice(0);
  const view = mount(h(Root));
  view.unmount();
  return scene.drawn.at(-1);
};

describe("the root as the app ships", () => {
  it("opens the door's page for the welcome, the list of servers and a refusal", () => {
    expect({
      nothingPaired: reached({ k: "idle" }, 0),
      paired: reached({ k: "idle" }, 1),
      refused: reached({ k: "refused", reason: refuse("pairEnded") }, 1),
      ended: reached({ k: "ended", reason: refuse("pairEnded") }, 1),
    }).toEqual({ nothingPaired: "/door", paired: "/door", refused: "/door", ended: "/door" });
  });

  it.each(["light", "dark"] as const)("opens a known account on the page's own %s ground, with no way to the servers until it takes long", (scheme) => {
    vi.useFakeTimers();
    scene.scheme = scheme;
    const paired = [{ id: "row-1" }];
    scene.conn = { state: { k: "starting" }, profiles: [] };
    const view = mount(h(Root));
    const ground = () => styleOf(view.el.querySelector("[data-rn]")!).backgroundColor;
    expect(ground()).toBe(design.faces.paper[scheme].ground);
    act(() => { vi.advanceTimersByTime(1_000); });
    scene.conn = { state: { k: "connecting", origin: "https://mail.example.test" }, profiles: paired };
    view.render(h(Root));
    expect(ground()).toBe(design.faces.paper[scheme].ground);
    expect(view.el.textContent).toBe("");
    expect(scene.drawn).toEqual([]);
    act(() => { vi.advanceTimersByTime(START_SLOW_MS); });
    expect(view.el.textContent).toContain(Copy.startSlow);
    act(() => view.el.querySelector("button")!.click());
    expect([scene.pushed, takeDoorAsk()]).toEqual([["/door"], "servers"]);
    scene.conn = { state: { k: "shell", session: {} }, profiles: paired };
    view.render(h(Root));
    expect(scene.drawn).toEqual(["/shell"]);
    view.unmount();
  });

  it("opens the shared views for a session the shell holds, and draws nothing worded at the launch instant", () => {
    expect(reached({ k: "shell", session: {} } as unknown as ConnectionState, 1)).toBe("/shell");
    expect(reached({ k: "starting" } as ConnectionState, 1)).toBeUndefined();
  });

  it("keeps the store upgrade's own screen while a connect upgrades this phone's store", () => {
    const migrating = { at: 0, done: 1, of: 3 } as unknown as NonNullable<Extract<ConnectionState, { k: "connecting" }>["migrating"]>;
    expect(reached({ k: "connecting", origin: "http://sidecar", migrating }, 1)).toBe("the upgrade's own screen");
  });
});
