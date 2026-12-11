import type { CSSProperties } from "react";
import { isContextMenuKey } from "../../base/Overlays/menu-place.js";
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
  travel,
}: Pick<RowProps, "quick" | "quicks" | "quickAtHead" | "places" | "own"> & { travel?: CSSProperties }) {
  const verbs = [...(quick ? [quick] : []), ...(quicks ?? [])];
  return (
    <>
      {verbs.length || places?.length ? (
        <span className="oh-row-quick" data-head={quickAtHead ? "" : undefined}>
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
              onKeyDown={(event) => {
                if (!isContextMenuKey(event)) stop(event);
              }}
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
              onKeyDown={(event) => {
                if (!isContextMenuKey(event)) stop(event);
              }}
            >
              <Icon name={verb.icon} size={16} />
              <span>{verb.label}</span>
            </button>
          ))}
        </span>
      ) : null}
      {own ? (
        <button
          type="button"
          className="oh-control oh-row-verb"
          data-own=""
          style={travel}
          onClick={(event) => (stop(event), own.onPress?.())}
          onKeyDown={(event) => {
            if (!isContextMenuKey(event)) stop(event);
          }}
        >
          {own.icon ? <Icon name={own.icon} size={16} /> : null}
          <span>{own.label}</span>
        </button>
      ) : null}
    </>
  );
}
