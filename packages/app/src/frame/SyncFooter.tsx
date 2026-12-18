import { PULL_KEY } from "@ohmail/app-logic/session/pull-new-mail";
import { MenuItem } from "@ohmail/ui/base";
import { useText } from "../text/index.js";
import { useFrame } from "./commands.js";
import { fragmentOf } from "./route.js";

const MAILBOXES = { place: "settings", sub: "mailboxes", words: {}, open: null, stage: null } as const;

export function SyncFooter({
  failedBox,
  close,
  sheet,
  busy,
  run,
}: {
  failedBox?: string;
  close: () => void;
  sheet: boolean;
  busy: boolean;
  run: () => void;
}) {
  const { commands } = useFrame();
  const t = useText("sync");
  const rail = useText("rail");
  return (
    <>
      {failedBox ? (
        <MenuItem
          onPress={() => {
            close();
            commands.go({ place: "settings", sub: "mailboxes", words: { mailbox: failedBox } });
          }}
        >
          {rail("mailboxes")}
        </MenuItem>
      ) : null}
      <div className="sync-footer">
        <MenuItem
          className="sync-pull"
          icon="pull"
          shortcut={PULL_KEY}
          keyHint={sheet ? undefined : PULL_KEY}
          disabled={busy}
          onPress={run}
        >
          {t("pull")}
        </MenuItem>
        <a
          className="sync-more"
          href={fragmentOf(MAILBOXES)}
          onClick={(event) => {
            event.preventDefault();
            close();
            commands.go(MAILBOXES);
          }}
        >
          {t("moreInfo")}
        </a>
      </div>
    </>
  );
}
