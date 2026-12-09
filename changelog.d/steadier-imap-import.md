### New IMAP mailboxes import history without long pauses

INBOX and Sent make progress together during the first import. The mailbox card updates as batches arrive, and the worker keeps capacity available for incoming mail on other mailboxes.

A letter the mail server will not hand over, as Exchange does for some old items, no longer stops its folder. The rest of the folder imports, new mail keeps arriving, and that letter is tried again later.

A letter is only set aside when the server keeps refusing it while other letters still arrive, so a passing server hiccup delays nothing. A mailbox waiting on its provider now says so for the whole wait.

Mail that arrived while a folder's import was held now comes in on the next pass, ahead of the older history.

Nachrichten, die während eines angehaltenen Ordnerimports eingetroffen sind, werden beim nächsten Lauf vor älteren Nachrichten importiert.
