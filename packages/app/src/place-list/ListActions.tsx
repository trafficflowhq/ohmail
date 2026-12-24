/**
 * A LIST'S TWO QUICK ACTIONS, as buttons at its head's end where the list has no verbs of its own to hold in a menu:
 * Pull new mail, where there is a pull, and Mark all read. What there is to know beside a button's name (when mail was
 * last checked, that a check runs, why there is nothing to mark) stands in its tip and is said as its description.
 */
import { useId, type MouseEvent } from "react";
import { Button, guardRepeatPress } from "@ohmail/ui/base";
import { ListHeadTools } from "@ohmail/ui/mail";
import { useText } from "../text/index.js";
import { useLastMailCheckLabel, type ListPull } from "./list-pull.js";

export interface ListMarkAll {
  /** Its name with how many it turns, where that may be said. */
  readonly spoken?: string;
  /** The same in the fewest words, for its tip: the name a screen reader hears may be a long one. */
  readonly tip?: string;
  readonly disabled: boolean;
  /** Nothing is unread, and that may be said. */
  readonly clear: boolean;
  readonly onPress: () => void;
}

export function ListActions({ pull, markAll }: { pull: ListPull | null; markAll: ListMarkAll | null }) {
  const t = useText("markAll");
  if (!pull && !markAll) return null;
  return (
    <ListHeadTools>
      {pull ? <PullAction pull={pull} /> : null}
      {markAll ? (
        <Action
          icon="read"
          label={markAll.spoken ?? t("label")}
          tip={markAll.tip}
          beside={[markAll.clear ? t("none") : undefined]}
          resting={markAll.disabled}
          onPress={markAll.onPress}
        />
      ) : null}
    </ListHeadTools>
  );
}

/** A mailbox that could not be checked takes the rail's own sign for it, and its words are the button's name. */
function PullAction({ pull }: { pull: ListPull }) {
  const t = useText("ohbox");
  const checked = useLastMailCheckLabel(true);
  const label = pull.failed ? pull.label : t("list.pull");
  return (
    <Action
      icon={pull.failed ? "warn" : "pull"}
      label={label}
      beside={[checked, pull.label === label ? undefined : pull.label]}
      busy={pull.busy}
      onPress={pull.onPress}
    />
  );
}

function Action({
  icon,
  label,
  tip = label,
  beside,
  busy,
  resting,
  onPress,
}: {
  icon: "pull" | "warn" | "read";
  label: string;
  tip?: string;
  beside: readonly (string | undefined)[];
  busy?: boolean;
  resting?: boolean;
  onPress: () => void;
}) {
  const id = useId();
  const said = beside.filter(Boolean).join(" · ");
  return (
    <>
      <Button
        kind="quiet"
        icon={icon}
        label={label}
        tip={said ? `${tip} · ${said}` : tip}
        describedBy={said ? id : undefined}
        busy={busy}
        resting={resting}
        onPress={(event: MouseEvent<HTMLButtonElement>) => {
          guardRepeatPress(event);
          onPress();
        }}
      />
      {said ? (
        <span hidden id={id}>
          {said}
        </span>
      ) : null}
    </>
  );
}
