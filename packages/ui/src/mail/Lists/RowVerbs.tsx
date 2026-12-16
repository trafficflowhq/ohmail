import type { CSSProperties } from "react";
import { reserveActions } from "./row-room.js";
import { rowButtonKey } from "./row-clicks.js";
import { Icon } from "../../icons/Icon.js";
import type { RowProps } from "./Row.js";

const stop = (event: { stopPropagation(): void }) => event.stopPropagation();

/** The row's verbs, beside it: the quick one, and its own button, which travels with a pulled row. */
export function RowVerbs({
  quick,
  quicks,
  quickAtHead,
  places,
  own,
  when,
  whenExpanded,
  onWhen,
  travel,
}: Pick<
  RowProps,
  "quick" | "quicks" | "quickAtHead" | "places" | "own" | "when" | "whenExpanded" | "onWhen"
> & { travel?: CSSProperties }) {
  const verbs = [...(quick ? [quick] : []), ...(quicks ?? [])];
  const overSender = !own && Boolean(places?.length || onWhen);
  return (
    <>
      {verbs.length || places?.length ? (
        <span
          ref={(quickAtHead || overSender) && !own ? reserveActions : undefined}
          className="oh-row-quick"
          data-head={quickAtHead || overSender ? "" : undefined}
          data-time={overSender && onWhen && !whenExpanded ? when : undefined}
        >
          <span className="oh-row-quick-fade" aria-hidden="true" />
          {places?.map((verb) => (
            <button
              key={verb.id}
              type="button"
              className="oh-control oh-row-verb"
              data-place-verb=""
              aria-label={verb.label}
              title={verb.label}
              onClick={(event) => (stop(event), verb.onPress())}
              onKeyDown={rowButtonKey}
            >
              <Icon name={verb.icon} size={16} />
            </button>
          ))}
          {verbs.map((verb) => (
            <button
              key={verb.label}
              type="button"
              className="oh-control oh-row-verb"
              onClick={(event) => (stop(event), verb.onPress?.())}
              onKeyDown={rowButtonKey}
            >
              <Icon name={verb.icon} size={16} />
              <span>{verb.label}</span>
            </button>
          ))}
          {own ? <OwnRoom own={own} /> : null}
        </span>
      ) : null}
      {own ? (
        <button
          type="button"
          className="oh-control oh-row-verb"
          data-own=""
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
