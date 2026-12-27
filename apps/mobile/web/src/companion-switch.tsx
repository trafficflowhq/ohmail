import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import { useText } from "@ohmail/app/text";
import { Dialog } from "@ohmail/ui/base";
import { Switcher, type SwitcherProps } from "@ohmail/ui/mail";
import type { ShellConfig } from "../../src/shell/bridge-kinds";
import type { OtherAppDoor } from "./other-app";
import type { PhoneSignals } from "./signals";
import { cell } from "./cells";

export function companionSwitch(
  door: OtherAppDoor, os: ShellConfig["os"], signals: PhoneSignals, offersCalendar: () => Promise<boolean | null>,
) {
  const mail = door.product === "ohmail";
  const offered = cell(mail);
  if (!mail) {
    let revision = 0;
    const refresh = async () => {
      const current = ++revision;
      const available = await offersCalendar().catch(() => null);
      if (current === revision && available !== null) offered.set(available);
    };
    void refresh();
    signals.wake.subscribe((why) => { if (why === "foreground") void refresh(); });
    signals.online.subscribe(() => { if (signals.online.read()) void refresh(); });
  }

  // Ask, failure and pressing belong to a shown offer: a withdrawn offer must not keep them for later.
  function OfferedSwitch({ kind, onRail }: Pick<SwitcherProps, "kind" | "onRail">) {
    const products = useText("frame");
    const t = useText("phoneSettings");
    const state = useSyncExternalStore(door.state.subscribe, door.state.read);
    // A universal link can fail even when the other app is installed.
    const absent = os !== "ios" && state === "absent";
    const error = useText("viewError");
    const [ask, setAsk] = useState(false);
    // Which sentence names the failure: the app never opened, or the store never opened.
    const [failed, setFailed] = useState<null | "companion.failed" | "companion.storeFailed">(null);
    const pressing = useRef(false);
    async function open() {
      if (pressing.current) return;
      setFailed(null);
      pressing.current = true;
      try {
        const missing = absent || (await door.open({ to: "last" }) === "absent");
        if (!missing || (os !== "ios" && door.state.read() === "here")) setAsk(false);
        else if (!ask) setAsk(true);
      } catch {
        setFailed("companion.failed");
        if (!ask) setAsk(true);
      } finally {
        pressing.current = false;
      }
    }
    async function get() {
      if (pressing.current) return;
      pressing.current = true;
      try {
        if (await door.get()) setAsk(false);
        else setFailed("companion.storeFailed");
      } catch {
        setFailed("companion.storeFailed");
      } finally {
        pressing.current = false;
      }
    }
    // The other app arrived (installed from the store, say): the store question no longer fits.
    useEffect(() => {
      if (os !== "ios" && state === "here") {
        setAsk(false);
        setFailed(null);
      }
    }, [state, os]);
    const app = door.product;
    const store = { label: t(os === "ios" ? "companion.appStore" : "companion.playStore"), onPress: () => void get() };
    return (
      <>
        <Switcher kind={kind} current={mail ? "cal" : "mail"} onRail={onRail}
          label={products("products.label")}
          mail={{ word: "ohmail", label: products("products.mail"), absent: mail && absent }}
          cal={{ word: "ohcal", label: products("products.cal"), absent: !mail && absent }}
          onSwitch={(to) => { if (to === (mail ? "mail" : "cal")) void open(); }}
        />
        {ask ? (
          <Dialog open title={t("companion.title", { app })} line={os === "ios" ? (failed ? t(failed, { os }) : t("companion.failed")) : t("companion.line", { app })} keysOn="cancel"
            said={failed && os !== "ios" ? { line: t(failed, { os }), refused: true } : undefined}
            confirm={os === "ios" ? { label: error("tryAgain"), onPress: () => void open() } : store}
            second={os === "ios" ? store : undefined}
            cancel={{ label: t("companion.cancel") }} onClose={() => setAsk(false)}
          />
        ) : null}
      </>
    );
  }

  return function CompanionSwitch({ kind, onRail }: Pick<SwitcherProps, "kind" | "onRail">) {
    const available = useSyncExternalStore(offered.subscribe, offered.read);
    return available ? <OfferedSwitch kind={kind} onRail={onRail} /> : null;
  };
}
