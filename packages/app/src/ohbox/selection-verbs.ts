/**
 * THE VERBS ON THE SELECTION'S BAR, in the bar's order: Later, Read, Unread, Park, Resurface, Tag, Move, Screening.
 * Each runs on the picked rows through the model; Move and Screening open their question (`pickPanel`).
 */
import { ariaShortcut, chordKeys } from "@ohmail/app-logic/keys";
import type { OhboxListModel, useOhboxLive } from "@ohmail/app-logic/ohbox";
import { useNowAt } from "@ohmail/app-logic/session/day-clock";
import { dayStamp, tomorrowAt } from "@ohmail/app-logic/text/format";
import type { PanelVerb } from "@ohmail/ui/mail";
import { useFrame, usePaletteOffers } from "../frame/commands.js";
import { useResurfaceTime } from "../frame/room.js";
import { useMailVerb } from "../place-list/MailSelectionFoot.js";
import { useTagsPreference } from "../tags/preference.js";
import { useLocale, useText, useTimeZone } from "../text/index.js";

function useResurfacePreview() {
  const nowAt = useNowAt();
  const { stored } = useResurfaceTime();
  const zone = useTimeZone();
  const locale = useLocale();
  return () => {
    const now = nowAt();
    const { iso: resurfaceAt, time } = tomorrowAt(now, stored, zone);
    return { resurfaceAt, date: dayStamp(resurfaceAt, locale, zone), time };
  };
}

export function useOhboxReminderOffer(live: ReturnType<typeof useOhboxLive>): void {
  const { model, replacing } = live;
  const { route } = useFrame();
  const palette = useText("palette");
  const preview = useResurfacePreview();
  const reminder = route.stage === null && !replacing && model.picked.size > 0 ? preview() : null;
  usePaletteOffers(
    "mail",
    reminder
      ? [
          {
            id: "mail.resurface",
            label: palette("resurfaceSelAt", { date: reminder.date, time: reminder.time }),
            icon: "resurface",
            chord: "b",
            run: () => model.runBulk("resurface", { resurfaceAt: reminder.resurfaceAt }),
          },
        ]
      : [],
    true,
  );
}

export function useSelectionVerbs(
  model: OhboxListModel,
  t: ReturnType<typeof useText>,
  mod: string,
): PanelVerb[] {
  const { enabled: tagsEnabled } = useTagsPreference();
  const verb = useMailVerb();
  const hint = (label: string) => selectionHint(model, t(label), mod);
  return [
    verb("later", () => model.runBulk("later"), hint("keySelLater")),
    verb("read", model.markPicked, hint("keyMarkPicked")),
    verb("unread", () => model.runBulk("unread"), hint("keySelUnread")),
    verb("aside", () => model.runBulk("aside"), hint("keySelPark")),
    verb("resurface"),
    ...(tagsEnabled ? [verb("tag", () => model.tagPicked(null), hint("keySelTag"))] : []),
    verb("move", () => model.setPickPanel({ kind: "move" }), hint("keySelMove")),
    verb("screen", () => model.setPickPanel({ kind: "screen" }), hint("keySelScreen")),
  ];
}

/** Each button describes the key for the same operation on the selection. */
export function selectionHint(
  model: OhboxListModel,
  label: string,
  mod: string,
): Pick<PanelVerb, "keyHint" | "shortcut"> {
  const key = model.keys.find((binding) => binding.label === label && !binding.disabled);
  if (!key) return {};
  const cap = chordKeys(key.chord, mod).join("");
  return {
    keyHint: key.chord.startsWith("shift+") ? cap.toUpperCase() : cap,
    shortcut: ariaShortcut(key.chord, mod),
  };
}
