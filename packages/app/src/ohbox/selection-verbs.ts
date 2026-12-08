/**
 * THE VERBS ON THE SELECTION'S BAR, in the bar's order: Later, Read, Unread, Park, Resurface, Tag, Move, Screening.
 * Each runs on the picked rows through the model; Move and Screening open their question (`pickPanel`), and Tag
 * anchors its picker on the bar's foot, read when it is pressed.
 */
import type { RefObject } from "react";
import { ariaShortcut, chordKeys } from "@ohmail/app-logic/keys";
import type { OhboxListModel, useOhboxLive } from "@ohmail/app-logic/ohbox";
import { useNowAt } from "@ohmail/app-logic/session/day-clock";
import { dayStamp, tomorrowAt } from "@ohmail/app-logic/text/format";
import type { PanelVerb } from "@ohmail/ui/mail";
import { useFrame, usePaletteOffers } from "../frame/commands.js";
import { useResurfaceTime } from "../frame/room.js";
import { useLocale, useText, useTimeZone } from "../text/index.js";

function useResurfacePreview() {
  const nowAt = useNowAt();
  const { stored } = useResurfaceTime();
  const zone = useTimeZone();
  const locale = useLocale();
  return () => {
    const { iso: resurfaceAt, time } = tomorrowAt(nowAt(), stored, zone);
    return { resurfaceAt, date: dayStamp(resurfaceAt, locale, zone), time };
  };
}

export function useOhboxOffers(live: ReturnType<typeof useOhboxLive>): void {
  const { model, replacing, tags } = live;
  const selected = model.selected;
  const { route } = useFrame();
  const palette = useText("palette");
  const preview = useResurfacePreview();
  const reminder = route.stage === null && !replacing && model.picked.size > 0 ? preview() : null;
  usePaletteOffers(
    "mail",
    [
      ...(reminder
        ? [
            {
              id: "mail.resurface",
              label: palette("resurfaceSelAt", { date: reminder.date, time: reminder.time }),
              icon: "resurface" as const,
              chord: "b",
              run: () => model.runBulk("resurface", { resurfaceAt: reminder.resurfaceAt }),
            },
          ]
        : []),
      ...tags.map((tag) => ({
        id: `mail.tag.${tag.id}`,
        label: palette("tagToggle", { name: tag.name }),
        icon: "tags" as const,
        disabled: selected === null,
        run: () => {
          if (selected !== null) live.toggleTag(selected.id, tag.id, !selected.labels.includes(tag.id));
        },
      })),
    ],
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
  const { resurfaceAt, date, time } = preview();
  return [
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
      label: t("actionResurfaceAt", { date, time }),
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
