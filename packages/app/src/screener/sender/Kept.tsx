/**
 * A SENDER KEPT OUT, in the panel: Screened out offers Allow (to the Ohbox or to News), Spam offers Not spam (back to
 * Waiting, or to the Ohbox). Each is the model's own release, held in its undo window as 1.0.11 holds it. An install
 * that may not move this mailbox's mail draws no verb: who decides, and the way to Mailboxes.
 */
import { useRef, useState } from "react";
import { Menu, MenuItem } from "@ohmail/ui/base";
import { viewSender, type ViewRow, type ScreenerView, type SpamRow } from "@ohmail/app-logic/screener";
import { ActionPanel, type PanelVerb } from "@ohmail/ui/mail";
import { useFrame } from "../../frame/commands.js";
import { useText } from "../../text/index.js";
import { useScreener } from "../contract.js";
import { useHeldRead } from "./held-read.js";
import { decidesNote } from "./holder.js";

export function KeptPanel({ view }: { view: ScreenerView }) {
  const t = useText("screener");
  const model = useScreener();
  const read = useHeldRead(view);
  const { commands } = useFrame();
  const [folded, setFolded] = useState<readonly string[]>([]);
  const moreAt = useRef<HTMLElement | null>(null);
  const open = view.open;
  if (open === null || view.segment === "waiting") return null;
  const label = t("place.panel");
  const { role } = model;
  if (role.mode !== "organizer") {
    const note = role.mode === "pending" ? t("moveBarTitle") : decidesNote(t, role);
    return (
      <ActionPanel
        label={label}
        items={[
          { note, keep: true },
          {
            id: "mailboxes",
            label: t("readerBarOpenMailboxes"),
            rank: 0,
            onPress: () => commands.go({ place: "settings", sub: "mailboxes" }),
          },
        ]}
      />
    );
  }
  const verbs = keptVerbs(model, view.segment, [open], t);
  const note = t(view.segment === "screened" ? "place.allow" : "place.notSpam");
  const more = view.shown === "more";
  const overflow = verbs.filter((verb) => folded.includes(verb.id));
  return (
    <>
      <ActionPanel
        label={label}
        items={[{ note, yield: view.segment === "spam" }, ...verbs]}
        folded={folded}
        onFold={setFolded}
        more={{
          label: t("place.more"),
          behind: read !== null,
          expanded: more,
          onPress: (at) => {
            moreAt.current = at;
            view.show(more ? null : "more");
          },
        }}
      />
      <Menu
        open={more && (read !== null || overflow.length > 0)}
        onClose={() => view.show(null)}
        anchor={moreAt}
        label={t("place.more")}
        up
        right
      >
        {overflow.map((verb) => (
          <MenuItem
            key={verb.id}
            onPress={() => {
              view.show(null);
              if (moreAt.current) verb.onPress?.(moreAt.current);
            }}
          >
            {verb.label}
          </MenuItem>
        ))}
        {read}
      </Menu>
    </>
  );
}

export function keptVerbs(
  model: ReturnType<typeof useScreener>,
  segment: "screened" | "spam",
  rows: readonly ViewRow[],
  t: ReturnType<typeof useText>,
): (PanelVerb & { onPress: () => void })[] {
  if (model.role.mode !== "organizer") return [];
  if (segment === "screened")
    return [
      {
        id: "askAgain",
        label: t("place.askAgain"),
        kind: "soft",
        rank: 2,
        onPress: () => {
          for (const row of rows) model.askAgain(viewSender(row), "screened");
        },
      },
      ...(["ohbox", "reads", "receipts"] as const).map((dest) => ({
        id: dest,
        label: t(dest === "ohbox" ? "pileOhbox" : dest === "reads" ? "pileReads" : "pileReceipts"),
        kind: "soft" as const,
        rank: dest === "ohbox" ? 0 : 1,
        onPress: () => {
          for (const row of rows) model.allowScreened(viewSender(row), dest);
        },
      })),
    ];
  return [
    {
      id: "askAgain",
      label: t("place.toWaiting"),
      kind: "soft" as const,
      rank: 0,
      onPress: () => {
        for (const row of rows) model.askAgain(viewSender(row), "spam");
      },
    },
    {
      id: "ohbox",
      label: t("pileOhbox"),
      kind: "soft",
      rank: 0,
      onPress: () => {
        for (const row of rows) {
          if (model.notSpamToPlace) model.notSpamToPlace(row as SpamRow, "ohbox");
          else model.notSpamToOhbox(row as SpamRow);
        }
      },
    },
    {
      id: "reads",
      label: t("pileReads"),
      kind: "soft",
      rank: 1,
      onPress: () => {
        for (const row of rows) model.notSpamToPlace(row as SpamRow, "reads");
      },
    },
    {
      id: "receipts",
      label: t("pileReceipts"),
      kind: "soft",
      rank: 1,
      onPress: () => {
        for (const row of rows) model.notSpamToPlace(row as SpamRow, "receipts");
      },
    },
  ];
}
