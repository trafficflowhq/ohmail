### Sharing mail over Tailscale leaves your other services alone

Turning on access for your other devices, and every start after that, published ohmail on Tailscale port 443
and replaced whatever this computer already served there. ohmail now looks first. If something else uses 443,
it publishes on 8443 or the next free port and shows the full address under Settings → Devices, where Advanced
also lets you choose the Tailscale port. Turning access off removes only an entry ohmail wrote down as its own.
If ohmail is on 443 today, it stays there, so your paired devices keep working; that entry is from an earlier
version, so when you turn access off, ohmail leaves it and tells you. If it had replaced another service,
publish that service again once: ohmail notices within about a minute, and when you switch access over
Tailscale off and on again it takes another port. If a Tailscale Funnel leads to ohmail, now or later, ohmail
closes that way in and tells you, because a Funnel is open to the whole internet. It also closes it when
Tailscale runs and ohmail cannot read for a few minutes what it publishes. If you change to another Tailscale
account while ohmail runs, it publishes nothing there until you switch access over Tailscale off and on again
or start ohmail again. A device paired at an address that has changed needs a new link. On the desktop app.
Reported in
[issue #1713](https://github.com/trafficflowhq/ohmail/issues/1713).
