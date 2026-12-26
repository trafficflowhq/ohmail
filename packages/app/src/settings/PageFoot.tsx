import { useRef, useState, type ReactNode } from "react";
import { Menu, MenuItem } from "@ohmail/ui/base";
import { ActionPanel, type PanelVerb } from "@ohmail/ui/mail";
import { useText } from "../text/index.js";
import type { PaneSheet } from "./contract.js";

/** A section and its foot in their column; one under the other where the section is drawn without a column. */
export const inSheet = (sheet: PaneSheet | undefined, body: ReactNode, foot?: ReactNode): ReactNode =>
  sheet ? (
    sheet(body, foot)
  ) : (
    <>
      {body}
      {foot}
    </>
  );

/** What a section can add or do, at its page's foot. A verb without room stands behind More. */
export function PageVerbs({ label, verbs }: { label: string; verbs: readonly PanelVerb[] }) {
  const t = useText("settings");
  const [folded, setFolded] = useState<readonly string[]>([]);
  const [moreAt, setMoreAt] = useState<HTMLElement | null>(null);
  const anchor = useRef<HTMLElement | null>(null);
  anchor.current = moreAt;
  if (!verbs.length) return null;
  const more = t("moreActions");
  return (
    <>
      <ActionPanel
        label={label}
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
              label={verb.name}
              icon={verb.icon}
              disabled={verb.disabled}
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
