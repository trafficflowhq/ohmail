# Connect an iCloud mailbox

iCloud does not accept your Apple Account password from other apps. Instead you
create an **app-specific password**: a separate password just for ohmail that
you can delete at any time.

1. **Turn on two-factor authentication.** This is the extra code Apple sends to
   your iPhone or Mac when you sign in. Most Apple Accounts have it already.
2. **Create an app-specific password.** Sign in at
   [account.apple.com](https://account.apple.com/account/manage), open
   **Sign-In and Security → App-Specific Passwords**, and give it a name, for
   example `ohmail`. Apple shows the password once, in the shape
   `xxxx-xxxx-xxxx-xxxx`. Copy it now.
3. **In ohmail**, choose iCloud, enter your iCloud address (the one ending in
   @icloud.com, @me.com or @mac.com), and paste the app-specific password, not
   your Apple Account password.

**Your own domain on iCloud+?** Enter your own address, choose iCloud, and type
your @icloud.com address in **Username, if it is not the address**.

## Calendar

Calendar is part of ohmail Cloud and of servers you run yourself (the Desktop
app on its own handles mail only). In Calendar setup, choose iCloud:

- If you already connected the iCloud mailbox, pick **Use the same Apple ID**.
  Calendar then uses the mailbox's sign-in and you type nothing.
- Otherwise enter your Apple Account email and an app-specific password (with
  or without dashes).

## If it does not connect

- **You used your Apple Account password.** iCloud refuses it in other apps.
  Create an app-specific password (step 2) and use that.
- **Wrong address.** For mail, use your @icloud.com address. For Calendar, use
  the email you sign in to Apple with.
- **It worked before and now the password is refused.** Changing your Apple
  Account password deletes every app-specific password. Create a new one and
  use Sign in again.
- **Apple offers no app-specific passwords.** Two-factor authentication is off.
  Turn it on (step 1).

## Server settings

ohmail fills these in when you choose iCloud. For a manual setup:

| | Server | Port | Security |
|---|---|---|---|
| Incoming (IMAP) | `imap.mail.me.com` | 993 | SSL/TLS |
| Outgoing (SMTP) | `smtp.mail.me.com` | 587 | STARTTLS |
| Calendar (CalDAV) | `https://caldav.icloud.com/` | | |

The mail username is your full @icloud.com address.
