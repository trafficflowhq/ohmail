import { useId } from "react";
import { Button, mailContextTrigger, type Point } from "../../base/index.js";
import "./file-not-arrived.css";
import "./file-tile.css";
import { keepTheKeys } from "../../base/Feedback/RefusalLine.js";
import { WarnRow } from "./WarnRow.js";

interface Tile {
  /** What it is, as a few letters: "PDF", "MOV". */
  kind: string;
  name: string;
  /** Its state as one whole sentence, where a fetched file has its size. */
  line: string;
}

export type FileNotArrivedProps =
  | (Tile & { state: "fetching" })
  | (Tile & {
      state: "failed";
      /** Why, as one whole sentence, where `line` only says that: read out with the way on. */
      cause?: string;
      onMenu?: (at: Point | Element, opener: HTMLElement) => void;
      /** The way on, where asking again or signing in can help. `full` says it with the file's name. */
      way?: { label: string; full?: string; busy?: boolean; onPress?: () => void };
    })
  /** Too large to fetch: nothing helps, so the tile carries no button. */
  | (Tile & { state: "large" })
  | {
      /** The list of files itself did not load. */
      state: "list";
      line: string;
      way?: { label: string; busy?: boolean; onPress?: () => void };
    };

/** A file that did not arrive: the tile stays, and its second line says its state. */
export function FileNotArrived(props: FileNotArrivedProps) {
  const nameId = useId();
  const causeId = useId();
  if (props.state === "list") return <WarnRow way={props.way}>{props.line}</WarnRow>;
  const { state, kind, name, line } = props;
  const cause = props.state === "failed" ? props.cause : undefined;
  const inside = (
    <>
      <i className="oh-file-kind">{kind}</i>
      <span className="oh-file-name">
        <b className="oh-file-title" id={nameId}>
          {name}
        </b>
        <span className="oh-file-size" role={state === "large" ? undefined : "status"}>
          {line}
        </span>
        {cause ? (
          <span id={causeId} hidden>
            {cause}
          </span>
        ) : null}
      </span>
    </>
  );
  return (
    <span
      className="oh-file"
      data-state={state}
      {...mailContextTrigger(state === "failed" ? props.onMenu : undefined)}
    >
      {state === "fetching" ? (
        <button type="button" className="oh-control oh-file-main" aria-busy="true">
          {inside}
        </button>
      ) : (
        <span className="oh-file-main">{inside}</span>
      )}
      {props.state === "failed" && props.way ? (
        <span className="oh-file-way">
          <Button
            kind="two"
            size="s"
            label={props.way.full}
            /* Without a spoken full name, the description says which file the second try fetches. */
            describedBy={
              [props.way.full ? undefined : nameId, cause ? causeId : undefined].filter(Boolean).join(" ") ||
              undefined
            }
            busy={props.way.busy}
            onPress={props.way.onPress}
            ref={keepTheKeys}
          >
            {props.way.label}
          </Button>
        </span>
      ) : null}
    </span>
  );
}
