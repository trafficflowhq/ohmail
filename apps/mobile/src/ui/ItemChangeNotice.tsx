import type { World } from "../state/world";
import { letterChanges } from "./item-change";
import { useRef, useState } from "react";
import { View } from "react-native";
import { Copy } from "../copy";
import type { WorldActions } from "../state/live";
import { Button, Txt } from "./base";
import type { ItemChange } from "./item-change";

export function ItemChangeNotice({ change, actions }: { change: ItemChange; actions: WorldActions }) {
  const [busy, setBusy] = useState<"retry" | "discard" | null>(null);
  const running = useRef(false);
  const [failed, setFailed] = useState(false);
  const reason = change.queued
    ? Copy.draftsDiscardQueued
    : change.superseded
      ? Copy.unsavedSuperseded
      : change.reason.trim() === ""
        ? Copy.unsavedNoReason
        : change.reason;
  const run = async (kind: "retry" | "discard") => {
    if (running.current) return;
    running.current = true;
    setFailed(false);
    setBusy(kind);
    try {
      if (kind === "retry") {
        if (change.queued) await actions.retryQueued(change.id);
        else await actions.retryAbandoned(change.id);
      } else if (change.queued) await actions.discardQueued(change.key);
      else await actions.discardAbandoned(change.id);
    } catch {
      setFailed(true);
    } finally {
      running.current = false;
      setBusy(null);
    }
  };
  return (
    <View testID="item-change-notice" style={{ gap: 6, paddingTop: 6 }}>
      <Txt variant="note" tone="ink2">
        {reason}
      </Txt>
      {failed ? (
        <Txt variant="note" tone="ink2" accessibilityLiveRegion="polite">
          {Copy.liveSaveFailed}
        </Txt>
      ) : null}
      <View style={{ flexDirection: "row", gap: 8 }}>
        {change.canRetry ? (
          <Button
            label={Copy.unsavedRetry}
            variant="quiet"
            disabled={busy !== null}
            onPress={() => void run("retry")}
          />
        ) : null}
        <Button
          label={Copy.unsavedDiscard}
          variant="quiet"
          disabled={busy !== null}
          onPress={() => void run("discard")}
        />
      </View>
    </View>
  );
}

export function LetterChangeNotices({
  world,
  ids,
}: {
  world: Pick<World, "actions" | "abandoned" | "screener">;
  ids: readonly string[];
}) {
  return letterChanges(world, ids).map((change) => (
    <ItemChangeNotice key={change.id} change={change} actions={world.actions} />
  ));
}
