import type { KeyProvider } from "./crypto.js";

/** The authenticated identity of one stored mail credential. */
export interface MailboxCredentialBinding {
  accountId: string;
  mailboxId: string;
  transport: "imap" | "smtp" | "graph";
  meta: unknown;
}

/** The mailbox row's binding in raw SQL (transition) or Drizzle (key rotation) spelling. */
export function mailboxCredentialSiteAssociatedData(site: string, row: Readonly<Record<string, unknown>>): string | undefined {
  if (site !== "mailbox_credentials.secret_enc") return undefined;
  const accountId = row.account_id ?? row.accountId;
  const mailboxId = row.mailbox_id ?? row.mailboxId;
  const transport = row.transport;
  if (typeof accountId !== "string" || typeof mailboxId !== "string" ||
    (transport !== "imap" && transport !== "smtp" && transport !== "graph")) {
    throw new Error("missing mailbox credential identity");
  }
  return mailboxCredentialAssociatedData({ accountId, mailboxId, transport, meta: row.meta });
}

/**
 * Stable associated data for a mailbox credential envelope. Only the connection coordinates
 * participate, so changing a non-connection marker does not strand the password.
 */
export function mailboxCredentialAssociatedData(input: MailboxCredentialBinding): string {
  const meta = (input.meta ?? {}) as Record<string, unknown>;
  const port = typeof meta.port === "number"
    ? meta.port
    : typeof meta.port === "string" && /^[0-9]{1,5}$/.test(meta.port)
      ? Number(meta.port)
      : null;
  return JSON.stringify({
    version: 1,
    accountId: input.accountId,
    mailboxId: input.mailboxId,
    transport: input.transport,
    connection: {
      host: typeof meta.host === "string" ? meta.host.trim().toLowerCase() : null,
      port,
      secure: typeof meta.secure === "boolean" ? meta.secure : null,
      user: typeof meta.user === "string" ? meta.user.trim() : null,
    },
  });
}

/** Open a mailbox credential, accepting an older unbound envelope until its next save. */
export async function decryptMailboxCredential(
  keyProvider: KeyProvider,
  row: MailboxCredentialBinding & { secretEnc: string; keyVersion: number },
): Promise<string> {
  const associatedData = mailboxCredentialAssociatedData(row);
  try {
    return await keyProvider.decrypt(row.secretEnc, row.keyVersion, associatedData);
  } catch (boundError) {
    try {
      return await keyProvider.decrypt(row.secretEnc, row.keyVersion);
    } catch {
      throw boundError;
    }
  }
}
