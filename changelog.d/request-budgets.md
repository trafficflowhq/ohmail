### A first sync, a busy office and a returning sign-in no longer meet request limits

The server's request budgets now fit real use: a first sync over many mailboxes, several people behind one
office address, and the return from Google or Microsoft after connecting a mailbox. Renewing a sign-in and
coming back from a provider's sign-in each have their own budget, so a busy sync never holds them up. One
person's runaway app is still limited without limiting the others at the same address. When a read does
meet the limit, the apps wait the moment the server names and ask again, instead of
showing an error. On ohmail Cloud and your own server.
