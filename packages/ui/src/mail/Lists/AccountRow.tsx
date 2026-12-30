import { Fragment, useId, type ReactNode } from "react";
import { Avatar, Button, Tag } from "../../base/index.js";
import { Icon } from "../../icons/Icon.js";
import { Sheet } from "../Shell/Sheet.js";
import "./account-row.css";

export interface AccountRowProps {
  /** Who it is, as the row prints it, and the address that picks the circle's hue. */
  name: string;
  address: string;
  /** What is known about it, a fact a piece: "Synced 09:23", "IMAP". */
  facts?: readonly string[];
  marks?: ReactNode;
  /** Its state as one word: Connected, In step. Beside the row with a pointer, before the facts under a finger. */
  state?: string;
  /** The first fact already says the state in a sentence: under a finger, where both stand on one line, the word is left out. */
  stateSaid?: boolean;
  /** Words for what the account carries: Mail, Calendar. */
  carries?: readonly string[];
  /**
   * An offer in place of a state: the row's one action. `busy`: under way after its own press (the app hands the
   * working label); `disabled`: spent, until the row's own state moves. Either way it takes no second press.
   */
  offer?: { label: string; onPress?: () => void; disabled?: boolean; busy?: boolean };
  /** Whether its lines stand. */
  expanded: boolean;
  onToggle?: () => void;
  /** Its lines, in place. */
  children?: ReactNode;
}

/** One account in Settings: who it is, what it carries, and its one action. */
export function AccountRow(props: AccountRowProps) {
  const { name, address, facts, marks, state, stateSaid, carries, offer, expanded, onToggle, children } =
    props;
  /* The inline state is hidden at desktop widths, so the state also rides a hidden node as the
     button's description: one telling of the state on focus, at either width. */
  const stateId = useId();
  /* The name is also the description of the offer, so a press has its mailbox by name. */
  const nameId = useId();
  return (
    <Sheet kind="plain">
      <div className="oh-accountrow" data-open={expanded ? "" : undefined}>
        <div className="oh-accountrow-head" onClick={onToggle}>
          <button
            type="button"
            className="oh-control oh-accountrow-row"
            aria-expanded={expanded}
            aria-describedby={state ? stateId : undefined}
          >
            <Avatar name={name} address={address} />
            {state ? (
              <span id={stateId} hidden>
                {state}
              </span>
            ) : null}
            <span className="oh-accountrow-who">
              <b id={nameId} className="oh-accountrow-name">
                {name}
              </b>
              {facts?.length || state ? (
                <span className="oh-accountrow-facts">
                  {(facts?.length ? facts : [""]).map((fact, i) => (
                    <Fragment key={i}>
                      {i ? <i className="oh-accountrow-between"> · </i> : null}
                      <span
                        className={
                          i === (facts?.length ?? 1) - 1
                            ? "oh-accountrow-fact oh-accountrow-lastfact"
                            : "oh-accountrow-fact"
                        }
                      >
                        {!i && state && !stateSaid ? (
                          <span className="oh-accountrow-state" aria-hidden="true">
                            {state}
                            {fact ? " · " : ""}
                          </span>
                        ) : null}
                        {fact}
                      </span>
                    </Fragment>
                  ))}
                  {marks}
                </span>
              ) : null}
            </span>
          </button>
          {offer ? (
            <span className="oh-accountrow-offer" onClick={(event) => event.stopPropagation()}>
              <Button
                kind="two"
                size="s"
                onPress={offer.onPress}
                disabled={offer.disabled}
                busy={offer.busy}
                describedBy={nameId}
              >
                {offer.label}
              </Button>
            </span>
          ) : null}
          {carries?.length ? (
            <span className="oh-accountrow-carries">
              {carries.map((word) => (
                <Tag key={word}>{word}</Tag>
              ))}
            </span>
          ) : state ? (
            <span className="oh-accountrow-word" aria-hidden="true">
              <Tag>{state}</Tag>
            </span>
          ) : null}
          <span className="oh-accountrow-chevron" aria-hidden="true">
            <Icon name="down" size={16} />
          </span>
        </div>
        {expanded ? children : null}
      </div>
    </Sheet>
  );
}
