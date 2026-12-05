### Import large messages without downloading file attachments

Large new messages import their headers, body text and attachment metadata first. File bytes remain on the mail server until the attachment is opened, while the original whole-message path remains in place for existing and small messages.

Outlook and Exchange invitations with a large agenda keep their event card and RSVP actions during import.

First import reads sizes and message IDs together and fetches the text sections of similar large letters in batches. Later pages reuse the folder’s message list while the server confirms its membership is unchanged.
