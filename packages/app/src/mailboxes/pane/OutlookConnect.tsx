import { useRef, useState, type ReactNode } from "react";
import { Menu, MenuItem } from "@ohmail/ui/base";
import { ActionPanel, type PanelVerb } from "@ohmail/ui/mail";
import { useText } from "../../text/index.js";

export function OutlookConnect({ add, again }: { add(): void; again?(): void }): ReactNode {
  return <MailboxActions add={add} again={again} />;
}

function MailboxActions({ add, again }: { readonly add: () => void; readonly again?: () => void }) {
  const words = useText("mailboxes");
  const [folded, setFolded] = useState<readonly string[]>([]);
  const [moreAt, setMoreAt] = useState<HTMLElement | null>(null);
  const anchor = useRef<HTMLElement | null>(null);
  anchor.current = moreAt;
  const verbs: PanelVerb[] = [
    { id: "add", label: words("connect"), icon: "plus", kind: "ink", rank: 0, onPress: add },
  ];
  if (again)
    verbs.push({
      id: "setup-again",
      label: words("setupAgain"),
      icon: "pull",
      kind: "soft",
      rank: 1,
      onPress: again,
    });
  const more = words("moreActions");
  return (
    <>
      <ActionPanel
        label={words("connect")}
        items={verbs}
        onFold={setFolded}
        folded={folded}
        more={{ label: more, behind: false, expanded: moreAt !== null, onPress: setMoreAt }}
      />
      <Menu anchor={anchor} label={more} open={moreAt !== null} onClose={() => setMoreAt(null)}>
        {verbs
          .filter((verb) => folded.includes(verb.id))
          .map((verb) => (
            <MenuItem
              key={verb.id}
              icon={verb.icon}
              onPress={() => {
                if (moreAt) verb.onPress?.(moreAt);
                setMoreAt(null);
              }}
            >
              {verb.label}
            </MenuItem>
          ))}
      </Menu>
    </>
  );
}
