import type { ComponentProps, ReactNode, KeyboardEvent } from "react";
import { PULL_KEY } from "@ohmail/app-logic/session/pull-new-mail";
import { Menu, MenuItem } from "@ohmail/ui/base";
import { SyncTrigger } from "@ohmail/ui/sync-trigger";
import { useText } from "../text/index.js";
import { useFrame } from "./commands.js";
import type { useActivityTrigger } from "./sync-activity.js";
import { SyncFooter } from "./SyncFooter.js";
export function ActivityCard({
  control,
  header,
  fromMenu,
  run,
  triggerProps,
  footer,
  children,
}: {
  control: ReturnType<typeof useActivityTrigger>;
  header: boolean;
  fromMenu?: boolean;
  run: () => void;
  triggerProps: Omit<ComponentProps<typeof SyncTrigger>, "trigger" | "phone" | "title" | "open" | "toggle">;
  footer: Omit<ComponentProps<typeof SyncFooter>, "close" | "sheet">;
  children: ReactNode;
}) {
  const { plan } = useFrame();
  const sheet = header && (plan.device === "phone" || plan.pointer === "coarse");
  const t = useText("sync");
  const { trigger, at, open, close, toggle } = control;
  return (
    <>
      {fromMenu ? (
        triggerProps.issue && (
          <span className="oh-sync-problem ob-sync-problem" role="img" aria-label={triggerProps.issue} />
        )
      ) : (
        <SyncTrigger
          trigger={trigger}
          phone={header}
          {...triggerProps}
          title={t("activity")}
          open={open}
          toggle={toggle}
        />
      )}
      <Menu
        open={open}
        portal
        kind="card"
        anchor={sheet ? undefined : header ? trigger : (at ?? undefined)}
        right={header}
        up={!header}
        returnFocus={trigger}
        onClose={close}
        label={t("activity")}
        onKey={(event) => pullShortcut(event, run)}
      >
        {fromMenu && (
          <MenuItem icon="down" onPress={close}>
            {t("collapse")}
          </MenuItem>
        )}
        {children}
        <SyncFooter {...footer} close={close} sheet={sheet} />
      </Menu>
    </>
  );
}

function pullShortcut(event: KeyboardEvent<HTMLDivElement>, run: () => void) {
  if (
    event.key.toLowerCase() !== PULL_KEY ||
    event.ctrlKey ||
    event.metaKey ||
    event.altKey ||
    event.shiftKey ||
    event.nativeEvent.isComposing ||
    event.nativeEvent.keyCode === 229
  )
    return false;
  event.preventDefault();
  if (!event.repeat) run();
  return true;
}

export type ActivitySource = {
  label: string;
  busy: boolean;
  moving: boolean;
  disabled?: boolean;
  issue?: string;
  counter?: string;
  run: () => void;
  details: (close: () => void) => ReactNode;
};
