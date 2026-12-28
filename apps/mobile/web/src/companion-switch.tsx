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
    // The token marks the one press the dialog listens to: a dismissed or replaced press may no longer answer.
    const press = useRef<object | null>(null);
    function dismiss() {
      press.current = null;
      setAsk(false);
      setFailed(null);
    }
    async function handle(kind: "open" | "store") {
      if (press.current) return;
      const token = (press.current = {});
      if (kind === "open") setFailed(null);
      try {
        if (kind === "open") {
          const missing = absent || (await door.open({ to: "last" }) === "absent");
          if (press.current !== token) return;
          if (!missing || (os !== "ios" && door.state.read() === "here")) setAsk(false);
          else if (!ask) setAsk(true);
        } else {
          const opened = await door.get();
          if (press.current !== token) return;
          if (opened) setAsk(false);
          else setFailed("companion.storeFailed");
        }
      } catch {
        if (press.current !== token) return;
        if (kind === "open") {
          setFailed("companion.failed");
          if (!ask) setAsk(true);
        } else {
          setFailed("companion.storeFailed");
        }
      } finally {
        if (press.current === token) press.current = null;
      }
    }
    // The other app arrived (installed from the store, say): the store question no longer fits.
    useEffect(() => {
      if (os !== "ios" && state === "here") dismiss();
    }, [state, os]);
    const app = door.product;
    // Where opening can be retried: always on iOS, and on Android once the app reports itself installed.
    const retry = os === "ios" || state === "here";
    const store = { label: t(os === "ios" ? "companion.appStore" : "companion.playStore"), onPress: () => void handle("store") };
    return (
      <>
        <Switcher kind={kind} current={mail ? "cal" : "mail"} onRail={onRail}
          label={products("products.label")}
          mail={{ word: "ohmail", label: products("products.mail"), absent: mail && absent }}
          cal={{ word: "ohcal", label: products("products.cal"), absent: !mail && absent }}
          onSwitch={(to) => { if (to === (mail ? "mail" : "cal")) void handle("open"); }}
        />
        {ask ? (
          <Dialog open title={t("companion.title", { app })} line={retry ? (failed ? t(failed, { os }) : t("companion.failed")) : t("companion.line", { app })} keysOn="cancel"
            announceLine={retry}
            said={failed && !retry ? { line: t(failed, { os }), refused: true } : undefined}
            confirm={retry ? { label: error("tryAgain"), onPress: () => void handle("open") } : store}
            second={os === "ios" ? store : undefined}
            cancel={{ label: t("companion.cancel") }} onClose={dismiss}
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
