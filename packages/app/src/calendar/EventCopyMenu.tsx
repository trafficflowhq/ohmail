import { useContext } from "react";
import { useModGlyph } from "@ohmail/app-logic/keys";
import { MenuItem } from "@ohmail/ui/base";
import { useText } from "../text/index.js";
import { CalendarMenu } from "./event-menu-trigger.js";
import { copyHint } from "./copy-keys.js";
import type { CalendarEventFace } from "./faces.js";

export function EventCopyMenu({
  event,
  duplicate,
  blocked,
  close,
}: {
  event: CalendarEventFace;
  duplicate: () => void;
  blocked: boolean;
  close: () => void;
}) {
  const t = useText("calendar");
  const mod = useModGlyph();
  const clipboard = useContext(CalendarMenu)?.clipboard;
  const run = (action: () => void) => () => {
    close();
    action();
  };
  const series = clipboard?.series(event);
  const cut = clipboard?.cut(event);
  return (
    <>
      <MenuItem
        icon="copy"
        disabled={blocked}
        {...(clipboard && copyHint(mod, "D"))}
        onPress={run(duplicate)}
      >
        {t("edit.duplicate")}
      </MenuItem>
      {clipboard && (
        <MenuItem
          disabled={blocked}
          {...copyHint(mod, "C")}
          onPress={run(() => clipboard.remember(event, false))}
        >
          {t("actions.copy")}
        </MenuItem>
      )}
      {series && (
        <MenuItem disabled={blocked} onPress={run(series)}>
          {t("actions.copySeries")}
        </MenuItem>
      )}
      {cut && (
        <MenuItem disabled={blocked} {...copyHint(mod, "X")} onPress={run(cut)}>
          {t("actions.cut")}
        </MenuItem>
      )}
    </>
  );
}
