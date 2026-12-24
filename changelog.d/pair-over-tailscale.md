### Pairing two computers over Tailscale works

Pasting another computer's Tailscale link under "Another computer" ended in "Could not reach", because the
app asked for a key that a Tailscale link does not carry and stopped before it tried. It now connects, and
checks the computer's certificate as a browser does. A link for your own network still needs the other
computer's key, and a computer you paired with its key is not paired again at that address without one until
you sign out of that pairing. If you pair the same computer at its Tailscale address instead, ohmail tells
you first that it will then know it by that address's certificate and no longer by its key. If your computer
looks up the Tailscale name and also gets its public address, as happens once a name has been used with
Tailscale Funnel, ohmail uses the Tailscale address. Reported in
[issue #1713](https://github.com/trafficflowhq/ohmail/issues/1713). On the desktop app.
