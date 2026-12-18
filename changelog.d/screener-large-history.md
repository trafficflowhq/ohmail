### The Screener loads reliably on mailboxes with a long history

On ohmail Cloud, opening the Screener on a mailbox with a very long Sent history could fail after
nearly a minute. Saved suggestions and Apply all were then missing, and other people's sync slowed
for that minute. The Screener now reads that history once per page. On ohmail Cloud and your own
server, if a page still takes too long, the apps try again later on their own.
