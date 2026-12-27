import { NONE, mailboxRosterOver, type ConnectWire, type MailboxesWire } from "@ohmail/app/host";
import { refusalOf } from "@ohmail/app-logic/mailboxes/connect/refusal";
import { reveal } from "@ohmail/app-logic/mailboxes/connect/secret";
import type { Answered } from "@ohmail/app-logic/mailboxes/connect/types";
import type { MailboxDTO } from "@ohmail/wire";
import type { PhoneServerPatch } from "../../src/shell/bridge-kinds";
import type { Bridge } from "./bridge";
import { bridgeFetch } from "./bridge-fetch";

const NO_ANSWER: Answered<never> = { ok: false, refusal: refusalOf(null) };

export async function readPhoneMailboxes(request: ReturnType<typeof bridgeFetch>, counts = false) {
  const response = await request(counts ? "/mailboxes?counts=1" : "/mailboxes");
  if (!response.ok) throw new Error(`Mailbox list refused (${response.status})`);
  const answer = (await response.json()) as { items?: MailboxDTO[]; service?: PhoneService | null } | null;
  if (!Array.isArray(answer?.items) || answer.items.some((row) =>
    typeof row?.id !== "string" || typeof row.address !== "string" || typeof row.status !== "string"
  )) throw new Error("The engine did not answer with a mailbox list");
  return answer.items.map((row) => answer.service === undefined ? row : { ...row, service: answer.service });
}

interface PhoneService {
  state: "ok" | "updating" | "catching_up" | "delayed";
  since: string | null;
  until: string | null;
}

export function phoneMailboxWires(bridge: Bridge, scope: string, standalone: boolean) {
  const request = bridgeFetch(bridge, scope);
  const roster = mailboxRosterOver({
    async list({ counts }) {
      if (!standalone) return readPhoneMailboxes(request, counts);
      const answer = await bridge.request("phone.mailbox", { do: "list", counts });
      if (answer.rows === undefined) throw new Error("Mailbox list unavailable");
      /* The native door takes no permission to send a password without encryption, so the form is not told to ask for one. */
      return answer.rows.map(({ plaintextServers: _known, ...row }) => row);
    },
    async resync(id) {
      const answer = await request(`/mailboxes/${encodeURIComponent(id)}/resync`, { method: "POST" });
      if (!answer.ok) throw { status: answer.status };
    },
    /* The phone's own mailbox is asked for its name where it is connected. */
    ...(standalone ? {} : {
      async answerSenderName(id: string, use: boolean) {
        const answer = await request(`/mailboxes/${encodeURIComponent(id)}/sender-name`, {
          method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ use }),
        });
        if (!answer.ok) throw { status: answer.status };
        return (await answer.json()) as { displayName?: string | null };
      },
    }),
  }, standalone, NONE);
  if (!standalone) return { mailboxes: roster, connect: NONE } as const;
  const mailboxes: MailboxesWire = {
    ...roster,
    async selfCheck(mailboxId) {
      try {
        const { checked } = await bridge.request("phone.mailbox", { do: "check", mailboxId });
        return checked === undefined ? NO_ANSWER : { ok: true, value: checked };
      } catch {
        return NO_ANSWER;
      }
    },
  };
  const connect: ConnectWire = {
    probe: NONE,
    connect: async () => NO_ANSWER,
    async edit(mailboxId, { imap, smtp, displayName }) {
      function open(leg: NonNullable<typeof imap>): PhoneServerPatch {
        const { host, port, user, pass } = leg;
        return { host, port, user, pass: reveal(pass) };
      }
      try {
        // A name-only edit dials no server: the sender name has its own phone channel.
        if (imap !== undefined) {
          const answer = await bridge.request("phone.mailbox", {
            do: "edit", mailboxId, patch: { imap: open(imap), ...(smtp ? { smtp: open(smtp) } : {}) },
          });
          if (answer.edited === undefined) return NO_ANSWER;
          if (displayName === undefined || !answer.edited.ok) return answer.edited;
        } else if (displayName === undefined) {
          return NO_ANSWER;
        }
        const named = await bridge.request("phone.name", { do: "save", mailboxId, name: displayName });
        return named.name === undefined ? NO_ANSWER : { ok: true, value: null };
      } catch {
        return NO_ANSWER;
      }
    },
    discover: NONE,
    signIn: NONE,
    localServerWait: true,
  };
  return { mailboxes, connect };
}
