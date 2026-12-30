# ohmail on a VPS, from nothing

One rented box, one compose file, one domain. This guide assumes nothing but
the ability to open a terminal and paste commands. If you already own a Linux
machine with Docker, start at step 2.

A note on state before you spend an afternoon: the stack pulls prebuilt
images from `ghcr.io/trafficflowhq`. If step 5's pull answers "not found",
that tag's images have not finished publishing — pin `OHMAIL_IMAGE_TAG` to
the previous release, or build them from source; everything else here
stands.

## 1. Get a box

Any small VPS from any provider. What matters:

- 2 GB of memory and 20 GB of disk are comfortable. The stack is seven
  containers, most of them idle most of the time.
- Ports 80 and 443 reachable from the internet (the default on a VPS).
- A recent Ubuntu or Debian is the well-trodden path; anything that runs
  Docker works.
- **x86_64 or arm64, either one.** Every image in the stack is published for
  both, so an Ampere or Graviton instance — usually the cheaper row on the
  price list — runs the same commands with nothing to change; `docker pull`
  reads your architecture out of the image itself. Same for a Raspberry Pi 4
  or 5 or an Asahi Mac if the box in the closet is what you are using
  (`uname -m` prints `x86_64` or `aarch64`; a 32-bit Pi OS is the one thing
  that will not work). Read the arm64 note in
  [README.md](./README.md#where-this-stands) first — from 0.13.3 on those
  images are built AND booted on arm64 hardware every release, earlier ones
  were only built, and nobody has run any of them for a week of real mail.

## 2. Point a domain at it

Pick the address your household will type — `mail.example.com` reads well —
and create a DNS **A record** pointing it at the box's IP address (and an
AAAA record if the box has IPv6). That is all: the stack obtains and renews
its TLS certificate itself once the name resolves to the box.

Browsers require an https origin for the features ohmail uses (secure
cookies, passkeys), and the server refuses to run without one — so a fixed
address of some kind is a prerequisite. A public domain is the simplest, and
if you don't own one, buy a cheap one.

**If you would rather the install were not on the public internet at all**,
you do not need a public domain: a name only your own network resolves works
just as well, and the stack issues its own certificate for it. Read
[Private self-hosting, and ohmail over Tailscale](#private-self-hosting-and-ohmail-over-tailscale)
below, then come back to step 3 — the rest of this guide is unchanged.

## 3. Install Docker

On the box, as root:

```sh
curl -fsSL https://get.docker.com | sh
```

That is Docker's own convenience installer and includes the compose plugin.
Check `docker compose version` and use a current release (tested with 2.40.3),
as the health wait needs `--wait-timeout` from Compose 2.17.0 or later.

## 4. Get the stack and configure it

```sh
git clone --branch main https://github.com/trafficflowhq/ohmail
cd ohmail/deploy/selfhost
cp .env.example .env
chmod 600 .env
```

Open `.env` in an editor. Five values are required, and a public domain
needs a sixth; the file documents every
one beside where you type it, and everything not marked required has a
working default. The five:

- **`OHMAIL_ORIGIN`** — the address from step 2, scheme and host only:
  `https://mail.example.com`. This value derives the cookie host and the
  passkey identity; changing it later signs everybody out, so pick the name
  you mean to keep.
- **`POSTGRES_PASSWORD`** — the database password. URL-safe characters only.
- **`TF_KEK_V1`** — the key that encrypts mailbox credentials at rest.
  Generate it with `openssl rand -hex 32`. **Copy this value somewhere safe
  now** — a password manager is fine. Losing it means every connected
  mailbox has to be re-entered. See [BACKUP.md](./BACKUP.md).
- **`RUSTFS_ROOT_PASSWORD`** — the attachment-staging store's credential.
  `openssl rand -hex 24`. It never leaves the box, but pick a real value.
- **`TF_ORGANIZER_INSTALL_ID`** — this install's organizer identity, the name
  its claim carries inside each connected mailbox (`ohmail/_meta`). That claim
  is how every ohmail — this server, the hosted service, a desktop install —
  agrees on who organizes a mailbox, so the name must be unique to this
  install. Generate it once, `echo "ohmail-selfhost:$(openssl rand -hex 6)"`,
  and never change it: a changed name makes the server read its own previous
  claims as a stranger's, and every mailbox waits for another "Organize here".
- **`OHMAIL_BIND=0.0.0.0`** — on this guide's VPS with a public domain, the
  front door must listen on every interface so the certificate authority and
  your browser can reach ports 80 and 443. The file's default, `127.0.0.1`,
  answers nobody outside the box: the domain stays dark and no certificate is
  issued. (A private install binds one private address instead; see
  [Private self-hosting](#private-self-hosting-and-ohmail-over-tailscale).)

Two optional blocks worth deciding now:

- **Outbound mail.** By default, product mail (address verification,
  password resets) lands in a bundled sink — viewable, delivered
  nowhere. Its little web UI listens only on the box itself, so from your
  own computer open a tunnel first, then browse `http://localhost:8025`:

  ```sh
  ssh -L 8025:127.0.0.1:8025 root@mail.example.com
  ```

  To deliver for real, set `SMTP_URL` to a relay you have and `MAIL_FROM`
  to the sender address — **both together**: with only one of them set,
  the other keeps its bundled default, and mail would go out from the
  placeholder sender `ohmail@selfhost.example`. Set `TF_NEW_DEVICE_MAIL=1`
  as well if people should get a mail when a sign-in to their account comes
  from a device or a network that is new or was away for 90 days, and at the
  next sign-in from each network after devices were signed out from elsewhere.
  The server knows a browser by its network, so two browsers behind one address
  count as one, and it sends at most five such mails an hour.
- **Mail server on your own LAN?** If the mailbox you'll connect lives at a
  private address (a NAS, a home mail server), set
  `TF_PROBE_ALLOW_PRIVATE=1` — private-network targets are refused by
  default, both when you add the mailbox and on every sync afterwards, so
  this has to be set on **both** the `api` and the `organizer`. The bundled
  compose file sets it on both from the one value. If that server also has
  no TLS, you will additionally confirm the connection-security notice when
  you add the mailbox; plaintext IMAP is never used without that consent, and
  only while the server's name points at an address on your own network.

  If it has TLS on a certificate from your own authority (a self-signed one
  included), make the stack trust that authority instead: put its root
  certificate beside `docker-compose.yml` as `mail-ca.pem` and add a
  `docker-compose.override.yml`, which compose reads on its own:

  ```yaml
  services:
    api:
      environment:
        NODE_EXTRA_CA_CERTS: /etc/ohmail/mail-ca.pem
      volumes:
        - ./mail-ca.pem:/etc/ohmail/mail-ca.pem:ro
    organizer:
      environment:
        NODE_EXTRA_CA_CERTS: /etc/ohmail/mail-ca.pem
      volumes:
        - ./mail-ca.pem:/etc/ohmail/mail-ca.pem:ro
  ```

  Then `docker compose up -d`. The certificate still has to name the host you
  type into the mailbox form.
- **Push distributor on your own LAN?** The mobile app can register a
  UnifiedPush endpoint so this server wakes the phone when mail arrives — a
  signal with no subject, no sender and no count in it. By default the
  endpoint must be `https` and must resolve to a public address, because the
  organizer POSTs to it unattended for as long as the registration lives. If
  your distributor is on the LAN (an `ntfy` beside this server), set
  `TF_PUSH_ALLOW_PRIVATE=1`. It is a **separate** switch from
  `TF_PROBE_ALLOW_PRIVATE` on purpose — that one is about a mail server whose
  address you entered and this install checked, this one is about an endpoint
  a phone registered — and it too has to be set on **both** the `api` and the
  `organizer`: the first accepts the registration, the second dials it.
- **Want the phone to actually ring?** Generate this install's own VAPID
  keypair:

  ```sh
  node ../../scripts/vapid-keygen.mjs
  ```

  Without Node on this machine, Docker runs the same file:

  ```sh
  docker run --rm -i node:22 node --input-type=module - < ../../scripts/vapid-keygen.mjs
  ```

  Paste `TF_VAPID_PUBLIC_KEY` and `TF_VAPID_PRIVATE_KEY` into `.env`. The app
  hands the public key to your phone's distributor when it registers, and the
  distributor's connector then renders only wakes signed with the private half
  — so without a keypair a phone can register but nothing it receives will
  wake it. The public key goes to both services; the private key stays on the
  `organizer`, which is the only process that signs.

  Generate your own. Never copy another install's pair — whoever holds a
  private key can send wakes the matching phones accept. `node
  ../../scripts/vapid-keygen.mjs --check` verifies what you set, including whether
  the two halves are really a pair; a mismatch is the one failure nothing else
  reports, because phones register normally and simply never ring.

  Leave both empty and encrypted wakes are off: mail still arrives, the app
  still syncs when you open it, and a raw consumer still gets the plain wake.
  Set them wrong and the organizer sends nothing at all rather than let the
  working half hide the mistake.

## 5. Start it

```sh
docker compose up -d --wait --wait-timeout 600
```

The first start pulls the images, creates the database, and applies the
schema. Watch it settle with `docker compose ps`. What a good boot looks
like, within a couple of minutes:

- `web`, `api`, `organizer`, `db`, `rustfs`, `mailpit`, `proxy` — `running (healthy)`
- `rustfs-init` — gone from `ps`, or `Exited (0)` in `docker compose ps -a`:
  it runs once to create the staging bucket and is supposed to exit.

## 6. Create the first account

The server mints a one-time setup token on first boot and prints it once,
to the API service's log. Reading that log is the proof you control the
box — that is the whole ceremony, and it is why there is no default password
anywhere.

```sh
docker compose logs api
```

Look for the fenced block:

```
──────────────────────────────────────────────────────────────────────
  FIRST-RUN SETUP

  No account exists on this server yet. ...
      <the token>
  ...
──────────────────────────────────────────────────────────────────────
```

The token works once and expires; restarting the API service
(`docker compose restart api`) retires it and prints a fresh one, so a lost
token costs nothing. After a restart the retired block is still in the log
above the new one — read the **newest** block, most conveniently with
`docker compose logs api | tail -40`.

Now open `https://mail.example.com` in a browser. A fresh server greets you
with its setup page ("Set up your ohmail server" — it is also directly at
`/setup`): paste the token, choose your email address, name and password,
and the page creates the first account and walks straight on — a passkey or
an authenticator app, your recovery codes, then your first mailbox. Every
account on the server has a second factor, including yours.

The setup page only exists while the server has no accounts; once yours is
created, the address serves the ordinary sign-in.

**Your origin is yours.** A self-hosted install serves the application and
nothing else — no ohmail marketing page, no pricing, and none of the
ohmail.app legal pages. `/privacy`, `/imprint`, `/subprocessors` and `/de`
answer 404 on your server, deliberately: those documents describe the Swiss
company that operates ohmail.app, its hosting and its subprocessors, and none
of that is true of a box you run. Your users see your sign-in page at your
address, and the privacy notice your install owes them is yours to write.

## 7. Connect your first mailbox

Sign in and add a mailbox: pick your provider (Gmail and the other named
ones fill in the servers), then the address and the password. Plain facts
about providers:

- Most providers work with the address and either your password or an "app
  password", generated in the provider's own security settings. Gmail takes
  only an App Password, and Google offers one once 2-Step Verification is on:
  [connect-gmail.md](../connect-gmail.md) has the steps.
- **Microsoft 365 / Exchange Online** signs in with OAuth instead of a
  password, and needs a one-time app registration on the Microsoft side.
  Skip this entirely unless you have such a mailbox. There are two ways in
  and `.env.example` documents both:
  - `MS_OAUTH_*` — **your own registration.** A confidential app with a
    client secret, and a redirect URI pointing at your origin (the block
    gives the exact URL to register, byte for byte).
  - `MS_DEVICE_CLIENT_ID` — **the device-code flow.** A public app with no
    secret and **no redirect URI at all**, which is why it works on a
    hostname Microsoft has never heard of. Connecting shows a short code;
    you enter it at `microsoft.com/devicelogin` on any device, approve the
    sign-in, and Microsoft issues the access straight to your server.
    Nothing about the exchange passes through ohmail.
    Two things to get right: **"Allow public client flows" = Yes** in the
    registration (without it the flow fails and says only
    `unauthorized_client`), and set the variable on **both** the `api` and
    the `organizer` service — the api runs the sign-in, the organizer
    renews the access afterwards, and a refresh token can only be renewed
    by the app that issued it.

  Set either, or neither. With both set the app uses your own registration.
- A mail server on your own LAN needs the probe allowance from step 4.

## Calendar

The bundled compose file turns Calendar on for the server. For calendars on
your own network, set `OHCAL_ALLOW_PRIVATE=1` in `.env`; this allows every
account on the server to reach that network, including without TLS. See
[Calendar](./README.md#calendar) for the supported connections and the trust
this setting requires.

## 7b. Screener suggestions and reply drafts (optional)

Both are off until you configure a model, and the install works without one:
the Screener still holds first contact, rules still file mail, and search
still works. `TF_AI_PROVIDER` in `.env` picks the provider — `anthropic`,
`openai`, `opencode-go` or `ollama` — each with its own variable beside it
(`OHMAIL_OPENAI_API_KEY` and its like; `.env.example` says why the prefix).
For Anthropic one line is enough, as before:

```
ANTHROPIC_API_KEY=sk-ant-…
```

Requests go to the provider you name, under your own key and billed to your
account; leave it all unset and the AI surfaces say they are unconfigured
rather than failing oddly. A model server you run yourself (Ollama) has no
default address and needs `TF_AI_ALLOW_PRIVATE=1` to be reached on a private
address or over plain http. `.env.example` lists every variable, and
[README.md](./README.md#screener-suggestions-and-reply-drafts) has the details
and the desktop app's options.

## 8. Your household

The server never opens signup to strangers: the first account came from box
control, and every later account arrives by invitation. Inviting someone
takes a minute and no command line:

1. Open **Settings → Invites** and make an invite link — name who it is for
   if you like.
2. Hand the link over: let them scan the QR with their phone camera, or
   copy the link and send it however you normally reach them. It works
   once and expires after seven days.
3. They open it, choose their email address, name and password, and the
   same guided setup you went through carries them on — second factor,
   recovery codes, their own mailbox.

Each person gets their own account: their own sign-in, their own mail.
The Invites page lists the invites still open and lets you revoke one that
went astray — a revoked or expired link stops working, and you make
a new one. Treat an invite link like a key to the house: send it over a
channel you trust, because opening it is all it takes to claim the account.

## 9. Back it up now, not someday

The short version — [BACKUP.md](./BACKUP.md) has the reasoning, the exact
script, and the restore drill. A five-line script at
`/usr/local/bin/ohmail-backup` (from BACKUP.md — it keeps the dump private
and refuses to leave a good-looking file behind when the dump failed), and
one cron line:

```sh
# /etc/cron.d/ohmail-backup — nightly dump at 03:10, then copy it off the box
10 3 * * * root /usr/local/bin/ohmail-backup
```

Copy the dump **off the box** (scp, rclone, anything) and keep your `.env`
— above all the `TF_KEK_V1` line — somewhere that is not this machine. A
backup on the same disk dies with the disk.

## 10. Updates

[Back up the database](BACKUP.md) and save your `.env` before each update.
Read the one-time steps below first if you have an older install. From
`deploy/selfhost` on the release branch (`main`), with the stack running:

```sh
git pull --ff-only && bash check-space.sh &&
  docker compose pull && docker compose up -d --wait --wait-timeout 600
```

Keep at least 5 GiB free on each data filesystem. This allows roughly
3 GiB for image pulls and 2 GiB for database migrations on a shared disk.
Large databases may need more. At 90% usage on disks up to 64 GiB, the
check warns but lets you proceed if you have enough free space. Check
the Docker host too if images live on another disk. To free space,
run `docker image prune -a` to remove all images no container uses, including
old release images. Never delete a data volume to make room.

If the check cannot find a single data mount for each service, or you use
external storage or still run MinIO, check space by hand before skipping
the check and running the last line on its own.

If the API logs say “OHMAIL_ORIGIN must be a bare origin”, remove any path,
query or fragment from `OHMAIL_ORIGIN` in `.env` and repeat step 5.

If startup fails or the ten-minute wait ends, check `docker compose ps -a`
and the logs of the failed service. Fix the cause and repeat the startup
command from step 5. The API checks migrations on each boot.

If the error was “address already in use” or “port is already allocated”,
free port 80 or 443 and make the proxy new. Its old container would start
without a published port:

```sh
docker compose up -d --force-recreate --wait proxy
docker compose port proxy 443
```

The second command prints the address the site answers on.

Confirm sign-in and new mail before discarding the backup.

To stay on a release, set `OHMAIL_IMAGE_TAG=<released tag>` in `.env`. Not
`latest`: its three images can skew for a moment while a release publishes.

The server applies any schema changes at boot, before it starts listening.

**One-time, updating an install created before the organizer identity was
required:** newer compose files refuse to start without
`TF_ORGANIZER_INSTALL_ID` in `.env` (the refusal names the variable). Mint
it once and keep it forever:

```sh
echo "TF_ORGANIZER_INSTALL_ID=ohmail-selfhost:$(openssl rand -hex 6)" >> .env
```

It is this install's name in every connected mailbox's `ohmail/_meta`
claim. Older stacks ran under a shared default name; after this update each
already-connected mailbox may ask for one "Organize here" confirmation, and
then stays organized under the install's own name.

**One-time, updating an install created while the staging store was MinIO:**
the bundled store is now RustFS. Your `.env` needs no edit: the compose file
reads `MINIO_ROOT_PASSWORD` (and `MINIO_ROOT_USER`) when
`RUSTFS_ROOT_PASSWORD` (and `RUSTFS_ROOT_USER`) are unset, so you can rename
the lines whenever you like. The new store starts empty. It only ever holds
attachments on their way into a message you are sending, so the one thing
this can affect is a message whose attachment was uploaded before the update
and sent after it. That send is refused because the attachment could not be
read, and trying again does not help: attach the file again. Then remove the
old store's container and its data:

```sh
docker compose up -d --remove-orphans
docker volume rm ohmail_minio_data
```

The volume is named after the project, `ohmail` unless `OHMAIL_PROJECT` in
`.env` says otherwise; `docker volume ls` shows it.

**One-time, if you keep your own compose file:** the proxy's configuration
moved into `proxy/` beside the compose file, and the proxy mounts that
directory. Replace its `Caddyfile`, `routes.caddy` and `proxy-entrypoint.sh`
mounts with the one line below, or the update leaves the proxy without a
configuration. Take the `ohmail.proxy-config` label from the bundled file too,
with each update: it changes whenever `proxy/` does, and that is what makes
`docker compose up -d` restart the proxy on the new configuration.

```yaml
      - ./proxy:/etc/caddy:ro
```

**One-time, updating an install behind your own terminator
(`OHMAIL_EXTERNAL_TLS`):** set `OHMAIL_TLS_TERMINATOR` in `.env` before you
update, because the proxy and the api no longer start without it.
`OHMAIL_TLS_TERMINATOR=gateway` keeps what an empty value did, and is right
only for a terminator on this box that sets `X-Forwarded-For`; "Behind a
terminator you already run" below has the other two settings.

`gateway` needs this checkout's `proxy/` and images of the same release
together: an api from an earlier release refuses it as "a word, not an
address" and does not start. So while `OHMAIL_IMAGE_TAG` pins an earlier
release, to stay on it or while a new release's images are still
publishing, write the gateway's own address instead: the `Gateway` that
`docker network inspect ohmail_default` (your `OHMAIL_PROJECT` in place of
`ohmail`) shows, followed by `/32`. Every version reads an address the same
way. Change it to `gateway` once the images catch up: a network that
`docker compose down` removes can come back on another address, and then
every visitor would share one.

**One-time, if you keep your own compose file or run another proxy in front
of the api:** the api takes a visitor's address only from the proxies named
in `TF_TRUSTED_PROXIES`. The bundled compose file sets it to its own proxy
service, `proxy`. Without it every visitor shares the proxy's address: five
wrong passwords from anyone lock that account for everyone, one signup limit
covers the whole server, and the sign-in history names nobody. The api log
says so once, as `forwarded_header_from_untrusted_peer`. Add the line to the
`api` service, naming your proxy if it is not the bundled one:

```yaml
      TF_TRUSTED_PROXIES: ${TF_TRUSTED_PROXIES:-proxy}
```

Only name a proxy that writes the visitor's address into `X-Forwarded-For`
and replaces whatever the visitor sent, and name the proxy itself rather than
a network where you can: any peer inside a named range may choose its own
address.

**One-time, if you keep your own compose file and run behind your own
terminator (`OHMAIL_EXTERNAL_TLS`):** take the proxy's `entrypoint:` line and
its `./proxy` mount from the bundled file, give both the `proxy`
and the `api` service these two lines, and leave nothing after the `:-`, since
a default there is a range the proxy trusts for every visitor:

```yaml
      OHMAIL_EXTERNAL_TLS: ${OHMAIL_EXTERNAL_TLS:-}
      OHMAIL_TLS_TERMINATOR: ${OHMAIL_TLS_TERMINATOR:-}
```

`TF_TRUSTED_PROXIES` names the proxy alone on this door too. Without the
entrypoint the proxy trusts no terminator: every visitor shares one address,
and the api log says so once as `forwarded_address_collapsed`.

## Private self-hosting, and ohmail over Tailscale

Everything above assumes a public domain. It does not have to be. ohmail has
no opinion about your hostname and needs nothing inbound from the internet,
so the whole install can live on a private network — a Tailscale tailnet, a
WireGuard network, or a LAN with its own DNS — reachable only by your own
devices.

Two things change. Nothing else in this guide does.

### 1. The address, and the certificate for it

Put the private name in `OHMAIL_ORIGIN` and set `OHMAIL_TLS_INTERNAL=1`:

```
OHMAIL_ORIGIN=https://ohmail.your-tailnet.ts.net
OHMAIL_TLS_INTERNAL=1
```

**Do not leave `OHMAIL_TLS_INTERNAL` empty on a private name.** Without it
Caddy treats the name like a public domain, asks Let's Encrypt for a
certificate it can never issue, and retries for **thirty days** while your
site serves no TLS at all. With it, Caddy issues the certificate from its own
CA on the box — no public certificate authority is contacted, and nothing
about the install is announced anywhere.

**On a `ts.net` name the empty setting fails differently, and worse.** Caddy
recognises Tailscale's own domain and, before it considers ACME at all, tries
to fetch the certificate from a `tailscaled` running *inside the proxy
container* — where there is none, because Tailscale runs on the host. Every
handshake then fails, and the error names a missing Unix socket
(`/var/run/tailscale/tailscaled.sock`), which reads like a broken Tailscale
install rather than a certificate setting. `OHMAIL_TLS_INTERNAL=1` takes that
path out of the picture. On a `ts.net` name the switch is not advice, it is
required.

Then install that CA on every machine that opens the app:

```sh
docker compose exec proxy cat /data/caddy/pki/authorities/local/root.crt > ohmail-local-ca.crt
```

- **Debian/Ubuntu:** copy to `/usr/local/share/ca-certificates/` and run
  `sudo update-ca-certificates`.
- **Arch:** `sudo trust anchor ohmail-local-ca.crt`.
- **macOS:** Keychain Access → System → drag the file in → set it to
  "Always Trust".
- **Windows:** import into "Trusted Root Certification Authorities".
- **iOS/Android:** mail the file to yourself and open it; iOS additionally
  needs Settings → General → About → Certificate Trust Settings.

The certificate the server presents is short-lived and renewed
automatically. The **root** is the durable thing — it is valid for years, and
installing it once is the whole ceremony. Never copy the server certificate
itself to a client; copy the root.

The desktop app does not read the system store. It reads the root from one
file, `cloud-ca.pem` in its data folder, and trusts it for the server you set
the app up with and no other:

- **Linux:** `~/.local/share/io.ohmail.desktop/cloud-ca.pem`
- **macOS:** `~/Library/Application Support/io.ohmail.desktop/cloud-ca.pem`
- **Windows:** `%APPDATA%\io.ohmail.desktop\cloud-ca.pem`

Those are the release-page builds; a sandboxed build such as the Flatpak keeps
its data folder inside the sandbox. Either way the address step of "Your own
server" shows the exact path on that computer, and a certificate refusal names
it too. Copy the root there under that name and open the app again.

A command-line client that reads Node's trust store takes the same file
through `NODE_EXTRA_CA_CERTS`:

```sh
NODE_EXTRA_CA_CERTS=/path/to/ohmail-local-ca.crt <command>
```

That variable is read **once, when the process starts**. Exporting it from
inside a running program has no effect, and the failure it produces —
`UNABLE_TO_GET_ISSUER_CERT_LOCALLY` — looks like a broken certificate rather
than a mis-set variable.

### 2. Bind the proxy to the private interface

This step is the difference between "private" and "private in intent". It
used to be an edit to `docker-compose.yml` that this guide asked you to make
by hand; it is one line in `.env` now, and the default already errs the safe
way.

`OHMAIL_BIND` is the address the front door listens on, and it defaults to
`127.0.0.1` — loopback, nothing outside the box. Set it to the address your
private network gave the box (`tailscale ip -4`, or
`ip -4 addr show tailscale0`):

```sh
OHMAIL_BIND=100.x.y.z
```

Recreate the proxy and check:

```sh
docker compose up -d --force-recreate proxy
ss -tlnH | awk '{print $4}' | grep -E ':(80|443)$'
```

Every line should carry the private address. If any line reads `0.0.0.0:443`
or `[::]:443`, the install is listening on every interface the box has — on a
rented VPS that includes its public IP, so an install you think of as
tailnet-only would be answering the internet on 443, whatever its hostname is
and whoever can resolve it. A firewall that drops 80/443 on the public
interface is worth having as well, but the bind is the part that cannot be
misconfigured open.

**If you are updating an install that serves a public domain**, this default
is a change of posture and you have to say so: set `OHMAIL_BIND=0.0.0.0`
before you bring the stack back up, or the domain stops answering. The
certificate renewal needs it too — a public authority reaches port 80 from
the internet or it cannot validate the name.

### What needs no inbound connection, and why

Worth stating plainly, because it is the usual reason people assume a
private install cannot work:

- **Nothing reaches the box from outside your network.** The organizer makes
  outbound IMAP and SMTP connections to your mail provider. No provider, and
  no ohmail server, ever connects in.
- **Microsoft 365 / Exchange signs in with the device-code flow**
  (`MS_DEVICE_CLIENT_ID`, step 7). It has no redirect URI at all, which is
  exactly why it works on a hostname Microsoft has never heard of. You are
  shown a code, you enter it at `microsoft.com/devicelogin`, and Microsoft
  issues the access straight to your server over its outbound connection.
  The `MS_OAUTH_*` alternative does need a redirect URI reachable by the
  browser — which on a tailnet means reachable by *your* browser, not by
  Microsoft — but the device-code flow avoids the question entirely and is
  the one to use here.
- **Your session cookie does not care what the hostname is.** It is issued
  host-only, with no `Domain` attribute, so a private name is treated
  exactly like a public one.

### Tailscale specifically

Install Tailscale on the box and join your tailnet:

```sh
curl -fsSL https://tailscale.com/install.sh | sh
sudo tailscale up --hostname ohmail
tailscale ip -4          # the 100.x.y.z address to bind to, above
```

With MagicDNS on, the box is `ohmail.<your-tailnet>.ts.net` from every
device you own, and that is the name to put in `OHMAIL_ORIGIN`. Install the
CA on each device as above and you are done: browser, desktop app in
self-host mode, and the phone all reach the same origin.

**Phone pairing works unchanged** — the pairing token and its QR are minted
by your own server, and the phone scans them while on the tailnet.

**Behind a terminator you already run.** If something in front of this stack
already terminates TLS — `tailscale serve`, a reverse proxy you run for
everything on the box, a load balancer — set `OHMAIL_EXTERNAL_TLS=1` in
`.env`. The proxy then serves plain HTTP on port 80, holds no certificate and
orders none, while `OHMAIL_ORIGIN` goes on naming the https address your
terminator presents. Point the terminator at port 80 on `OHMAIL_BIND`
(`127.0.0.1:80` with the default, which is what a same-box terminator wants).

The proxy believes `X-Forwarded-For` only from `OHMAIL_TLS_TERMINATOR` and
hands the api the one address it settled on; the api believes the proxy and
nobody else. There is no default: on this door the proxy and the api both
refuse to start until `OHMAIL_TLS_TERMINATOR` says whom to believe, in one of
three ways.

- **`gateway`**, for a terminator on this box that sets or appends
  `X-Forwarded-For`, with `OHMAIL_BIND` left at `127.0.0.1`. Under Docker such
  a terminator reaches the proxy from the stack's network gateway, never from
  loopback; the proxy reads that gateway when it starts and names it in
  `docker compose logs proxy`. Every connection through the published port
  arrives from that same gateway, so on a public or LAN `OHMAIL_BIND` anyone
  who reaches the port directly could write the header themselves.
- **Your terminator's addresses or CIDRs**, separated by single spaces, when it
  runs on another host or is itself a container on the stack's network. Until
  the right one is named, the api log names that terminator once as
  `forwarded_address_collapsed` and every visitor through it shares one
  address. A list replaces the gateway rather than adding to it, and `gateway`
  cannot stand in one: if you list a CDN's ranges in front of a terminator on
  this box, add the gateway's address, which `docker network inspect
  ohmail_default` (your `OHMAIL_PROJECT` in place of `ohmail`) shows as
  `Gateway`.
- **`0.0.0.0/32`**, for a relay that adds no `X-Forwarded-For` (below), or
  when you are not sure what yours does.

A comma, other whitespace, an IPv4 address written in IPv6 form or a word such
as `private_ranges` could read differently to the proxy and the api, so the api
refuses to start on one and says what to write instead. The proxy hands Caddy
`gateway`'s address or addresses and CIDRs separated by single spaces and
nothing else, so this value cannot become Caddy configuration: any other value
stops the proxy with a line saying what to write. A value of nothing but
whitespace counts as unset.

**Your terminator must set or append `X-Forwarded-For` with the visitor's
address**, because the stack believes what arrives from it. The proxy reads
that header from the right and takes the first address not in
`OHMAIL_TLS_TERMINATOR`, the one your terminator added, so an address a
visitor wrote to its left is not believed. That holds only while your
terminator adds an address: the proxy skips an entry that is not one, such as
`unknown` from a terminator listening on a unix socket, and takes the address
to its left, which a visitor may have written. A terminator that speaks HTTP
adds the address: Caddy on its own, and nginx with
`proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;`. A relay that
only passes the connection through — socat, stunnel, a TCP (layer-4) load
balancer — adds nothing, and on this box it arrives from the same gateway, so
with `gateway` the proxy would trust it and a visitor could put any address in
that header: lock that address out of an account, or have it written into the
sign-in records. With such a relay, or if you are not sure what yours does, set
`OHMAIL_TLS_TERMINATOR=0.0.0.0/32`. No connection ever comes from that
address, so no forwarded address is believed and every visitor shares one
address. That is its cost: the password lock then counts every visitor as one,
so five wrong passwords from anyone lock that account for everyone until the
lock ends.

This is what the two paragraphs below used to say was impossible; they are
kept, corrected, because the reasoning in them is still the reason the switch
is shaped this way.

**On `tailscale cert`.** Tailscale can issue a *publicly trusted* certificate
for your `ts.net` name (`tailscale cert ohmail.<tailnet>.ts.net`), which
removes the CA-installation step entirely.

The proxy still takes its own certificate from its own CA or from ACME, and
there is deliberately no way to hand it a certificate file — `.env` may
express the switches this guide names and no other Caddy configuration. So a
certificate `tailscale cert` writes to disk has nowhere to go *inside* the
proxy. What it does have is `tailscale serve` in front, and that is the path
`OHMAIL_EXTERNAL_TLS=1` opens: Tailscale holds the publicly trusted
certificate for the `ts.net` name and forwards plain HTTP to
`127.0.0.1:80`, the stack asks no authority for anything, and
`OHMAIL_ORIGIN` names the https `ts.net` address the whole time. Until that
switch existed those two were one value and this was impossible, which is
what the previous version of this section reported.

**Not verified against a real tailnet.** `OHMAIL_EXTERNAL_TLS` was checked
here the way everything else in this guide was — the rendered configuration
for both doors, and the boot check against a stack running behind a
terminator — but `tailscale cert`, `tailscale serve` and a second device on a
tailnet need a Tailscale account, and there is none in this project. If you
run it, say how it went.

There is a second route worth knowing about and it is unchanged: the proxy
already knows how to ask Tailscale directly — the behaviour described above,
where a `ts.net` name sends it to `/var/run/tailscale/tailscaled.sock`
looking for the certificate. It fails only because that socket is on the host
and not in the container, so mounting it in needs one line in
`docker-compose.yml`. Nobody has run that against a real tailnet either, and
it is not a supported path here.

`OHMAIL_TLS_INTERNAL=1` plus the CA install remains the supported
private-network path with nothing in front, and it is the one described above.

### What was verified, and what was not

Measured on a real stack, on a private hostname with no public DNS record:
the local-CA certificate is issued with no ACME request of any kind; the
first-run setup token, account creation, second factor and recovery codes all
complete over the private origin; session cookies are issued host-only; and
the phone-pairing grant is minted. The interface-scoped bind was verified to
serve on the private address and nowhere else.

The public-domain path in the rest of this guide was checked the same way,
against a real ACME server run for the purpose: account registration, the
order, an `http-01` challenge served by this stack's own proxy on port 80,
validation, issuance and installation all completed, and the proxy then served
the issued certificate. What that leaves untested is Let's Encrypt itself —
its rate limits and its view of public DNS — rather than anything in this
stack.

Not verified here, because it needs a Tailscale account: `tailscale up`
against a real tailnet, MagicDNS resolution of the `ts.net` name from a
second device, and `tailscale cert`. Those are Tailscale's own behaviour
rather than ohmail's, and the ohmail side of the boundary — a hostname it has
never seen, a certificate from a CA you control, and no inbound connection —
is what was tested.

## External database or storage

The one-box shape above is the default. If your Postgres or S3-compatible
storage lives elsewhere:

- **Postgres:** the API reads `DATABASE_URL` and the organizer reads
  `DATABASE_URL_SESSION` — two names, deliberately, and the bundled compose
  file sets both to the bundled database for you. Pointing at an external
  server means three edits in `docker-compose.yml`: both URL lines to the
  same database (plain connection URLs, no pooler), the bundled `db`
  service removed, and the `db:` entry under the api service's
  `depends_on:` removed with it — compose refuses a dependency on a service
  that no longer exists. Change one URL and not the other and the two
  processes will quietly use different databases.
- **Storage:** the `S3_*` block at the bottom of `.env.example` switches
  the staging store to an existing S3-compatible service. The organizer
  sweeps the same bucket the API mints into, so both read the identical
  block — the compose file already wires that.

## When something looks wrong

- `docker compose ps` — is anything not `healthy`? If the proxy is not, or
  shows no `80` and `443` under PORTS, another program held the port when it
  started. Free the port, then run
  `docker compose up -d --force-recreate --wait proxy`.
- `docker compose logs api` and `docker compose logs organizer` — boot
  refusals name the exact variable to fix.
- The logs do not fill the disk: the compose file keeps the newest 50 MB of
  each service, and the next `docker compose up -d` sets that on an older
  install too, which makes each container new and starts its log again. The organizer
  writes the lines that repeat on every visit once in ten minutes, with
  `count` for how many they stand for. While you look for a fault, set
  `TF_WORKER_REPEAT_LOG_MS=0` in `.env` to see each one.
- `https://mail.example.com/health` — answers only after the schema is
  verified and the key ring loads, so a 200 here means "migrated, keyed,
  serving". If Postgres goes away, this check returns 503. Check
  `docker compose ps -a db api` and restore database access first. The
  organizer can still show healthy while the API cannot reach the database.
- `https://mail.example.com/version` — which build this install is running.
  Dialled by its IP address, or by any name other than `OHMAIL_ORIGIN`, the box
  answers this one path and refuses the rest with a 421 naming the origin.
