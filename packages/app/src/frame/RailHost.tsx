/**
 * THE RAIL, drawn with the kit: the places in the app's order, the way to write, and the foot with the one
 * notice slot, Pull new mail and the account. Where a rail stands upright or at the foot it is the kit's
 * dock; its More opens the whole rail over the app. The places are the registrations': their groups in the rail's
 * order, an entry each in the rail's order, and under them a group a place draws itself; the foot is fed apart from
 * them. While a shell feeds the whole rail as a model (today's views), that model is drawn instead, foot and all.
 */
import { Fragment, useContext, useLayoutEffect, useMemo, useRef, type ReactNode } from "react";
import { ariaShortcut, useBinding, useModGlyph, type DisabledReason } from "@ohmail/app-logic/keys";
import { Dock, Rail, type DockPlace } from "@ohmail/ui/mail";
import type {
  FrameCommands,
  FramePlaces,
  LayoutPlan,
  PlaceEntry,
  PlaceId,
  RailEntryModel,
  RailFootModel,
  RailModel,
  Route,
} from "./contract.js";
import { PLACE_IDS, RAIL_GROUPS, RAIL_ORDER } from "./contract.js";
import { useFrame, useRailOpen } from "./commands.js";
import { isCalendarPlace } from "./product.js";
import { useSignal } from "./feeds.js";
import { KeptPlaces } from "./kept-places.js";
import type { Signal } from "../host/index.js";
import { useText, useTextLookup, type Text } from "../text/index.js";
import { useRailDropState } from "./rail-drag.js";
import { RAIL_BOX } from "./rail-keys.js";
import { MailPlaceButton, MailRailFoot, usePlaceContextMenu } from "./MailRailMenu.js";
import { placeDigits } from "./chords.js";
import { useHiddenPlaces } from "./hidden-places.js";

/**
 * A fed entry. It carries the place's id as the drop target today's rows look for (`data-rail-id`, a tag's as
 * `data-rail-tag-id`), on a box that draws nothing, so the kit's entry stays the kit's.
 */
function Entry({ entry, t }: { entry: RailEntryModel; t: Text }) {
  const { id, label, onPress, shortcut, ...drawn } = entry;
  const target = entry.hue !== undefined ? { "data-rail-tag-id": id } : { "data-rail-id": id };
  const box = useRef<HTMLSpanElement>(null);
  useShortcut(() => box.current?.firstElementChild ?? null, shortcut);
  return (
    <span ref={box} className="fr-railtarget" {...target}>
      <MailPlaceButton
        {...drawn}
        name={label}
        onPress={onPress}
        label={entry.count ? t("rail.counted", { place: label, count: entry.count }) : undefined}
      >
        {label}
      </MailPlaceButton>
    </span>
  );
}

/**
 * A control's key, said to a screen reader (`aria-keyshortcuts`), on the kit's control the frame drew: the kit's rail
 * parts take no such attribute of their own yet.
 */
function useShortcut(control: () => Element | null, shortcut: string | undefined): void {
  useLayoutEffect(() => {
    const el = control();
    if (!el || !shortcut) return;
    el.setAttribute("aria-keyshortcuts", shortcut);
    return () => el.removeAttribute("aria-keyshortcuts");
  });
}

/** A binding's chord said to a screen reader, or none where the key rests in a list's own field. */
const boundShortcut = (binding: ReturnType<typeof useBinding>, mod: string) =>
  binding && !binding.focusesListField ? ariaShortcut(binding.chord, mod) : undefined;

/** A registered place's entry: its words are in its own namespace, its count is its own. */
function PlaceRailEntry({
  place,
  current,
  digit,
  go,
  refusal,
}: {
  place: PlaceEntry;
  current: boolean;
  /** Its digit: drawn always, shown by the rail's sheet while the keys are within the rail. */
  digit: string | undefined;
  go: FrameCommands["go"];
  refusal?: DisabledReason;
}) {
  const t = useText(place.id);
  const tf = useText("frame");
  const tr = useText("rail");
  const rail = place.rail!;
  const counted = rail.useCount?.() ?? null;
  const label = t(rail.label);
  const hint = refusal === "trash_unavailable" ? t("unavailable") : undefined;
  const disabled = refusal !== undefined;
  const spoken = hint
    ? `${label}. ${hint}`
    : counted
      ? tf("rail.counted", { place: label, count: counted.count })
      : undefined;
  /* Its key is said to a screen reader only while something binds it: a key that is not bound is said nowhere. */
  const mod = useModGlyph();
  const bound = useBinding(rail.keyHint ?? "");
  const keyHint = disabled || rail.keyHint?.includes(" ") ? undefined : rail.keyHint;
  const shortcut = keyHint ? boundShortcut(bound, mod) : undefined;
  /* A letter dragged toward the rail lights the entry where its registration takes it (`rail.drop`). The box carries
     the place's id and what it takes: where a dragged row's gesture finds its target. */
  const drop = useRailDropState(rail.drop === undefined ? null : { kind: "pile", action: rail.drop });
  return (
    <span
      className="fr-railtarget"
      data-rail-id={place.id}
      data-rail-drop={rail.drop}
      onPointerEnter={disabled ? undefined : rail.preload}
      onPointerDown={disabled ? undefined : rail.preload}
      onKeyDown={disabled ? undefined : rail.preload}
      onFocus={disabled ? undefined : rail.preload}
    >
      <MailPlaceButton
        name={label}
        kind="place"
        wrapLabel={place.id === "later" || place.id === "resurface"}
        drop={drop}
        icon={rail.icon}
        keyHint={keyHint}
        keyStands={rail.keyStands}
        digit={digit}
        shortcut={shortcut}
        count={counted?.count}
        countHot={counted?.hot}
        title={
          counted?.title ??
          (counted && (place.id === "news" || place.id === "receipts")
            ? tr("readsTitle", { count: Number(counted.count) })
            : undefined)
        }
        current={current}
        disabled={disabled}
        hint={hint}
        label={spoken}
        onPress={disabled ? undefined : () => go({ place: place.id }, { whole: true })}
      >
        {label}
      </MailPlaceButton>
    </span>
  );
}

/** A mail place as a host registers it: the frame's places are mail's seventeen, each under its own id. */
type MailPlace = PlaceEntry & { readonly id: PlaceId };

const railRank = (place: MailPlace): number => RAIL_ORDER.indexOf(place.id);

/** The places a host hands, in the rail's order: never the order its record names them in. */
function handed(places: FramePlaces, hidden: ReadonlySet<string>, here: Route["place"]): MailPlace[] {
  return Object.values(places)
    .filter((p): p is MailPlace => p !== "none" && !isCalendarPlace(p.id))
    .filter((p) => !hidden.has(p.id) || (p.id === here && p.id !== "action"))
    .sort((a, b) => railRank(a) - railRank(b));
}
function entryShows(
  place: MailPlace,
  here: Route["place"],
  kept: ReadonlySet<string>,
  phoneMore = false,
): boolean {
  if (place.rail === null) return false;
  return phoneMore || place.rail.whileOpen !== true || place.id === here || kept.has(place.id);
}

export interface RailHostProps {
  readonly plan: LayoutPlan;
  /** Today's rail as it is fed: read here, so a new feed draws the rail again and nothing else. */
  readonly feed: Signal<RailModel | null>;
  /** The foot as it is fed apart from the places: drawn where no whole rail is fed. */
  readonly foot: Signal<RailFootModel | null>;
  readonly places: FramePlaces;
  readonly route: Route;
  readonly commands: FrameCommands;
  /** The one notice slot, drawn in the rail's foot where a rail stands. */
  readonly notice: ReactNode;
  readonly switcher?: ReactNode;
}

/** The rail at the side: words or icons, by the plan. */
export function SideRail({
  feed,
  foot: footFeed,
  places,
  route,
  commands,
  notice,
  switcher,
  phoneMore = false,
}: Omit<RailHostProps, "plan"> & { readonly phoneMore?: boolean }) {
  const { host, plan } = useFrame();
  const { go } = commands;
  const drawer = phoneMore && plan.device === "phone";
  const model = useSignal(feed);
  /* The way to write prints its key, and says it to a screen reader, while something binds it (the mail's own `c`). */
  const mod = useModGlyph();
  const writeBound = useBinding("c");
  /* A shell that feeds the whole rail feeds its foot with it; else the foot is the one fed apart. */
  const apart = useSignal(footFeed);
  const fed: RailFootModel | null = model ?? apart;
  const t = useText("frame");
  const zone = useRef<HTMLDivElement>(null);
  const hidden = useHiddenPlaces();
  const kept = useContext(KeptPlaces);
  const all = handed(places, hidden, route.place);
  /* A place without an entry of its own (a letter being written) stands in the list it draws: that one is marked. */
  const at = all.find((p) => p.id === route.place);
  const marked = at?.rail === null ? at.body : route.place;
  /* The digits are bound always (`chords.tsx`) and drawn always: the rail's sheet shows them while the keys are within
     the rail, so a focus moving in or out draws nothing again. */
  const digits = useMemo(() => new Map(placeDigits(places).map((d) => [d.place.id, d.digit])), [places]);
  const groups: ReactNode[] = model
    ? model.groups.map((group) => (
        <Fragment key={group.id}>
          {group.entries.map((entry) => (
            <Entry key={entry.id} entry={entry} t={t} />
          ))}
          {group.node}
        </Fragment>
      ))
    : RAIL_GROUPS.map((group) => {
        const entries = all.filter(
          (p) => p.rail?.group === group && entryShows(p, route.place, kept, phoneMore),
        );
        /* A group a place draws itself stands under the group's entries. */
        const drawn = all.flatMap((p) =>
          p.railGroup?.group === group ? [{ id: p.id, ...p.railGroup }] : [],
        );
        return entries.length + drawn.length ? (
          <Fragment key={group}>
            {entries.map((p) => (
              <PlaceRailEntry
                key={p.id}
                place={p}
                current={p.id === marked}
                digit={digits.get(p.id)}
                go={go}
                refusal={phoneMore ? p.rail?.navigationRefusal?.(host) : undefined}
              />
            ))}
            {drawn.map(({ id, Body }) => (
              <Body key={`${id}/group`} />
            ))}
          </Fragment>
        ) : null;
      }).filter(Boolean);
  const rail = (
    <Rail
      drawer={drawer}
      switcher={drawer ? undefined : switcher}
      /* While today's rail is fed, the landmark keeps today's name: what a screen reader finds it by. */
      label={t(model ? "landmark.fedRail" : "landmark.places")}
      write={
        model
          ? (model.write ?? undefined)
          : {
              label: t("dock.write"),
              ...(writeBound
                ? { keyHint: writeBound.chord, shortcut: ariaShortcut(writeBound.chord, mod) }
                : {}),
              onPress: () => commands.write(),
            }
      }
      groups={drawer && switcher ? [switcher, ...groups] : groups}
      foot={<MailRailFoot fed={fed} notice={notice} />}
    />
  );
  /* The rail stands in a box that draws nothing: the zone walk finds it there (`RailKeys`), and a fed rail's feeder
     its own mark. The write shortcut stays on Write when the product switch stands above it. */
  const writeKey = model?.write?.shortcut;
  useShortcut(() => zone.current?.querySelector(".oh-rail-write button") ?? null, writeKey);
  return (
    <div ref={zone} className={model?.mark ? `${RAIL_BOX} ${model.mark}` : RAIL_BOX}>
      {rail}
    </div>
  );
}

/** The dock: the places that have a sign, More (the whole rail over the app), Search and Write. */
/** Every place's words, read in one fixed order (the list never changes while the frame stands). */
function usePlaceWords(): Readonly<Record<PlaceId, Text>> {
  const lookup = useTextLookup();
  return Object.fromEntries(PLACE_IDS.map((id) => [id, lookup(id)])) as Record<PlaceId, Text>;
}

/** The app's tabs: the places a dock at the foot always shows, in this order. The others stand behind More. */
export const DOCK_TABS: readonly string[] = ["ohbox", "action", "screener", "news", "receipts"];

/** Tabs first, in their order; the dock's own Search is not a place of it. */
function docked(list: DockPlace[]): DockPlace[] {
  const rank = (p: DockPlace) => (DOCK_TABS.includes(p.id) ? DOCK_TABS.indexOf(p.id) : DOCK_TABS.length);
  return list.filter((p) => p.id !== "search").sort((a, b) => rank(a) - rank(b));
}

/** The dock: upright beside the columns with every place that fits, or at the foot with the tabs alone. */
export function DockRail({
  feed,
  places,
  route,
  commands,
  upright,
  switcher,
}: Omit<RailHostProps, "plan" | "notice" | "foot"> & { upright: boolean }) {
  const model = useSignal(feed);
  const [expanded] = useRailOpen();
  const t = useText("frame");
  const words = usePlaceWords();
  const hidden = useHiddenPlaces();
  const kept = useContext(KeptPlaces);
  const fed = model?.groups.flatMap((g) => g.entries).filter((e) => e.kind === "place" && e.icon) ?? [];
  /* A fed entry is a tab by the place it names; its own id stays its own. */
  const tab = (e: RailEntryModel) => e.place ?? e.id;
  const all = docked(
    model
      ? fed.map((e) => ({
          id: tab(e),
          label: e.label,
          icon: e.icon!,
          count: e.count,
          countHot: e.countHot,
          current: e.current,
          onPress: e.onPress,
        }))
      : handed(places, hidden, route.place)
          .filter((p) => entryShows(p, route.place, kept))
          .map((p) => ({
            id: p.id,
            label: words[p.id](p.rail!.label),
            icon: p.rail!.icon,
            useCount: p.rail!.useCount,
            current: p.id === route.place,
            onPress: () => commands.go({ place: p.id }, { whole: true }),
          })),
  );
  const tabs = all.filter((p) => DOCK_TABS.includes(p.id));
  const visible = upright ? all : tabs;
  const menu = usePlaceContextMenu((id) => {
    const place = visible.find((p) => p.id === id);
    return place ? { label: place.label, onPress: place.onPress } : undefined;
  });
  const shown = visible.map((place) => ({
    ...place,
    onMenu: place.onPress ? menu.show(place.id) : undefined,
  }));
  /* Where the app stands: the place an entry is marked current for, or else the address's. */
  const here = all.find((p) => p.current)?.id ?? route.place;
  /* The keys a fed rail names are said on the dock's Write and Search too: a keyboard is at hand beside the columns. */
  const box = useRef<HTMLSpanElement>(null);
  const search = fed.find((entry) => tab(entry) === "search");
  const boundSearch = useBinding("/");
  const boundWrite = useBinding("c");
  const mod = useModGlyph();
  const searchKey = search?.shortcut ?? boundShortcut(boundSearch, mod);
  const writeKey = model?.write?.shortcut ?? (boundWrite && ariaShortcut(boundWrite.chord, mod)) ?? undefined;
  useShortcut(() => box.current?.querySelector(".oh-dock-write") ?? null, writeKey);
  useShortcut(() => box.current?.querySelector("[data-search]") ?? null, searchKey);
  return (
    <span ref={box} className="fr-railtarget">
      <Dock
        switcher={switcher}
        label={t("landmark.places")}
        places={shown}
        floor={upright ? 1 : 0}
        upright={upright}
        more={{
          label: t("dock.more"),
          expanded,
          drawer: true,
          /* More stands for every place the dock does not show: it is current where the app stands on one. */
          current: (here !== "search" || !upright) && here !== "write" && !shown.some((s) => s.id === here),
          onPress: () => commands.rail(true),
        }}
        /* At the foot every list has its own field: Search stays under More. */
        search={
          upright
            ? {
                label: t("dock.search"),
                current: route.place === "search",
                keyHint: search?.keyHint ?? boundSearch?.chord,
                onPress: () => commands.go({ place: "search" }),
              }
            : undefined
        }
        write={{
          label: t("dock.write"),
          keyHint: model?.write?.keyHint ?? boundWrite?.chord,
          onPress: model?.write?.onPress ?? (() => commands.write()),
        }}
      />
      {menu.menu}
    </span>
  );
}
