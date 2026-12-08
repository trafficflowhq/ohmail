/** @vitest-environment jsdom */
/**
 * THE ROOT OPENS ONE OF TWO PAGES. A session the shell holds opens the shared views; the welcome, the list of servers,
 * a connect in flight and a refusal all open the door's page (`app/door.tsx`), never another screen; the launch
 * instant draws the page's ground and nothing else; a connect that upgrades the phone's store keeps its own screen.
 */
import { createElement as h } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { mount } from "./_rendered-dom";

const scene = vi.hoisted(() => ({ conn: null as unknown, drawn: [] as string[] }));

vi.mock("react-native", async () => ({ ...(await import("./_rendered-dom")).rnDom }));
vi.mock("expo-router", () => ({ Redirect: ({ href }: { href: string }) => (scene.drawn.push(href), null) }));
vi.mock("../src/net/connection", () => ({ useConnection: () => scene.conn }));
vi.mock("../src/ui/Skeleton", () => ({ BootShell: () => (scene.drawn.push("the upgrade's own screen"), null) }));
vi.mock("../src/ui/ErrorBoundary", () => ({ SurfaceBoundary: ({ children }: { children: unknown }) => children }));

import Root from "../app/index";
import type { ConnectionState } from "../src/net/connection";
import { refuse } from "../src/refusal";

afterEach(() => {
  scene.conn = null;
  scene.drawn.splice(0);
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
  it("opens the door's page for the welcome, the list of servers, a connect in flight and a refusal", () => {
    expect({
      nothingPaired: reached({ k: "idle" }, 0),
      paired: reached({ k: "idle" }, 1),
      refused: reached({ k: "refused", reason: refuse("pairEnded") }, 1),
      connecting: reached({ k: "connecting", origin: "https://mail.example.test" }, 1),
    }).toEqual({ nothingPaired: "/door", paired: "/door", refused: "/door", connecting: "/door" });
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
