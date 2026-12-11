import type { CSSProperties } from "react";
import { isContextMenuKey } from "../../base/Overlays/menu-place.js";
import { Icon } from "../../icons/Icon.js";
import type { RowProps } from "./Row.js";

const stop = (event: { stopPropagation(): void }) => event.stopPropagation();

/** The row's verbs, beside it: the quick one, and its own button, which travels with a pulled row. */
export function RowVerbs({
  quick,
  places,
  own,
  travel,
}: Pick<RowProps, "quick" | "places" | "own"> & { travel?: CSSProperties }) {
  return (
    <>
      {quick || places?.length ? (
        <span className="oh-row-quick">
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
          {quick ? (
            <button
              type="button"
              className="oh-control oh-row-verb"
              onClick={(event) => (stop(event), quick.onPress?.())}
              onKeyDown={(event) => {
                if (!isContextMenuKey(event)) stop(event);
              }}
            >
              <Icon name={quick.icon} size={16} />
              <span>{quick.label}</span>
            </button>
          ) : null}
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
