import type { ReactNode } from "react";
import { Avatar, Button, Spinner, mailContextTrigger, type Point } from "../../base/index.js";
import { useDescriptionWords } from "../../base/DescriptionWords.js";
import type { IconName } from "../../icons/Icon.js";
import { RailEntry } from "./RailEntry.js";
import "./rail-foot.css";
import "./sync-trigger.css";

/** A quiet icon at the end of the account's line: the command palette, the light and dark switch. */
export interface RailFootTool {
  /** A steady seat for this tool: when the sign changes the same button keeps the focus. */
  id?: string;
  icon: IconName;
  /** Its name, with its key where it has one: "Command palette · Ctrl K". */
  label: string;
  keyHint?: string;
  onPress?: () => void;
  /** The dialog it opens stands open: the button then says dialog and its open state. Left out: no popup is said. */
  dialogOpen?: boolean;
}

export interface RailFootProps {
  /** The one notice slot. */
  notice?: ReactNode;
  /** Pull new mail: its arrow moves during a pull or background sync. */
  pull?: {
    label: string;
    keyHint?: string;
    keyShown?: boolean;
    busy?: boolean;
    syncing?: boolean;
    onPress?: () => void;
  };
  /** The account: its circle, its name, and one line under it (how many mailboxes). Left out while nobody is known: the tools stand alone. */
  account?: {
    name: string;
    /** What the circle's colour comes from. */
    address: string;
    note: string;
    /** The pointer's hint: where a press leads. */
    title: string;
    loading?: boolean;
    current?: boolean;
    onPress?: () => void;
    onMenu?: (at: Point | Element, opener: HTMLElement) => void;
  };
  tools?: readonly RailFootTool[];
}

/** The rail's foot: the one notice, Pull new mail, the account with its two quiet tools. */
export function RailFoot({ notice, pull, account, tools }: RailFootProps) {
  const said = useDescriptionWords(account && account.title !== account.note ? account.title : undefined);
  return (
    <div className="oh-railfoot">
      {notice}
      {pull ? (
        <div className="oh-railfoot-tools">
          <RailEntry
            kind="tool"
            icon="pull"
            keyHint={pull.keyHint}
            keyShown={pull.keyShown}
            busy={pull.busy}
            syncing={pull.syncing}
            title={pull.label}
            onPress={pull.onPress}
          >
            {pull.label}
          </RailEntry>
        </div>
      ) : null}
      <div className="oh-railfoot-line">
        {account ? (
          <button
            type="button"
            className="oh-control oh-railfoot-account"
            {...said.attrs}
            data-tip={account.title}
            aria-label={[account.name, account.note, account.address]
              .filter((part, index, all) => part !== "" && all.indexOf(part) === index)
              .join(" · ")}
            aria-current={account.current ? "page" : undefined}
            onClick={account.onPress}
            {...mailContextTrigger(account.onMenu)}
          >
            <Avatar name={account.name} address={account.address} size="s" />
            <span className="oh-railfoot-who">
              <b className="oh-railfoot-name">{account.name}</b>
              <span className="oh-railfoot-note">{account.note}</span>
            </span>
            {account.loading && <Spinner />}
            {said.words}
          </button>
        ) : null}
        {tools?.length ? (
          <span className="oh-railfoot-end">
            {tools.map((tool) => (
              <Button
                key={tool.id ?? tool.icon}
                kind="quiet"
                size="s"
                icon={tool.icon}
                label={tool.label}
                shortcutHint={tool.keyHint}
                onPress={tool.onPress}
                opens={tool.dialogOpen === undefined ? undefined : "dialog"}
                expanded={tool.dialogOpen}
              />
            ))}
          </span>
        ) : null}
      </div>
    </div>
  );
}
