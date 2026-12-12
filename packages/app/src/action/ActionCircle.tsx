/**
 * ACTION'S CIRCLE in the Ohbox's head, before the Screener's: the bolt and how many letters in Action are unread, in
 * Action's yellow. Gone at zero and while the switch is off; a press goes to the place.
 */
import { useActionUnread } from "@ohmail/app-logic/action";
import { Doorbell } from "@ohmail/ui/mail";
import { useFrame } from "../frame/commands.js";
import { useGroundShows } from "../frame/hidden-places.js";
import { useLocale, useText } from "../text/index.js";

export function ActionCircle() {
  return useGroundShows("action") ? <Circle /> : null;
}

function Circle() {
  const t = useText("action");
  const locale = useLocale();
  const { commands } = useFrame();
  const unread = useActionUnread();
  if (unread === null || unread === 0) return null;
  return (
    <Doorbell
      act
      icon="bolt"
      count={unread.toLocaleString(locale)}
      label={t("circle", { count: unread })}
      onPress={() => commands.go({ place: "action" })}
    />
  );
}
