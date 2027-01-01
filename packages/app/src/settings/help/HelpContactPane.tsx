"use client";

import { useRef, useState } from "react";
import type { MailboxFacts } from "@ohmail/app-logic/mail-state/mail-state";
import type { SupportSeed } from "@ohmail/app-logic/writing/composer-types";
import { supportContact, type SupportHost } from "@ohmail/app-logic/writing/support";
import type { PaneSheet } from "../contract.js";
import { useText } from "../../text/index.js";
import { HelpPane } from "./HelpPane.js";
import type { HelpWrite } from "./model.js";

export interface HelpContactProps {
  readonly host: SupportHost;
  readonly mailboxes: readonly MailboxFacts[] | null | undefined;
  readonly onWrite: ((seed: SupportSeed) => void) | null;
  readonly os: string | null;
  readonly copyText: (text: string) => Promise<boolean> | undefined;
  readonly sheet?: PaneSheet;
}

export function HelpContactPane({ host, mailboxes, onWrite, os, copyText, sheet }: HelpContactProps) {
  const t = useText("help");
  const [said, setSaid] = useState<{ copied?: "address" | "diag"; refused?: "address" | "diag" }>({});
  const copied = said.copied ?? null;
  const refused = said.refused ?? null;
  const { seed, canSend, href, facts } = supportContact(host, mailboxes, os, t("subject"), {
    title: t("diag"),
    app: t("dApp"),
    build: t("dBuild"),
    platform: t("dPlatform"),
    account: t("dAccount"),
    mailbox: t("dMailbox"),
    lastSync: t("dLastSync"),
    none: t("dNone"),
  });
  // A late answer from an earlier press must not undo the word of the latest one.
  const press = useRef(0);
  const copy = (what: "address" | "diag") => {
    const turn = ++press.current;
    const keep = (written: boolean) => {
      if (turn === press.current) setSaid(written ? { copied: what } : { refused: what });
    };
    try {
      const pending = copyText(what === "diag" ? seed.diag : seed.to);
      if (pending === undefined) {
        keep(false);
        return;
      }
      void pending.then(keep, () => keep(false));
    } catch {
      keep(false);
    }
  };
  const write: HelpWrite =
    canSend && onWrite !== null
      ? { kind: "compose", write: () => onWrite(seed) }
      : host.mailtoLeaves !== false
        ? { kind: "mailto", href }
        : { kind: "copy", copied, refused, copy };
  return <HelpPane model={{ write, facts, clipboard: { copied, refused, copy } }} sheet={sheet} />;
}
