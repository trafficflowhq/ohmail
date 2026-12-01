IDS: F-287

F-287 was reviewed against the current branch and is not a product fault here. Gmail intentionally requires a provider App Password because Google does not offer the IMAP OAuth path used by this connection form. Microsoft mailbox connection offers the configured redirect OAuth path, the device-code path for servers without their own registration, and the App Password fallback. The current connection UI and failure states are covered by the focused mailbox connection tests.

The finding's original reproduction describes an installation before the Microsoft OAuth and device-code paths were available. No behavior change is needed for this branch, and adding provider OAuth or changing Gmail authentication would be a product decision outside this hardening run. A red regression test is not applicable because the reported failure is absent on the current base.

Verification: `npx vitest run packages/app/test/mailboxes/connect/form.test.tsx packages/app/test/mailboxes/connect/secret.test.tsx` — 62 passed.
