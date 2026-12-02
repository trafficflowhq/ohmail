### Gmail connects with an App Password first; Sign in with Google is on paid plans

On ohmail Cloud, Sign in with Google for Gmail and Google Workspace is part of the paid plans, and the App Password stays the recommended way for everyone. A trial account sees Sign in with Google, greyed out, with the way to upgrade. Mailboxes already connected with Google keep working. When Google refuses an App Password on a work or school account, ohmail now says that its administrator may allow only Sign in with Google, or has turned App Passwords off, instead of a generic refusal.

A server you run yourself can offer Sign in with Google for Gmail with its own Google Cloud project: set `OHCAL_GOOGLE_CLIENT_ID`, `OHCAL_GOOGLE_CLIENT_SECRET` and `OHMAIL_GOOGLE_MAIL=1` ([self-host guide](docs/self-host/README.md#use-your-own-google-cloud-project)). It is not limited by plan there.
