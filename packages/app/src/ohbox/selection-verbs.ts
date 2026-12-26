/**
 * THE VERBS ON THE SELECTION'S BAR, in the bar's order: Later, Read, Unread, Park, Resurface, Tag, Move, Screening.
 * Each runs on the picked rows through the model; Move and Screening open their question (`pickPanel`), and Tag
 * anchors its picker on the bar's foot, read when it is pressed.
 */
import type { RefObject } from "react";
import { ariaShortcut, chordKeys } from "@ohmail/app-logic/keys";
import type { OhboxListModel, useOhboxLive } from "@ohmail/app-logic/ohbox";
import { useNowAt } from "@ohmail/app-logic/session/day-clock";
import { dayStamp, dayValue, tomorrowAt } from "@ohmail/app-logic/text/format";
import type { PanelVerb } from "@ohmail/ui/mail";
import { useFrame, usePaletteOffers } from "../frame/commands.js";
import { useResurfaceTime } from "../frame/room.js";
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
    const sameDay = dayValue(now.toISOString(), zone) === dayValue(resurfaceAt, zone);
    return { resurfaceAt, date: dayStamp(resurfaceAt, locale, zone), time, sameDay };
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
  foot: RefObject<HTMLDivElement | null>,
  mod: string,
  filingHold: Pick<PanelVerb, "disabled" | "disabledHint">,
): PanelVerb[] {
  const preview = useResurfacePreview();
  const { resurfaceAt, time, date, sameDay } = preview();
  const { enabled: tagsEnabled } = useTagsPreference();
  const verbs: PanelVerb[] = [
    {
      id: "later",
      label: t("actionLater"),
      icon: "later",
      ...selectionHint(model, t("keySelLater"), mod),
      ...filingHold,
      onPress: () => model.runBulk("later"),
    },
    {
      id: "read",
      label: t("actionRead"),
      icon: "read",
      ...selectionHint(model, t("keyMarkPicked"), mod),
      onPress: model.markPicked,
    },
    {
      id: "unread",
      label: t("pickedMarkUnseen"),
      icon: "unread",
      ...selectionHint(model, t("keySelUnread"), mod),
      onPress: () => model.runBulk("unread"),
    },
    {
      id: "aside",
      label: t("actionSetAside"),
      icon: "parked",
      ...selectionHint(model, t("keySelPark"), mod),
      ...filingHold,
      onPress: () => model.runBulk("aside"),
    },
    {
      id: "resurface",
      /* The word one letter has, and when the press brings them back: it books at once. */
      label: `${t("actionResurface")} · ${t("resurfaceHorizonAt", { horizon: sameDay ? date : t("resurfaceTomorrow"), time })}`,
      icon: "resurface",
      rank: 10,
      ...selectionHint(model, t("keySelResurface"), mod),
      onPress: () => model.runBulk("resurface", { resurfaceAt }),
    },
    {
      id: "tag",
      label: t("actionTag"),
      icon: "tags",
      ...selectionHint(model, t("keySelTag"), mod),
      onPress: () => model.tagPicked(foot.current),
    },
    {
      id: "move",
      label: t("actionMove"),
      icon: "move",
      ...selectionHint(model, t("keySelMove"), mod),
      onPress: () => model.setPickPanel({ kind: "move" }),
    },
    {
      id: "screen",
      label: t("bar.screen"),
      icon: "screener",
      ...selectionHint(model, t("keySelScreen"), mod),
      onPress: () => model.setPickPanel({ kind: "screen" }),
    },
  ];
  return tagsEnabled ? verbs : verbs.filter(({ id }) => id !== "tag");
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
