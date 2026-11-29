import { useEffect, useMemo, useRef, useSyncExternalStore } from "react";
import { router, useRootNavigationState } from "expo-router";
import { accessLock } from "../net/access-lock";
import { onNetworkChange } from "../net/network-door";
import type { ConnectedSession } from "../net/pairing";
import { calendarAdmits, calendarNative, mailWidgetFreshness, publishMailWidget, watchWidgetAdmission, widgetRevision } from "./calendar-native";
import { mailWidgetRecord } from "./mail-widget-projection";
import { hasMailWidgetLink, watchMailWidgetLinks } from "./opened";

/** The installed mail screens use their own session and the same local projection as the web shell. */
export function NativeMailWidgets({ session, settled }: { session: ConnectedSession; settled: boolean }) {
  const native = useMemo(calendarNative, []);
  const navigation = useRootNavigationState()?.key;
  const revision = useSyncExternalStore(watchWidgetAdmission, widgetRevision, widgetRevision);
  const last = useRef<{ revision: number; key: string } | null>(null);
  const instance = session.profile.id;
  useEffect(() => {
    if (!native || !navigation || !calendarAdmits(instance) || accessLock() !== null) return;
    return watchMailWidgetLinks(({ generation, action }) => {
      if (!calendarAdmits(instance) || accessLock() !== null) return false;
      const target = native.mailTarget(instance, generation, action);
      if (!target) return;
      if (action === "ohbox") router.navigate("/(tabs)");
      else if (action === "screener") router.navigate("/(tabs)/screener");
      else if (action === "reads") router.navigate("/(tabs)/reads");
      else if (action === "receipts") router.navigate("/(tabs)/receipts");
      else if (action === "later") router.push({ pathname: "/triage", params: { pile: "replyLater" } });
      else if (session.engine.read().get("message", target)) {
        router.push({ pathname: "/message/[id]", params: { id: target, member: "thread" } });
      } else if (!settled) return false;
    });
  }, [instance, native, navigation, revision, session, settled]);
  useEffect(() => {
    if (!native || !settled || !calendarAdmits(instance) || accessLock() !== null) return;
    let stillHere = true;
    const publish = async () => {
      if (hasMailWidgetLink() || !calendarAdmits(instance) || accessLock() !== null) return;
      const details = await native.mailDetailsWanted(instance).catch(() => false);
      if (!stillHere || hasMailWidgetLink() || !calendarAdmits(instance) || accessLock() !== null) return;
      const record = mailWidgetRecord(session.engine.read(), details);
      const freshness = mailWidgetFreshness(session.engine.freshness().asOf);
      const key = JSON.stringify([record, freshness]);
      if (last.current?.revision === revision && last.current.key === key) return;
      const kept = await publishMailWidget(instance, record, freshness).catch(() => false);
      if (stillHere && kept) last.current = { revision, key };
    };
    const unsubscribe = session.engine.subscribe(publish);
    const offNetwork = onNetworkChange(publish);
    publish();
    const timer = setInterval(publish, 60_000);
    return () => { stillHere = false; unsubscribe(); offNetwork(); clearInterval(timer); };
  }, [instance, native, navigation, revision, session, settled]);

  return null;
}
