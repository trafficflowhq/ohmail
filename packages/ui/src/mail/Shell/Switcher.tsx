import {
  useId,
  useLayoutEffect,
  useRef,
  type CSSProperties,
  type KeyboardEvent,
  type MouseEvent,
} from "react";
import { KeyHint } from "../../base/index.js";
import { preventRepeatedEnter } from "../../base/Overlays/composing-key.js";
import { contextTrigger } from "../../base/Overlays/menu-place.js";
import { design } from "../../base/tokens.js";
import { cssRect, type CssRect } from "../../base/ui-zoom.js";
import { Icon } from "../../icons/Icon.js";
import { animate } from "../../motion/motion.js";
import { RailEntry } from "./RailEntry.js";
import "./switcher.css";

export type SwitcherProduct = "mail" | "cal";

export interface SwitcherSide {
  preload?: () => void;
  /** The product's wordmark without its dot: "ohmail". */
  word: string;
  /** The side's name, and what its hint says. */
  label: string;
  title?: string;
  description?: string;
  /** The keys that go there, drawn where key hints are shown. */
  keyHint?: string;
  /** Something on that side waits for you. Only the round button shows it. */
  wants?: boolean;
  /** The other app is not on this device: its side stands quieter, in the ring of what can be added. */
  absent?: boolean;
}

export interface SwitcherProps {
  /** `pair`: one capsule of two halves. `round`: one round button that shows where it leads. */
  kind: "pair" | "round" | "entry";
  /** The pair's name: "Mail or Calendar". */
  label: string;
  /** The product you are in. */
  current: SwitcherProduct;
  /** The previously mounted product, where its rail was replaced. */
  from?: SwitcherProduct;
  mail: SwitcherSide;
  cal: SwitcherSide;
  /** Key hints are switched on: each half shows its keys. */
  keysShown?: boolean;
  /** The round button stands in an upright rail of icons. */
  onRail?: boolean;
  onSwitch?: (to: SwitcherProduct) => void;
  onWindowMenu?: (
    to: SwitcherProduct,
    event: MouseEvent<HTMLButtonElement> | KeyboardEvent<HTMLButtonElement>,
  ) => void;
}

function wordmarkName({ word, label }: SwitcherSide) {
  return word === label ? word : `${word} · ${label}`;
}

const SIGN = { mail: "mail", cal: "calendar" } as const;

/* The four properties each product's dot is set in, by name: paper light and dark, mono light and dark. */
const DOT = {
  mail: {
    pl: "--oh-switcher-mail-pl",
    pd: "--oh-switcher-mail-pd",
    ol: "--oh-switcher-mail-ol",
    od: "--oh-switcher-mail-od",
  },
  cal: {
    pl: "--oh-switcher-cal-pl",
    pd: "--oh-switcher-cal-pd",
    ol: "--oh-switcher-cal-ol",
    od: "--oh-switcher-cal-od",
  },
} as const;

/* Each product's dot wears that product's own colour, whichever product is open: the four values the
   tokens hold for it, one of which the stylesheet picks by the document's face and scheme. Mono
   has one accent, the theme's own, so both dots wear it there. */
function dotColours(): CSSProperties {
  const out: Record<string, string> = {};
  const own = design.accents[design.productAccent.mail].mono;
  for (const product of ["mail", "cal"] as const) {
    const accent = design.accents[design.productAccent[product]];
    out[DOT[product].pl] = accent.paper.light.hot;
    out[DOT[product].pd] = accent.paper.dark.hot;
    out[DOT[product].ol] = own.light.hot;
    out[DOT[product].od] = own.dark.hot;
  }
  return out as CSSProperties;
}
const COLOURS = dotColours();

function sideEvents(
  to: SwitcherProduct,
  onSwitch: SwitcherProps["onSwitch"],
  onWindowMenu: SwitcherProps["onWindowMenu"],
) {
  return {
    onClick: (event: MouseEvent<HTMLButtonElement>) => {
      if (onWindowMenu && (event.ctrlKey || event.metaKey)) onWindowMenu(to, event);
      else onSwitch?.(to);
    },
    onContextMenu: onWindowMenu && ((event: MouseEvent<HTMLButtonElement>) => onWindowMenu(to, event)),
    onKeyDown: (event: KeyboardEvent<HTMLButtonElement>) => {
      preventRepeatedEnter(event);
      if (event.defaultPrevented || !onWindowMenu) return;
      contextTrigger(() => onWindowMenu(to, event)).onKeyDown(event);
    },
    "data-window-product": onWindowMenu ? to : undefined,
  };
}

function useSwitcherKnob(current: SwitcherProduct, from: SwitcherProps["from"]) {
  const knob = useRef<HTMLElement>(null);
  const stood = useRef<CssRect | null>(null);

  /* The ink half is one element: it slides to the side you go to. */
  useLayoutEffect(() => {
    const el = knob.current;
    const now = el ? cssRect(el) : null;
    const was = stood.current;
    stood.current = now;
    if (!el || !now) return;
    if (was === null && from && from !== current) {
      const offset = current === "cal" ? "-" : "";
      animate(el, "knob", {
        ease: "--e-knob",
        keyframes: [{ transform: `translateX(${offset}100%)` }, { transform: "none" }],
      });
      return;
    }
    if (!was || now.width === 0 || (was.left === now.left && was.width === now.width)) return;
    const previous = `translateX(${was.left - now.left}px) scaleX(${was.width / now.width})`;
    animate(el, "knob", { ease: "--e-knob", keyframes: [{ transform: previous }, { transform: "none" }] });
  }, [current, from]);

  return knob;
}

/** Mail or Calendar: the way between the two products, in the same place in both. */
export function Switcher({
  kind,
  label,
  current,
  from,
  mail,
  cal,
  keysShown,
  onRail,
  onSwitch,
  onWindowMenu,
}: SwitcherProps) {
  const knob = useSwitcherKnob(current, from);
  const descriptionId = useId();

  if (kind !== "pair") {
    const to: SwitcherProduct = current === "mail" ? "cal" : "mail";
    const side = to === "mail" ? mail : cal;
    const waiting = side.wants ? <i className="oh-switcher-wants" data-product={to} aria-hidden /> : null;
    if (kind === "entry")
      return (
        <div
          onPointerEnter={side.preload}
          onFocus={side.preload}
          className="oh-switcher-entry"
          data-product={to}
          style={COLOURS}
        >
          <RailEntry
            kind="place"
            icon={SIGN[to]}
            wordmark
            label={wordmarkName(side)}
            status={waiting ? { mark: waiting, description: side.description } : undefined}
            onPress={onSwitch && (() => onSwitch(to))}
          >
            {side.word}
          </RailEntry>
        </div>
      );
    return (
      <button
        type="button"
        className="oh-switcher-round"
        data-rail={onRail ? "" : undefined}
        data-absent={side.absent ? "" : undefined}
        aria-label={side.label}
        aria-describedby={side.description ? descriptionId : undefined}
        aria-description={side.description || side.title === side.label ? undefined : side.title}
        data-tip={side.title}
        style={COLOURS}
        onPointerEnter={side.preload}
        onFocus={side.preload}
        {...sideEvents(to, onSwitch, onWindowMenu)}
      >
        <Icon name={SIGN[to]} size={20} />
        {waiting}
        {side.description ? (
          <span id={descriptionId} hidden>
            {side.description}
          </span>
        ) : null}
      </button>
    );
  }
  return (
    <div
      className="oh-switcher"
      role="group"
      aria-label={label}
      data-current={current}
      data-keys={keysShown ? "" : undefined}
      style={COLOURS}
    >
      <i ref={knob} className="oh-switcher-knob" aria-hidden="true" />
      {(["mail", "cal"] as const).map((product) => {
        const side = product === "mail" ? mail : cal;
        return (
          <button
            key={product}
            type="button"
            className="oh-switcher-half"
            aria-current={current === product ? "true" : undefined}
            aria-label={wordmarkName(side)}
            aria-description={side.title && side.title !== wordmarkName(side) ? side.title : undefined}
            data-tip={side.title}
            data-absent={side.absent ? "" : undefined}
            onPointerEnter={side.preload}
            onFocus={side.preload}
            {...sideEvents(product, onSwitch, onWindowMenu)}
          >
            <span className="oh-switcher-sign">
              <Icon name={SIGN[product]} size={18} />
            </span>
            <span className="oh-switcher-word">
              {side.word}
              <i className="oh-switcher-dot" data-product={product} />
            </span>
            {side.keyHint && keysShown ? (
              <span className="oh-switcher-key">
                <KeyHint shown unsaid>
                  {side.keyHint}
                </KeyHint>
              </span>
            ) : null}
          </button>
        );
      })}
    </div>
  );
}
