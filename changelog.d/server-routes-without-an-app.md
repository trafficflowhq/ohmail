### For scripts on your own server: six unused routes are gone, 33 more go after 6 January

This is only for you if a script of yours calls your own server or ohmail Cloud. No ohmail app calls any of these routes, and none ever did in the versions we searched. Nothing in your database is removed.

**Gone now.** These six answer 404. What to ask instead:

- `GET /files` listed every file of an account, what older release notes call Files. Ask `GET /messages/:id/attachments`, letter by letter.
- `POST /files/download-all` packed files from many letters into one archive. `POST /messages/:id/attachments/download-all` does it for one letter.
- `GET /attachments/:id/meta` described one file. The list of its letter, `GET /messages/:id/attachments`, holds the same.
- `GET /views/power-through` handed out new letters one at a time, what older release notes call Power Through. Ask `GET /messages?view=new_for_you`.
- `GET /views/focus-reply` listed the letters parked for an answer. Ask `GET /triage?state=reply_later`.
- `POST /threads/:id/rename` gave a conversation another subject. There is no other way; the subjects already given stay.

**Announced.** These 33 stay for now, because our documents or an older changelog mention what they serve. They answer as before, with two more headers, `Deprecation` and `Sunset`, that name the date. The first release after 6 January 2027 no longer has them. What you stored through them stays in your database.

- **Workflows** (`/workflows`, `/workflow-runs`, `/workflows/proposals`): the routes go, and with them the part of the server that runs workflows. A workflow you set up on your own server stops then. Rules under Settings › Rules file mail on their own; there is no other replacement.
- **Contacts and notes** (`/contacts`, `/contacts/:id/notes`, `/threads/:id/notes`, `/notes/:id`): the people you let in stay known, and the apps show contact cards as before. The names and notes a script added are then only in your database.
- **Snippets** (`/snippets`): the texts are then only in your database.
- **Knowledge base** (`/kb`): the entries are then only in your database, and AI drafts no longer read them.
- **Notification rules** (`/notify-rules`): nothing acts on them today. The ones you have stay in your settings and go on travelling with your mailbox.
- **Merging conversations** (`POST /threads/merge`): ohmail goes on joining letters into conversations by itself. Conversations you merged stay merged.
