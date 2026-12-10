import { createRoot } from "react-dom/client";
import { EngineContext } from "@ohmail/app-logic/engine";
import { usePullNewMail, usePullSyncActivity } from "@ohmail/app-logic/session/pull-new-mail";
import { SYNC_SETTLED } from "@ohmail/app-logic/session/sync-scheduler";
import { TextProvider, useText } from "@ohmail/app/text";
import { HttpAdapter, OhmailEngine } from "@ohmail/client-engine";
import "@ohmail/tokens/design.css";
import "@ohmail/tokens/design/motion.css";
import "../../../../../packages/ui/src/base.css";
import frameEn from "../../../../../packages/app/messages/frame.en.json";
import { MailRailFoot } from "../../../../../packages/app/src/frame/MailRailMenu.js";

const engine = new OhmailEngine({ adapter: new HttpAdapter({ baseUrl: "/api" }) });

function Foot() {
  const t = useText("sync");
  const pull = usePullNewMail(undefined);
  const syncing = usePullSyncActivity(pull.available);
  return (
    <MailRailFoot
      fed={{
        account: null,
        pull: { label: t("pull"), busy: pull.pulling, syncing, onPress: pull.pull },
      }}
      notice={null}
    />
  );
}

window.addEventListener("sync-mail", () => void engine.syncOnce().catch(() => undefined));

createRoot(document.getElementById("app")!).render(
  <EngineContext.Provider value={{ engine, demo: false, serverDemo: false, sync: SYNC_SETTLED }}>
    <TextProvider locale="en" messages={frameEn} timeZone="UTC">
      <Foot />
    </TextProvider>
  </EngineContext.Provider>,
);
