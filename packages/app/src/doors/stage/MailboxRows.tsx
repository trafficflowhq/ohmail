import type { ReactNode } from "react";
import { displayAddress } from "@ohmail/app-logic/text/idn";
import { SettingLine } from "@ohmail/ui/mail";
import { DoorSheet } from "./DoorSheet.js";

/** "My mailboxes.": each mailbox a row of one sheet, its state after its address, on whichever page lists them. */
export function MailboxRows({
  rows,
}: {
  rows: readonly { readonly id: string; readonly address: string; readonly tag?: string | undefined }[];
}): ReactNode {
  return (
    <DoorSheet kind="facts">
      {rows.map((row) => (
        <SettingLine key={row.id} label={displayAddress(row.address)} tag={row.tag} />
      ))}
    </DoorSheet>
  );
}
