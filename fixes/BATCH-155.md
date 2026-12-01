IDS: F-137

## F-137

Reloading while a calendar event is being written loses the entered event. The editor now keeps the unfinished event draft in the browser's durable UI storage and restores it when the same new-event route opens again. The stored draft is cleared when the event is closed or successfully added. A regression test covers reload-style remount recovery.
