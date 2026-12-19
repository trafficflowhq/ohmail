import { useRef, useState, useSyncExternalStore } from "react";
import { useText } from "@ohmail/app/text";
import { Dialog } from "@ohmail/ui/base";
import { Switcher, type SwitcherProps } from "@ohmail/ui/mail";
import type { ShellConfig } from "../../src/shell/bridge-kinds";
import type { OtherAppDoor } from "./other-app";
import type { PhoneSignals } from "./signals";
import { cell } from "./cells";

export function companionSwitch(
  door: OtherAppDoor, os: ShellConfig["os"], signals: PhoneSignals, offersCalendar: () => Promise<boolean>,
) {
  const mail = door.product === "ohmail";
  const offered = cell(mail);
  if (!mail) {
    let revision = 0;
    const refresh = async () => {
      const current = ++revision;
      const available = await offersCalendar().catch(() => false);
      if (current === revision) offered.set(available);
    };
    void refresh();
    signals.wake.subscribe((why) => { if (why === "foreground") void refresh(); });
    signals.online.subscribe(() => { if (signals.online.read()) void refresh(); });
  }

  return function CompanionSwitch({ kind, onRail }: Pick<SwitcherProps, "kind" | "onRail">) {
    const available = useSyncExternalStore(offered.subscribe, offered.read);
    const products = useText("frame");
    const t = useText("phoneSettings");
    const state = useSyncExternalStore(door.state.subscribe, door.state.read);
    const [ask, setAsk] = useState(false);
    const [failed, setFailed] = useState(false);
    const pressing = useRef(false);
    async function open() {
      if (pressing.current) return;
      setFailed(false);
      pressing.current = true;
      try {
        if (state === "absent" || await door.open({ to: "last" }) === "absent") setAsk(true);
      } catch {
        setFailed(true);
        setAsk(true);
      } finally {
        pressing.current = false;
      }
    }
    async function get() {
      if (pressing.current) return;
      pressing.current = true;
      try {
        if (await door.get()) setAsk(false);
        else setFailed(true);
      } catch {
        setFailed(true);
      } finally {
        pressing.current = false;
      }
    }
    if (!available) return null;
    const app = door.product;
    return (
      <>
        <Switcher kind={kind} current={mail ? "cal" : "mail"} onRail={onRail}
          label={products("products.label")}
          mail={{ word: "ohmail", label: products("products.mail"), absent: mail && state === "absent" }}
          cal={{ word: "ohcal", label: products("products.cal"), absent: !mail && state === "absent" }}
          onSwitch={(to) => { if (to === (mail ? "mail" : "cal")) void open(); }}
        />
        {ask ? (
          <Dialog open title={t("companion.title", { app })} line={t("companion.line", { app })} keysOn="cancel"
            said={failed ? { line: t("companion.failed"), refused: true } : undefined}
            confirm={{ label: t(os === "ios" ? "companion.appStore" : "companion.playStore"), onPress: () => void get() }}
            cancel={{ label: t("companion.cancel") }} onClose={() => setAsk(false)}
          />
        ) : null}
      </>
    );
  };
}
