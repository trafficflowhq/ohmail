import type { ComponentPropsWithoutRef, CSSProperties, MouseEvent } from "react";
import { pressPicks, rowButtonKey, wasAimedAt } from "./row-clicks.js";
import { useDescriptionWords } from "../../base/DescriptionWords.js";
import { Icon } from "../../icons/Icon.js";
import type { RowProps } from "./Row.js";

const stop = (event: { stopPropagation(): void }) => event.stopPropagation();

/** One press, one row: the second half of a double click lies on the row that moved up, which nobody pressed. */
const once = (event: { stopPropagation(): void; detail: number }, press: (() => void) | undefined) => {
  stop(event);
  if (event.detail < 2) press?.();
};

/**
 * THE VERBS OVER THE SUBJECT'S END COME WITH THE POINTER, so a quick click on the subject finds one of them under it.
 * That click meant the letter: a verb acts once the pointer has been on the row long enough to have seen it.
 */
const aimed = (
  event: MouseEvent<HTMLElement>,
  press: () => void,
  { onOpen, selection }: Pick<RowProps, "onOpen" | "selection">,
) => {
  /* The row's own press may be a pick: while picking, or with a key held that picks. Such a key never means a verb. */
  const pick = pressPicks(event, selection) ? () => selection!.onPress(event.shiftKey) : undefined;
  const row = pick ?? onOpen;
  const held = pick && !selection!.active;
  once(event, held || (row && !wasAimedAt(event)) ? row : press);
};

/** The name and what the press covers. The tip is drawn for the eye and said to every reader: as a description and as hidden words. */
function VerbButton({
  label,
  tip,
  children,
  ...attrs
}: { label: string; tip?: string } & ComponentPropsWithoutRef<"button">) {
  const { attrs: said, words } = useDescriptionWords(tip && tip !== label ? tip : undefined);
  return (
    <button
      type="button"
      className="oh-control oh-row-verb"
      aria-label={label}
      data-tip={tip ?? label}
      onKeyDown={rowButtonKey}
      {...attrs}
      {...said}
    >
      {children}
      {words}
    </button>
  );
}

/** The row's verbs, beside it: the quick one, and its own button, which travels with a pulled row. */
export function RowVerbs({
  quick,
  quicks,
  quickAtHead,
  places,
  turn,
  own,
  when,
  whenExpanded,
  onWhen,
  onOpen,
  selection,
  listing,
  travel,
  tab,
}: Pick<
  RowProps,
  | "listing"
  | "quick"
  | "quicks"
  | "quickAtHead"
  | "places"
  | "turn"
  | "own"
  | "when"
  | "whenExpanded"
  | "onWhen"
  | "onOpen"
  | "selection"
> & { travel?: CSSProperties; tab?: number }) {
  const verbs = [...(quick ? [quick] : []), ...(quicks ?? [])];
  /* Two rows of one list offer the same verbs; the letter's own name tells them apart for every reader. */
  const { attrs: said, words } = useDescriptionWords(verbs.length ? listing?.name : undefined);
  const atEnd = !own && Boolean(places?.length || turn);
  const overSender = !own && !atEnd && Boolean(onWhen);
  return (
    <>
      {verbs.length || places?.length || turn ? (
        <span
          className="oh-row-quick"
          data-head={quickAtHead || overSender ? "" : undefined}
          data-end={atEnd ? "" : undefined}
          data-time={overSender && onWhen && !whenExpanded ? when : undefined}
        >
          {atEnd ? null : <span className="oh-row-quick-fade" aria-hidden="true" />}
          {places?.length ? (
            <span className="oh-row-filing">
              {places.map((verb) => (
                <VerbButton
                  key={verb.id}
                  label={verb.label}
                  tip={verb.tip}
                  tabIndex={tab}
                  data-place-verb=""
                  data-hot={verb.hot ? "" : undefined}
                  data-shortcut-hint={verb.keyHint}
                  onClick={(event) =>
                    atEnd ? aimed(event, verb.onPress, { onOpen, selection }) : once(event, verb.onPress)
                  }
                >
                  <Icon name={verb.icon} size={16} />
                </VerbButton>
              ))}
            </span>
          ) : null}
          {verbs.map((verb) => (
            <button
              key={verb.label}
              type="button"
              className="oh-control oh-row-verb"
              tabIndex={tab}
              onClick={(event) => once(event, verb.onPress)}
              onKeyDown={rowButtonKey}
              {...said}
            >
              <Icon name={verb.icon} size={16} />
              <span>{verb.label}</span>
            </button>
          ))}
          {words}
          {atEnd && turn ? (
            <VerbButton
              label={turn.label}
              tip={turn.tip}
              tabIndex={tab}
              data-turn={turn.icon}
              onClick={(event) => aimed(event, turn.onPress, { onOpen, selection })}
            >
              <Icon key={turn.icon} name={turn.icon} size={16} />
            </VerbButton>
          ) : null}
          {own ? <OwnRoom own={own} /> : null}
        </span>
      ) : null}
      {own ? (
        <button
          type="button"
          className="oh-control oh-row-verb"
          data-own=""
          tabIndex={tab}
          style={travel}
          onClick={(event) => (stop(event), own.onPress?.())}
          onKeyDown={rowButtonKey}
        >
          {own.icon ? <Icon name={own.icon} size={16} /> : null}
          <span>{own.label}</span>
        </button>
      ) : null}
    </>
  );
}

/** The room the row keeps for its own button, which stands beside it over this room: the same box, unseen. */
export function OwnRoom({ own }: { own: NonNullable<RowProps["own"]> }) {
  return (
    <span className="oh-row-verb" data-own="" data-room="" aria-hidden="true">
      {own.icon ? <Icon name={own.icon} size={16} /> : null}
      <span data-label={own.label} />
    </span>
  );
}
