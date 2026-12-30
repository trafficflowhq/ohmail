/**
 * TAGS' SEAT: what stands above its two columns, and the value of its registration's `Above`. It hands the frame's
 * side and what only this package can read to the place's live hook (`useTagsLive`, called here once), and stands
 * the model and the reading column's meeting (`TagsAbove`). Mounted with the place's columns and unmounted with
 * them; it reads the ground through the live hook's readers and mounts no piece of it.
 */
import { useSwitchEnded } from "@ohmail/app-logic/session/ui-vitals";
import { useEffect, type ReactNode } from "react";
import { useFrame, useSelectionStanding } from "../frame/commands.js";
import { useTagsPreference } from "./preference.js";
import { useTagsLive } from "@ohmail/app-logic/tags";
import { usePlaceLiveArgs } from "../frame/place-live.js";
import { usePlaceListOwn } from "../place-list/own.js";
import { useLetterTagOffers } from "../reader/use-letter-tag-offers.js";
import { TagsAbove } from "./TagsAbove.js";

export function TagsSeat({ children }: { readonly children: ReactNode }): ReactNode {
  const { enabled } = useTagsPreference();
  const { commands } = useFrame();
  useEffect(() => {
    if (!enabled) commands.go({ place: "ohbox" }, { replace: true });
  }, [commands, enabled]);
  return enabled ? <EnabledTagsSeat>{children}</EnabledTagsSeat> : null;
}

function EnabledTagsSeat({ children }: { readonly children: ReactNode }): ReactNode {
  const args = usePlaceLiveArgs();
  const model = useTagsLive(args, usePlaceListOwn());
  const { list, tags } = model;
  const opened = list.rows.find((row) => row.id === list.openId) ?? null;
  const standing = useSelectionStanding();
  /* While the list's selection bar stands, its letters are picked: the command is off, not on the open letter. */
  useLetterTagOffers(tags, opened, list.verbs?.toggleTag, standing ? 1 : 0);
  useSwitchEnded(args.route, model.list.rows.length > 0 || model.empty);
  return <TagsAbove model={model}>{children}</TagsAbove>;
}
