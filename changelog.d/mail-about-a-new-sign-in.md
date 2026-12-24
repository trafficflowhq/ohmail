### A mail about a sign-in from a new device, on your own server

With `TF_NEW_DEVICE_MAIL=1` your server mails a person when a sign-in to their account comes from a device or a
network that is new or was away for 90 days, and at the next sign-in from a network after devices were signed out from
elsewhere. It is off by default; the guides no longer promise it without the setting. A warning about a changed password
or a refused second factor that is over the hourly allowance is sent later instead of being lost. The device link in the security mails opens the right page again.
