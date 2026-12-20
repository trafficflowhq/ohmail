### The desktop app looks for updates every hour

The desktop app checked for a new release when it started and then once a day, so a window left open
could miss a fix for a whole day. It now asks every hour while it is open. How often it tells you about the
same release does not change, an offer stays on screen while the app checks again, and a release whose
download failed is fetched again the next day, or at once when you press Retry.
