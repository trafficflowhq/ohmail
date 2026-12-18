### Inboxes keep checking for new mail when app activity is unavailable

On mail servers without instant notifications, ohmail keeps checking for new mail even when it cannot tell whether an app is open. If a refresh request stalls, the worker picks it up on its next mailbox check.
