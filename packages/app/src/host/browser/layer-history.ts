/**
 * THE BROWSER'S BACK AND WHAT LIES OVER THE PAGE. Every open layer stands on a history entry of its own, at the same
 * address, so Back leaves that entry and closes the layer, and only then the place. The entry is made while the
 * press that opened the layer still counts: a browser skips entries nobody's press made. A layer closed by hand
 * takes its entry away again.
 */
import type { HostAddress, LayerStack } from "../device.js";
import type { historyPosition } from "./history-position.js";
import { pageMarks } from "./page-marks.js";

/** A step through the history that brings no answer is over after this long: the address must never wait for it. */
const STEP_MS = 1000;

export function layerHistory(
  window: Window,
  position: ReturnType<typeof historyPosition>,
  /** The address is on a way of its own through the history: its arrival is awaited before an entry is made. */
  travelling: () => boolean,
) {
  const { history } = window;
  /** The entries standing for layers under the current one, and it. */
  const depth = (): number => {
    const at: unknown = history.state?.ohmailLayer;
    return typeof at === "number" ? at : 0;
  };
  let stack: LayerStack | null = null;
  let last = { depth: 0, address: "" };
  let stepping: ReturnType<typeof setTimeout> | null = null;
  let waiting: (() => void)[] = [];
  let due: ReturnType<typeof setTimeout> | null = null;

  const note = () => {
    last = { depth: depth(), address: window.location.hash };
  };

  function stepped() {
    if (stepping !== null) clearTimeout(stepping);
    stepping = null;
    const writes = waiting;
    waiting = [];
    note();
    for (const write of writes) write();
    settle();
  }

  /**
   * Goes `delta` entries from the page's own, past those of its layers. What writes the address meanwhile waits for
   * the arrival.
   */
  function travel(delta: number) {
    if (stepping !== null) return;
    if (stack !== null) stepping = setTimeout(stepped, STEP_MS);
    history.go(delta - depth());
  }

  /** One entry for each open layer: asked after the paint that opened or closed it, when a menu's next step stands. */
  function settle() {
    if (stack === null || stepping !== null || travelling()) return;
    const open = stack.open();
    if (depth() > open) return travel(open);
    while (depth() < open) {
      const previous = position.current();
      history.pushState({ ...pageMarks(window), ...history.state, ohmailLayer: depth() + 1 }, "");
      position.pushed(previous);
    }
    note();
  }

  function later() {
    due ??= setTimeout(() => {
      due = null;
      settle();
    }, 0);
  }

  function arrived() {
    if (stack === null) return;
    if (stepping !== null) {
      position.arrived();
      return stepped();
    }
    const here = depth();
    if (last.address === window.location.hash && here < last.depth) {
      position.arrived();
      stack.close(here);
    }
    note();
    later();
  }

  const stand: NonNullable<HostAddress["layers"]> = (next) => {
    stack = next;
    note();
    const unwatch = next.watch(later);
    window.addEventListener("popstate", arrived);
    later();
    return () => {
      unwatch();
      window.removeEventListener("popstate", arrived);
      if (due !== null) clearTimeout(due);
      due = null;
      stack = null;
      if (stepping !== null) stepped();
    };
  };

  return {
    stand,
    depth,
    travel,
    /**
     * Whether this write has to wait. An entry that stands for a layer is never rewritten: the page's own entry
     * under it is, once the layers' entries are left.
     */
    before(how: "push" | "replace", resume: () => void): boolean {
      if (stack === null) return false;
      if (stepping === null && (how === "push" || depth() === 0)) return false;
      waiting.push(resume);
      travel(0);
      return true;
    },
  };
}
