import { useLayoutEffect, useRef, type CSSProperties, type ReactNode } from "react";
import { useDescriptionWords } from "../../base/DescriptionWords.js";
import { Icon, type IconName } from "../../icons/Icon.js";

/** The verb a swipe lands on. */
export interface RowSwipeVerb {
  label: string;
  icon: IconName;
  press?(): void;
}

/**
 * A row under a finger reveals the verb in the direction of the swipe. The list's own layer listens for the
 * finger and says how far it has pulled this row; the row draws that, and takes no pointer for itself.
 */
export interface RowSwipe {
  /** What a swipe to the right lands on, and one to the left. A side left out does not move. */
  tray?: {
    label: string;
    choices: readonly {
      label: string;
      icon: IconName;
      suggested?: boolean;
      description?: string;
      press(at: HTMLElement): void;
    }[];
    threshold: number;
    open: boolean;
    show(): void;
    close(): void;
  };
  right?: RowSwipeVerb;
  left?: RowSwipeVerb;
  /** How far the finger has pulled the row, in the page's px, to the right or (negative) to the left; 0 at rest. */
  pulled: number;
}

/* Where a swipe's verb fires, in the finger's travel: from there the verb behind the row is drawn armed. The
   list's layer lets go at the same travel. */
const FIRE = 76;
const LIMIT = 112;

/* The row travels with the finger, and with resistance past the point where the verb fires. The one place a
   pull is eased: what hands `pulled` hands the finger's own travel. */
function travel(dx: number): number {
  const far = Math.abs(dx);
  const eased = far <= FIRE ? far : FIRE + (Math.min(far, 260) - FIRE) * 0.2;
  return Math.max(-LIMIT, Math.min(LIMIT, eased * Math.sign(dx)));
}

interface Swiping {
  /** The verb on the ground behind the row, while it is pulled. */
  back: ReactNode;
  moving: boolean;
  style: CSSProperties | undefined;
}

type Tray = NonNullable<RowSwipe["tray"]>;

/** One choice of the tray. A description that only repeats the word is not a description, so it is left out. */
function TrayChoice({ tray, choice }: { tray: Tray; choice: Tray["choices"][number] }) {
  const { attrs: said, words } = useDescriptionWords(
    choice.description !== choice.label ? choice.description : undefined,
  );
  return (
    <button
      type="button"
      className="oh-row-tray-button"
      data-suggested={choice.suggested ? "" : undefined}
      disabled={!tray.open}
      onClick={(event) => {
        const row = event.currentTarget.closest("[data-swipe-slot]")?.querySelector<HTMLElement>("[data-id]");
        tray.close();
        if (row) choice.press(row);
      }}
      {...said}
    >
      <Icon name={choice.icon} size={20} />
      {choice.label}
      {words}
    </button>
  );
}

/** What a pulled row draws: its place while it is pulled, and the verb behind it. */
export function rowSwipe(swipe: RowSwipe | undefined): Swiping {
  const dx = swipe?.pulled ?? 0;
  const tray = swipe?.tray;
  if (tray && (tray.open || dx >= tray.threshold)) {
    return {
      moving: true,
      style: { transform: "translateX(min(304px, 92%))" },
      back: (
        <div className="oh-row-tray" role="group" aria-label={tray.label} data-swipe-tray="">
          {tray.choices.map((choice) => (
            <TrayChoice key={choice.label} tray={tray} choice={choice} />
          ))}
        </div>
      ),
    };
  }
  const side = dx > 0 ? "right" : "left";
  const verb = dx === 0 ? undefined : swipe?.[side];

  const back = verb ? (
    <div
      className="oh-row-back"
      aria-hidden="true"
      data-side={side}
      data-armed={Math.abs(dx) >= FIRE ? "" : undefined}
    >
      <Icon name={verb.icon} size={20} />
      <span className="oh-row-back-word">{verb.label}</span>
    </div>
  ) : null;

  return {
    back,
    moving: Boolean(verb),
    style: verb ? { transform: `translateX(${travel(dx)}px)`, transition: "none" } : undefined,
  };
}

export function SwipeActions({ swipe, places }: { swipe: RowSwipe; places?: boolean }) {
  // A keyboard click (detail 0) opens the tray under the button the keys just left; carry the slot to the
  // next commit so the first choice can take the focus. A finger never saves a slot.
  const picked = useRef<HTMLElement | null>(null);
  // The trigger button, and the slot whose first choice really took the focus; when the tray closes again
  // the remounted trigger gets the focus back, but only if it is the same slot and nothing holds the focus.
  const trigger = useRef<HTMLButtonElement | null>(null);
  // The letter is kept too: the slot element can be reused for another letter.
  const handed = useRef<{ slot: HTMLElement; id: string | null } | null>(null);
  useLayoutEffect(() => {
    const pickedSlot = picked.current;
    picked.current = null;
    // One place reads which letter a slot holds, for taking the focus and giving it back.
    const readLetter = (slot: HTMLElement): string | null =>
      slot.querySelector<HTMLElement>("[data-id]")?.getAttribute("data-id") ?? null;
    if (swipe.tray?.open) {
      if (!pickedSlot) return;
      const first = pickedSlot.querySelector<HTMLElement>("[data-swipe-tray] button:not(:disabled)");
      first?.focus({ preventScroll: true });
      if (first && document.activeElement === first)
        handed.current = { slot: pickedSlot, id: readLetter(pickedSlot) };
      return;
    }
    const saved = handed.current;
    handed.current = null;
    const button = trigger.current;
    if (!saved || !button || document.activeElement !== document.body) return;
    const own = button.closest<HTMLElement>("[data-swipe-slot]");
    if (saved.slot.isConnected && own === saved.slot && readLetter(own) === saved.id) {
      button.focus({ preventScroll: true });
    }
  });
  // A split button already exposes the right swipe and its menu to the keyboard.
  if (!swipe.tray || swipe.tray.open || (places && !swipe.left?.press)) return null;
  return (
    <div className="oh-row-swipe-actions">
      {!places && swipe.right?.press && (
        <button type="button" onClick={swipe.right.press}>
          {swipe.right.label}
        </button>
      )}
      {!places && (
        <button
          type="button"
          ref={trigger}
          onClick={(event) => {
            picked.current =
              event.detail === 0 ? event.currentTarget.closest<HTMLElement>("[data-swipe-slot]") : null;
            swipe.tray?.show();
          }}
        >
          {swipe.tray.label}
        </button>
      )}
      {swipe.left?.press && (
        <button type="button" onClick={swipe.left.press}>
          {swipe.left.label}
        </button>
      )}
    </div>
  );
}

/** A letter preview exposes row gestures on its heading so its body can scroll sideways. */
export function SwipeHeading({ id, swipe, children }: { id: string; swipe?: RowSwipe; children: ReactNode }) {
  if (!swipe?.tray) return <>{children}</>;
  const surface = rowSwipe(swipe);
  return (
    <div className="oh-swipe-heading" data-swipe-slot="" data-swipe-right={swipe.right ? "" : undefined}>
      <SwipeActions swipe={swipe} />
      {surface.back}
      <div
        data-id={id}
        className="oh-swipe-heading-paper"
        style={surface.style}
        onClickCapture={(event) => {
          if (swipe.tray?.open) {
            event.preventDefault();
            event.stopPropagation();
            swipe.tray.close();
          }
        }}
      >
        {children}
      </div>
    </div>
  );
}
