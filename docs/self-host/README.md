# Run ohmail on your own server

ohmail connects to the mailboxes you already have. It signs in to them over
IMAP, organizes what it finds, and never becomes the place your mail lives —
your mailbox stays the source of truth, and you can stop using ohmail at any
time without moving anything. Running it yourself means the organizing happens
on a machine you own, and your mail credentials sit on hardware you control.

Self-hosting is built for one household: you, your partner, the people you live with.
It is not a multi-tenant hosting kit, and nothing in it meters or bills.

## What you need

- **A machine that stays on.** A small VPS, a home server, or a box in a
  closet. 2 GB of memory and 20 GB of disk are comfortable. The organizer
  sets its memory ceiling to half of what its container may use, between
  512 MB and 2 GB; put `NODE_OPTIONS=--max-old-space-size=<MB>` on it to
  choose your own.
- **An x86_64 or an arm64 machine.** Every image in the stack is published
  for both, so a Raspberry Pi 4 or 5, an Ampere or Graviton instance, or an
  Apple-silicon Mac takes the same commands as an Intel box — `docker pull`
  reads the architecture out of the image and there is nothing to
  configure. (`uname -m` prints `x86_64` or `aarch64`. A 32-bit Pi OS will
  not work at all: there is no 32-bit image — reflash the 64-bit one. A
  Linux distribution using 16 KB memory pages, which is how Asahi runs on
  some Macs, is the one arm64 shape with a known history of trouble for
  prebuilt binaries, and nobody here has tried it.) Read the arm64 note
  under "Where this stands" before you commit a weekend to it.
- **Docker**, with the compose plugin (`docker compose`, not the older
  `docker-compose`).
- **An https address for that machine.** Mail credentials deserve TLS, and
  the browser features ohmail relies on — secure cookies, passkeys — require
  an https origin, so the server refuses to run without one. There are three
  shapes, and only the first needs anything public:
  - **A public domain** pointed at the box with an A record. The stack
    obtains and renews the certificate itself; you only point the name.
  - **A private name your own network resolves** — a `.lan` or `.internal`
    name, or a Tailscale/VPN address. Nothing is exposed to the internet and
    no public certificate authority is involved: the stack issues
    certificates from its own CA, and you install that CA once on the
    machines that open the app. See
    [Private self-hosting, and ohmail over Tailscale](./VPS.md#private-self-hosting-and-ohmail-over-tailscale).
  - **`http://localhost`**, for a same-box test run only.
- **About 20 minutes.**

## Pick your path

| You have                                   | Guide                    |
| ------------------------------------------ | ------------------------ |
| A home-server OS (Umbrel)                  | [UMBREL.md](./UMBREL.md) |
| A VPS you rent, or plan to                 | [VPS.md](./VPS.md)       |
| Your own Linux box with Docker on it       | [VPS.md](./VPS.md) — skip step 1 |

Whichever path you take, read [BACKUP.md](./BACKUP.md) once the stack is up.
The nightly backup is part of setup, not an appendix: it is one cron line,
and the day it matters it is the only thing that does.

**Two stacks on one box.** Compose identifies an install by its project name,
and every container, volume and network is named after it. Two ohmail stacks
that share that name are one project, so the second `docker compose up` adopts
and mutates the first one's containers and volumes — a household install
replaced by a test install, with nothing reported anywhere. Give each stack
its own directory, its own `.env`, its own `OHMAIL_PROJECT`, its own
`OHMAIL_BIND` address (the front door's ports 80 and 443 are fixed) and its
own `OHMAIL_MAIL_UI_PORT` for the bundled mail sink. Changing `OHMAIL_PROJECT` on a
running install orphans that install's volumes, its database included, so
choose it before first boot.

## Where this stands

Plainly, so you can decide with open eyes:

- **The VPS / own-box path is the default shape.** One `docker compose up`
  with the files in [`deploy/selfhost/`](../../deploy/selfhost/): a proxy
  that owns TLS, the web app, the API server, the sync organizer, Postgres,
  attachment staging, and a local mail sink. The stack runs prebuilt images
  from `ghcr.io/trafficflowhq` (`ohmail-server`, `ohmail-worker`,
  `ohmail-web`), built for amd64 and arm64 and pinnable with
  `OHMAIL_IMAGE_TAG`. Every release builds each image twice, once on each
  architecture's own hardware. **From 0.13.3 on**, a release also boots the
  whole stack twice before any public tag moves — the same proxy, web app,
  API, organizer, Postgres and staging store, on amd64 and on arm64. Two
  things that leaves open, stated rather than implied. Images from
  **earlier** releases were built for arm64 but only ever booted on amd64,
  so if you have pinned an older `OHMAIL_IMAGE_TAG`, that is what you have.
  And no release at all, new or old, has run on a Raspberry Pi or an arm64
  server for a week of real mail, because there is no arm64 machine in this
  project — if you run one,
  [report how it went](https://github.com/trafficflowhq/ohmail/issues),
  because hardware reports are the only thing that closes that gap.
  If a pull answers "not found", that tag's images have
  not finished publishing — pin `OHMAIL_IMAGE_TAG` to the previous release,
  or build the three images from a clone and tag them with the names the
  compose file pulls, e.g.
  `docker build -f apps/server/Dockerfile -t ghcr.io/trafficflowhq/ohmail-server:local .`
  (likewise `apps/worker/Dockerfile.selfhost` → `ohmail-worker` and
  `apps/webapp/Dockerfile` → `ohmail-web`), then set `OHMAIL_IMAGE_TAG=local`.
- **Every image comes from one registry: ours.** Not just the three we
  build — Caddy, Postgres, RustFS, `rc` and Mailpit are copied into
  `ghcr.io/trafficflowhq` too, and the compose pulls those copies, pinned by
  digest. A copy is byte-identical to the original, so the digest in
  [`deploy/selfhost/images.lock`](../../deploy/selfhost/images.lock) names
  both and you can check ours against upstream yourself. The reason is
  plain: on 12 September 2026 both MinIO images, our object store then, were
  deleted from Docker Hub, and every install that tried a fresh
  `docker compose up` lost its object store that day. Nobody else's registry decides whether your stack
  starts now. The lock also records what each image is licensed under and
  where its source is.
- **To move a pinned version**, edit that row in `images.lock` — the tag and
  the digest, read with `crane digest <ref>` and never typed by hand — and
  the next release mirrors it. Changing a compose line without its lock row
  is refused before anything is published.
- **The Umbrel app is a draft.** The manifest lives in
  [`deploy/umbrel/`](../../deploy/umbrel/) and is not yet in an app store.
  [UMBREL.md](./UMBREL.md) separates what works today from what is still
  arriving.
- **Start9 packaging is planned.** [`deploy/start9/`](../../deploy/start9/)
  records the intended shape; there is no installable package yet.
- **The first account is a guided page.** The server prints a one-time setup
  token to its log on first boot; open the install in a browser and it
  greets you with the setup page — paste the token, choose your sign-in, and
  it walks you through the second factor, recovery codes and the first
  mailbox. The one terminal command left is reading the token out of the
  log.
- **Your origin serves the app, not our shop front.** After the first account
  exists, your root address is the sign-in page. The ohmail marketing site,
  its pricing, and the ohmail.app legal pages are not part of a self-hosted
  install and answer 404 there — they describe a service somebody else
  operates, and they have no business on your domain.

## The shape of the install

Every path lands on the same stack, so every guide shares the same facts:

- **Five required values**, set once in `.env`: your origin, a database
  password, the encryption key for mailbox credentials at rest, the
  staging-store password, and this install's organizer identity — its
  name in every connected mailbox's `ohmail/_meta` claim, generated once
  and never changed. Everything else has a working default. The
  authoritative list, with a sentence beside each value, is
  [`deploy/selfhost/.env.example`](../../deploy/selfhost/.env.example).
- **The stack listens on loopback until you say otherwise.** `OHMAIL_BIND`
  is the address the front door publishes on, and it defaults to
  `127.0.0.1`: nothing outside the box can connect. A public domain needs
  `OHMAIL_BIND=0.0.0.0` — reachable from every interface of this box, its
  public IP included — and a private install names its tailnet or LAN
  address instead. The hostname is not the boundary; the socket is, which is
  why this is a decision and not a default that suits everyone.
- **First boot migrates the database, then prints a one-time setup token**
  to the API service's log. Reading that log proves you control the box —
  that is the whole first-account ceremony.
- **The encryption key (`TF_KEK_V1` in `.env`) is the one value you must
  never lose.** It encrypts your mailbox credentials at rest. Losing it
  means re-entering every connected mailbox. [BACKUP.md](./BACKUP.md) says
  where to keep it.

## Checking the install

Four readings, in order, and each one tells you which half is wrong:

1. **Every service is healthy.** `docker compose ps` — `db`, `api`, `web`,
   `organizer`, `rustfs` and `proxy` all `running`, and the ones that declare a
   health check `(healthy)`. `api` only reports healthy after its boot
   migrations verified the schema, so a healthy `api` is a migrated database.
2. **The API answers as ohmail.** `curl -s https://mail.example.com/api/hello`
   returns JSON naming `"product": "ohmail"` and a `"flavor"`. Anything else
   answering there — a router page, a parked domain, a default nginx — returns
   200 too, which is why the product name is the check.
3. **The front door serves the app.** Open your origin in a browser. The sign-in
   page is the proxy, the web container and the API all working together.
4. **First mail arrives.** Connect one mailbox and watch the message count move.
   Nothing else proves the organizer is polling.

The full first-run ceremony — redeem the setup token, register, enroll an
authenticator, connect two mailboxes, seed mail, push bytes through a staging
upload — runs as this project's own control on every change. It is not part of
an install: it builds images from a checkout and registers a throwaway account,
so it belongs beside the source and not beside your stack.

### Release switches

[Upgrading to 2.2.0](UPGRADE-2.2.0.md) covers the order for turning these settings on and off.

- Leave `TF_CLIENT_REPORTS` unset unless the release notes say otherwise.
- Leave `OHMAIL_DRAFT_FILES` unset unless the release notes say otherwise.
- Leave `OHCAL_PROVIDER_FIXES` unset unless the release notes say otherwise.
- Leave `OHCAL_CAPABILITIES` unset unless the release notes say otherwise.
- Leave `OHCAL_SAVE_LANE` unset unless the release notes say otherwise.
- Leave `OHCAL_READ_LANES` unset unless the release notes say otherwise.
- Leave `TF_WORKER_METER` unset unless the release notes say otherwise.
- Leave `TF_WORKER_COST_LOG_MS` unset unless the release notes say otherwise.
- Leave `TF_WORKER_REPEAT_LOG_MS` unset unless you look for a fault: `0` writes every line.

### Measure mailbox sync costs

Set `TF_WORKER_METER=1` on the organizer to count database statements, mail
server commands and worker activity in memory. To log aggregate counts, also
set `TF_WORKER_COST_LOG_MS` to an interval of at least `60000` milliseconds.
Each entry counts attached mailboxes by provider family and advertised IMAP
features, including how many offer both LIST-STATUS and CONDSTORE. Both
settings are off by default.

### Letters from people you know

Letters that an earlier version left in the Screener folder although you had
written to the sender go back to the Inbox, a hundred a visit. To stop that, set
`TF_GATE_RETURN=off` on the worker and restart it. Letters already moved stay in
the Inbox. The default is `on`.

### Quiet mailbox settings

Leave these settings unset to keep the usual behavior. Restart the worker
after changing them. For an extended mail scan interval, set
`TF_SYNC_KICK_QUIET_FLOOR_MS` on the API and worker together. Only values
above 3000 enable extra notifications for mail requests. To undo a change,
remove the settings and restart the affected processes. No database repair is needed.

| Setting | Default | Effect |
| --- | --- | --- |
| `TF_QUIET_TURN` | `off` | In `shadow`, run every visit and count what a shorter visit would have missed. In `on`, allow a shorter visit after a clean full walk. |
| `TF_QUIET_TURN_PROFILES` | empty | Comma-separated provider allow-list. Only `dovecot` is recognized. Empty allows none. The server must also support IDLE, LIST-STATUS and CONDSTORE. |
| `TF_QUIET_FULL_MS` | `600000` | Maximum full-walk interval in milliseconds, from 1 to 900000. |
| `TF_QUIET_TAIL` | `off` | Use `shadow` to check the proposed skips in account maintenance, then `on` to skip eligible work. Timed jobs keep their schedules. |
| `TF_QUIET_TAIL_FLOOR_MS` | `300000` | Maximum maintenance interval in milliseconds, from 60000 to 600000. |
| `TF_SYNC_KICK_QUIET_FLOOR_MS` | `3000` | Mail scan interval while change notifications are reliable, from 3000 to 12000 milliseconds. A missed notification restores the ordinary interval for ten minutes. |
| `TF_IMAP_IDLE_REARM` | `0` | Set to `1` to retry IDLE after a busy connection declines it. |

The two maintenance deadlines vary by up to 20 percent toward an earlier
visit. The worker checks the lease on every visit. A notification, pending
work or incomplete provider evidence keeps the ordinary walk.

Start with shadow mode. The worker logs `quiet_shadow_disagreement` with
the rule and pass only when a proposed skip would have missed work.
For sample counts, enable cost logging as described above. Check
`worker_cost_window` for eligible visits (`agree_quiet`), proposed section
skips (`tail_would_skip`) and disagreements (`would_skip_but_changed` and
`tail_would_skip_but_worked`). An empty sample proves nothing. Keep shadow
mode until you have a week of evidence without disagreements across at least
5000 eligible visits and 20 mailboxes per profile. Change one setting group
at a time. In on mode, the worker checks a random one in twenty skips. An
audit disagreement returns the affected rule to shadow until restart.
Before proceeding, check that `quietTripped` and `quietFullOverdue` are `0` in
the organizer's health. It shows its numbers only to a secret: set
`TF_ORGANIZER_HEALTH_SECRET` in `.env` to at least 24 random characters (for
example from `openssl rand -hex 32`), run `docker compose up -d organizer`, then:

```sh
docker compose exec organizer node -e "fetch('http://127.0.0.1:8080/health', { headers: { authorization: 'Bearer ' + process.env.TF_HEALTH_SECRET } }).then((r) => r.json()).then((h) => console.log(h.quietTripped, h.quietFullOverdue))"
```

### Large mailboxes

A mailbox with more than 4096 stored messages is read a page at a time, and
every visit opens each of its folders. Set `TF_FOLDER_SKIP` to leave a folder
closed when nothing in it changed. The server must support CONDSTORE. With
LIST-STATUS too, unchanged folders cost one command for the whole mailbox.

| `TF_FOLDER_SKIP` | Effect |
| --- | --- |
| `off` (default) | Every visit opens every folder. |
| `shadow` | Every visit still opens every folder. The worker counts the folders it would have left closed and any change that would have hidden there. |
| `on` | A folder stays closed while its identity, next message number, change counter and message count match the last complete read. Every folder is still read in full, at the first poll 7 to 11 minutes after the last time. |

Start with `shadow` and set `TF_WORKER_COST_LOG_MS` (say `300000`) to log
`worker_cost_window`, which is off by default. Its `large_mailbox_folders`
counts by provider family: `same` folders would have stayed closed, and
`missed` must stay at zero. The worker also logs `folder_skip_missed` for the
mailbox. In `on`, a miss returns that mailbox to full visits until restart.

## Screener suggestions and reply drafts

Both are off until you configure a model, and both are optional: with no model
configured the Screener still holds first contact, rules still file mail, and
search still works. That is the floor, not a degraded mode — what changes is
that the suggestion and the draft are plainly unavailable rather than quietly
broken.

Both run-it-yourself surfaces offer the same four providers. The desktop app
asks in Settings; the server stack reads `.env`:

| Surface | Anthropic | OpenAI | OpenCode Go | Local (Ollama) |
| --- | --- | --- | --- | --- |
| **Desktop app**, opening your mail server directly | yes | yes | yes | yes |
| **This server stack** (`docker compose`) | yes | yes | yes | yes |

### On this server stack

`TF_AI_PROVIDER` in `.env` picks the provider, and each takes its own variable:

```
TF_AI_PROVIDER=anthropic     # with ANTHROPIC_API_KEY=sk-ant-…
TF_AI_PROVIDER=openai        # with OHMAIL_OPENAI_API_KEY
TF_AI_PROVIDER=opencode-go   # with OHMAIL_OPENCODE_GO_API_KEY, TF_AI_CLASSIFY_MODEL and TF_AI_DRAFT_MODEL
TF_AI_PROVIDER=ollama        # with OHMAIL_OLLAMA_BASE_URL and TF_AI_ALLOW_PRIVATE=1
```

An install that sets only `ANTHROPIC_API_KEY` runs on Anthropic, as before.
Requests go to the provider you name under your own key, billed to your
account; for Ollama they go to the address you give, and a model tag Ollama
forwards itself (its `:cloud` models) goes on to ollama.com. Leave it all unset
and the AI surfaces answer as unconfigured.

- **The `OHMAIL_` names.** Compose reads a variable from the shell you run it in
  before `.env`, and `OPENAI_API_KEY`, `OLLAMA_BASE_URL` and their like are what
  other tools on the same machine read. So `.env` sets those four as
  `OHMAIL_OPENAI_API_KEY`, `OHMAIL_OPENCODE_GO_API_KEY`, `OHMAIL_OLLAMA_BASE_URL`
  and `OHMAIL_ANTHROPIC_BASE_URL`, and the containers see the plain names: a
  shell that exports one for another tool changes nothing here.
  `ANTHROPIC_API_KEY` keeps its name, and a shell value of it reaches the stack
  as it always has.
- **The models.** `TF_AI_CLASSIFY_MODEL` answers suggestions and
  `TF_AI_DRAFT_MODEL` writes drafts. Unset, each provider takes this app's
  defaults; OpenCode Go has none and needs both, from the model ids the app can
  drive (the server names them if a value is not one). Free and preview models
  are yours to choose; their upstream data terms can differ from the paid
  models', and ohmail cannot check them.
- **Ollama** has no default address: inside a container `127.0.0.1` is the
  container itself. Give the address the `api` and `organizer` services reach it
  at — a service on this stack's network, or an IP address — and set
  `TF_AI_ALLOW_PRIVATE=1`. Without it a model address must be `https` and not
  written as a private or loopback IP; names are not looked up, so the address
  you write is what decides where your mail goes. `localhost` and names under
  `.local` or `.internal` are refused. A slow model holds the organizer's mail
  cycle while it answers; `TF_AI_TIMEOUT_MS` bounds one call.
- **Workflow proposals** need Anthropic, as in the desktop app: with another
  provider there are none.

Every one of these variables reaches both the `api` and the `organizer`
service; the compose file passes them and `.env.example` explains each. Both
log `ai_provider_configured` at boot: the provider, and whether its address is
the default or one you set, never the address.

### In the desktop app

In Desktop on its own, Settings → Desktop → AI for suggestions and drafts lets you pick one of four:

- **Your Anthropic key.** Requests go to `api.anthropic.com`, billed to you.
- **Your OpenAI key.** Requests go to `api.openai.com`, billed to you.
- **Your OpenCode Go key.** Requests go to `opencode.ai` and on to the provider
  behind the model you choose, billed through your OpenCode account. Settings
  lists the models your Go workspace has that this app can drive, and marks the
  free and preview ones. Saving reads the workspace's Go configuration and runs
  no model, so it does not prove the model will answer.
- **A model on this machine**, served by [Ollama](https://ollama.com). The
  address defaults to `http://127.0.0.1:11434` and is yours to change; nothing
  leaves the machine if the server is on it.

For the local option, install Ollama and pull a model before you choose it:

```
ollama pull llama3.2
```

`llama3.2` is the default because it is the smallest model measured to do both
jobs here. Something much smaller will screen senders and then fail to write a
draft — very small models tend to repeat themselves instead of finishing, and
what you get is a refusal saying the model did not finish rather than a draft.
Ollama also has to be running when you press Save, or the test that runs then
reports that nothing answered.

Saving discards the previous test and runs a new one, so the pane tells you
whether what you just saved actually works rather than leaving you to find out
when the next message arrives. A model server that is running but does not have
the model you named is reported as exactly that — the most common way this is
set up wrongly, and the one that otherwise looks identical to a working setup.

Whichever you choose, an API key is sealed under a key held in your operating
system's keystore, is never written down in the clear, is never read back, and
is sent to no host but its own vendor's. Mail carrying a one-time code or other
authentication material is refused before any request is built and is never
sent to the selected Desktop model.

## Calendar

The bundled compose file turns Calendar on for the server (`OHMAIL_CALENDAR`
is set for both `api` and `organizer`). A person turns Calendar on for their
account and connects iCloud or another CalDAV calendar, or subscribes to an
ICS feed. Subscribed feeds are read-only. Desktop on its own does not have
Calendar; a Desktop connected to a server uses that server's Calendar.

To connect a calendar on the server's own network, set
`OHCAL_ALLOW_PRIVATE=1` in `.env` (the compose file passes it to both
services). This lets every account on the server connect to services on that
network, including without TLS; enable it only if you trust those accounts.

## Use your own Google Cloud project

Gmail connects with an App Password and needs no setup on the server. To also
offer "Sign in with Google" for Gmail and Google Workspace, use your own
Google Cloud project:

1. In the Google Cloud console, create an OAuth client of type "Web
   application". On the consent screen, add the scopes
   `https://mail.google.com/`, `openid` and `email`.
2. Add `https://<your origin>/api/mail/oauth/google/callback` as an
   authorized redirect URI, with the origin of `OHMAIL_ORIGIN`.
3. Put the client's id and secret in `.env`, and turn the sign-in on:

   ```
   OHCAL_GOOGLE_CLIENT_ID=<client id>
   OHCAL_GOOGLE_CLIENT_SECRET=<client secret>
   OHMAIL_GOOGLE_MAIL=1
   ```

   The compose file passes the id and secret to both `api` and `organizer`;
   the organizer renews each mailbox's access.

Until Google verifies your project for the Gmail scope, it shows an
"unverified app" warning and allows at most 100 Google users over the
project's life. That is usually enough for a family or a small team.

## Place suggestions in the calendar

On a self-hosted server, the place field suggests places from your own calendar.
Map suggestions are off by default. To enable them, set
`PLACES_SUGGEST_URL=https://photon.komoot.io` in `deploy/selfhost/.env` or set
`PLACES_SUGGEST_URL` to your own Photon server. Use komoot's public endpoint
fairly. It may throttle heavy use and gives no availability guarantee.
The public endpoint needs no token. If your own geocoder requires a bearer
token, set `PLACES_SUGGEST_TOKEN` too.

When map suggestions are on, your server sends what a person types in the
place field to the configured geocoder. ohmail Cloud uses its own keyed geocoder.

### Optional fault reports

Leave `TF_CLIENT_REPORTS` unset to keep reporting off. Set it to `1` on the API
after migration to offer **Send fault reports** in Settings on web and desktop.
To include phone apps and unidentified clients, also set `TF_CLIENT_REPORTS_PHONES=1` (off by default).
Each account chooses separately. Reports go only to your server. They count
launches and faults by app, release, platform, language, screen and duration range.
They contain no mail, addresses or identifiers. The worker removes hourly
totals after 35 days. For daily totals use `dailyClientReports` from
`@trafficflow/db/cloud`. Unset the variable to stop accepting reports.
