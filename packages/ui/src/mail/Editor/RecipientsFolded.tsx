import { useState, type ReactNode } from "react";
import { Button } from "../../base/index.js";
import type { RecipientsProps } from "./Recipients.js";

type Asked = NonNullable<NonNullable<RecipientsProps["folded"]>["asked"]>;

/** More people than this told by their address would push the letter off a small screen. */
const ASKED_SHOWN = 4;

/**
 * The few who stand on the line before a press, in the letter's order: one of each domain first. Beside many of one
 * domain an address from elsewhere stands among them; of four domains or more the last ones are only counted.
 */
function firstOf(asked: Asked): Asked {
  const domain = (address: string) => address.slice(address.lastIndexOf("@") + 1).toLowerCase();
  const seen = new Set<string>();
  const [fresh, more]: [Asked[number][], Asked[number][]] = [[], []];
  for (const person of asked) {
    (seen.has(domain(person.address)) ? more : fresh).push(person);
    seen.add(domain(person.address));
  }
  const few = new Set([...fresh, ...more].slice(0, ASKED_SHOWN - 1));
  return asked.filter((person) => few.has(person));
}

/** A reply's recipients, folded into names until they are changed. */
export function FoldedLine({
  folded,
  tools,
}: {
  folded: NonNullable<RecipientsProps["folded"]>;
  tools: ReactNode;
}) {
  const [all, setAll] = useState(false);
  const asked = folded.asked ?? [];
  const shown = all || folded.askedMore === undefined || asked.length <= ASKED_SHOWN ? asked : firstOf(asked);
  return (
    <div className="oh-recipients-line" data-line="folded">
      <b className="oh-recipients-label">{folded.label}</b>
      {asked.length > 0 ? (
        <span className="oh-recipients-names" data-asked="">
          {shown.map((person) => (
            <span key={person.address} className="oh-recipients-asked">
              {person.name ? <bdi className="oh-recipients-asked-name">{person.name}</bdi> : null}
              <bdi className="oh-recipients-asked-address" dir="ltr">
                {person.address}
              </bdi>
            </span>
          ))}
          {shown.length < asked.length ? (
            <Button
              kind="quiet"
              size="s"
              expanded={false}
              onPress={(event) => {
                /* The press's button leaves with it: the keys go to the way to change the people. */
                event.currentTarget
                  .closest(".oh-recipients-line")
                  ?.querySelector<HTMLElement>(".oh-recipients-change button")
                  ?.focus({ preventScroll: true });
                setAll(true);
              }}
            >
              {folded.askedMore!(asked.length - shown.length)}
            </Button>
          ) : null}
          {folded.names ? <span className="oh-recipients-asked-rest">{folded.names}</span> : null}
          {/* A press adds people without moving the keys to them: how many came is said, once. */}
          <span className="oh-vh" role="status">
            {all && folded.askedShown ? folded.askedShown(asked.length - firstOf(asked).length) : ""}
          </span>
        </span>
      ) : (
        <span className="oh-recipients-names">{folded.names}</span>
      )}
      <span className="oh-recipients-change">
        <Button kind="quiet" size="s" icon="user" label={folded.change.label} onPress={folded.change.onPress}>
          {folded.change.label}
        </Button>
      </span>
      {tools}
    </div>
  );
}
