import {
  createContext,
  useContext,
  useState,
  type ComponentType,
  type KeyboardEvent,
  type MouseEvent,
} from "react";
import { MailRowMenu, type MenuTarget } from "./ContextMenu.js";
import { useOpenWindow } from "./windows.js";
import { useKeyBindings } from "@ohmail/app-logic/keys";
import { Switcher, type SwitcherProps } from "@ohmail/ui/mail";
import { cssPoint } from "@ohmail/app-logic/geometry";
import { NONE, type None } from "../host/contract.js";
import { useText } from "../text/index.js";
import { useFrame } from "./commands.js";
import type { PlaceEntry, Product } from "./contract.js";
import { SWITCH_CHORDS } from "./product.js";

/** A phone can open the other product without mounting its views. */
export const CompanionSwitchContext = createContext<ComponentType<
  Pick<SwitcherProps, "kind" | "onRail">
> | null>(null);

const always = () => true;
const noHome = () => undefined;

function useSwitchProduct() {
  const { host, commands } = useFrame();
  const calendar = host.features.calendar;
  const useHome = calendar === NONE ? noHome : (calendar.useSwitchHome ?? noHome);
  const home = useHome();
  return (to: Product) => commands.switchProduct(to, home);
}

function useSwitchOffered() {
  const { host, product } = useFrame();
  const calendar = host.features.calendar;
  const offered = calendar === NONE ? always : (calendar.useSwitchOffered ?? always);
  const available = offered();
  return product === "cal" || available;
}

export function ProductSwitch({ kind, onRail }: { kind: SwitcherProps["kind"]; onRail?: boolean }) {
  const { host, product, previousProduct } = useFrame();
  const switchProduct = useSwitchProduct();
  const t = useText("frame");
  const offered = useSwitchOffered();
  const windows = useOpenWindow();
  const [menu, setMenu] = useState<(MenuTarget & { product: Product }) | null>(null);
  function openMenu(to: Product, event: MouseEvent<HTMLButtonElement> | KeyboardEvent<HTMLButtonElement>) {
    event.preventDefault();
    setMenu({
      at: event.type === "contextmenu" && "clientX" in event ? cssPoint(event) : event.currentTarget,
      anchor: event.currentTarget,
      product: to,
    });
  }
  const calendar = host.features.calendar;
  const CompanionSwitch = useContext(CompanionSwitchContext);
  const builtIn = !CompanionSwitch && offered && calendar !== NONE && host.capabilities.products === "both";
  /* The switch is gone or has no window to name: the menu is over, cleared so it cannot come back later. */
  if (menu !== null && (!builtIn || windows === null)) setMenu(null);
  if (CompanionSwitch) return <CompanionSwitch kind={kind} onRail={onRail} />;
  if (!builtIn) return null;
  const props: SwitcherProps = {
    kind,
    label: t("products.label"),
    current: product,
    from: previousProduct,
    onRail,
    mail: { word: "ohmail", label: t("products.mail"), keyHint: SWITCH_CHORDS.mail },
    cal: {
      preload: product === "mail" ? calendar.preload : undefined,
      word: "ohcal",
      label: t("products.cal"),
      keyHint: SWITCH_CHORDS.cal,
    },
    onSwitch: switchProduct,
    onWindowMenu: windows ? openMenu : undefined,
  };
  return (
    <>
      {kind === "pair" ? (
        <Switcher {...props} />
      ) : product === "mail" ? (
        <RoundToCalendar {...props} useWants={calendar.useWants} />
      ) : (
        <RoundToMail {...props} />
      )}
      {windows && menu ? (
        <MailRowMenu
          target={menu}
          label={t("products.label")}
          onClose={() => setMenu(null)}
          items={[
            {
              label: windows.label,
              icon: "expand",
              shortcut: windows.shortcut,
              keyHint: windows.keyHint,
              onPress: () => windows.open({ kind: menu.product }),
            },
          ]}
          portal
        />
      ) : null}
    </>
  );
}

function RoundToCalendar({ useWants, ...props }: SwitcherProps & { useWants: () => boolean }) {
  const wants = useWants();
  const t = useText("frame");
  return (
    <Switcher
      {...props}
      cal={{ ...props.cal, wants, description: wants ? t("products.calendarWaiting") : undefined }}
    />
  );
}

const noCount = () => null;

function usePlaceCount(place: PlaceEntry | None) {
  const useCount = place === NONE ? noCount : (place.rail?.useCount ?? noCount);
  return useCount();
}

function RoundToMail(props: SwitcherProps) {
  const { host } = useFrame();
  const t = useText("frame");
  const ohbox = usePlaceCount(host.features.places.ohbox);
  const screener = usePlaceCount(host.features.places.screener);
  const wants = Boolean(ohbox || screener);
  return (
    <Switcher
      {...props}
      mail={{ ...props.mail, wants, description: wants ? t("products.mailWaiting") : undefined }}
    />
  );
}

export function ProductKeys() {
  const switchProduct = useSwitchProduct();
  const offered = useSwitchOffered();
  const t = useText("frame");
  useKeyBindings(
    offered
      ? [
          {
            chord: SWITCH_CHORDS.mail,
            group: "navigate",
            label: t("products.mail"),
            run: () => switchProduct("mail"),
          },
          {
            chord: SWITCH_CHORDS.cal,
            group: "navigate",
            label: t("products.cal"),
            run: () => switchProduct("cal"),
          },
        ]
      : [],
    "global",
  );
  return null;
}
