import { useLayoutEffect, useRef, type ReactNode } from "react";
import { Button } from "../../base/index.js";
import type { IconName } from "../../icons/Icon.js";
import "./rail.css";

export interface RailProps {
  /** The landmark's name. Omitted for a passive rail made of startup shapes. */
  label?: string;
  /** The way between the two products, where both are there. It stands first. */
  switcher?: ReactNode;
  /**
   * The way to write: a second button at the head, under the switch; it never scrolls away with the places.
   * `shortcut` is its key in `aria-keyshortcuts`' own spelling ("c"), said to a screen reader on the button.
   * `icon` is its sign where the head's one act is not writing (a console's Find); left out, the pen.
   */
  write?: { label: string; icon?: IconName; keyHint?: string; shortcut?: string; onPress?: () => void };
  /** The places, a group after a group, in the app's order. */
  groups: readonly ReactNode[];
  /** What stays on screen while the places scroll: the foot. */
  foot?: ReactNode;
  /** The phone drawer scrolls its foot with the places. */
  drawer?: boolean;
  /** The keys are in the rail: the face that rings the column with the keyboard draws its ring. */
  focused?: boolean;
  /** Which edge hides more before the rail has measured itself. Afterwards it says so by its own scroll. */
  clip?: "top" | "bottom" | "both";
}

type Clip = RailProps["clip"];

/* The places fade at the edge that hides more. */
function clipOf(scroll: HTMLElement): Clip {
  const { scrollHeight, clientHeight, scrollTop } = scroll;
  if (scrollHeight <= clientHeight + 1) return undefined;
  if (scrollTop + clientHeight >= scrollHeight - 1) return "top";
  return scrollTop <= 0 ? "bottom" : "both";
}

/** Every place in the app's order, the way to write, and the account. */
export function Rail({ label, switcher, write, groups, foot, drawer, focused, clip }: RailProps) {
  const scroll = useRef<HTMLDivElement>(null);
  const drawerFoot = drawer ? foot : null;
  const watchedGroups = typeof ResizeObserver === "function" ? groups.length : groups;

  useLayoutEffect(() => {
    const el = scroll.current;
    if (!el) return;
    const say = () => {
      const now = clipOf(el);
      if (now === el.dataset.clip) return;
      if (now) el.dataset.clip = now;
      else delete el.dataset.clip;
    };
    el.addEventListener("scroll", say, { passive: true });
    // Observe the contents too. Opening a group changes the scroll height without resizing the rail.
    const watch = typeof ResizeObserver === "function" ? new ResizeObserver(say) : null;
    if (watch) {
      watch.observe(el);
      for (const child of el.children) watch.observe(child);
    } else {
      say();
    }
    return () => {
      el.removeEventListener("scroll", say);
      watch?.disconnect();
    };
  }, [watchedGroups, drawerFoot, clip]);

  const Surface = label === undefined ? "div" : "nav";
  return (
    <Surface
      className="oh-rail"
      aria-label={label}
      data-focused={focused ? "" : undefined}
      data-drawer={drawer ? "" : undefined}
      data-switcher={switcher ? "" : undefined}
    >
      {switcher}
      {write ? (
        <div className="oh-rail-write">
          <Button
            kind="two"
            icon={write.icon ?? "write"}
            keyHint={write.keyHint}
            shortcut={write.shortcut}
            onPress={write.onPress}
          >
            {write.label}
          </Button>
        </div>
      ) : null}
      {/* Its faded edges are a mask, which cuts a menu drawn inside: the menus of its places stand over the window. */}
      <div
        ref={scroll}
        className="oh-rail-scroll"
        data-clip={clip}
        data-menus-leave=""
        inert={label === undefined || undefined}
      >
        {groups.map((group, index) => (
          <div key={index} className="oh-rail-group">
            {group}
          </div>
        ))}
        {drawerFoot}
      </div>
      {drawer ? null : foot}
    </Surface>
  );
}
