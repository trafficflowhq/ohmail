### Production alert mail waits for a confirmed outage

A sync worker handing its shard to a replacement no longer triggers an immediate outage email.
Production servers wait ten minutes before emailing about a critical incident. Warnings and
short-lived incidents appear in the daily summary.
Mailboxes that need a new sign-in after a day of retries no longer trigger a sync delay alert.
