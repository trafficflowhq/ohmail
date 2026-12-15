### Safer updates and restores on your own server

At startup, the server now also rejects `OHMAIL_ORIGIN` values with dot paths
such as `/.` or `/x/..`, an empty `?` or `#`, backslashes or internal whitespace.
The update command checks free space before pulling images and waits for services
to become healthy. A database restore stops at the first SQL error and rolls back.
