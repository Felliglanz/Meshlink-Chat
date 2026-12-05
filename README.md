<div align="center">

[Deutsch](README.de.md) · **English**

# 📡 MeshLink Chat

**The messenger for your MeshCore network – as a web app for MeshMonitor.**
<br><sub>In the browser, on your phone, no app store.</sub>

MeshLink Chat sits on top of your [MeshMonitor](https://github.com/Yeraze/meshmonitor) and turns it into a
chat app with a map, live packets, a packet analyzer and push notifications.
Built for **MeshCore**. Meshtastic sources get the basics (chat, contacts, map).

`v1.12.0` · English & Deutsch · no npm dependencies · no build step · MIT license · [Changelog](CHANGELOG.md)

</div>

> [!NOTE]
> **Hobby project without support.** Issues and Discussions are turned off on purpose. Using, adapting and forking
> is explicitly welcome (MIT).

<p align="center">
  <img src="docs/screenshots/chat.png" width="240" alt="Channel chat with repeater echoes">
  <img src="docs/screenshots/map-live.png" width="240" alt="Live packets on the map">
  <img src="docs/screenshots/packet-detail.png" width="240" alt="Packet analyzer: byte breakdown">
</p>

---

## What can MeshLink Chat do?

💬 **Chat as usual.** Channels and direct messages, replies, reactions, mentions with `@` (pick from the people in the channel), delivery ticks,
unread markers, search. Runs as an installable PWA on iPhone, Android and desktop, where the chat list and the
chat sit side by side.

📡 **See who heard you.** Under each of your messages you see which repeaters forwarded it, with hop position and
SNR. For DMs, MeshLink Chat shows the **actual path to the recipient** once delivered. For received messages you
see the path to you, optionally on the map with the distance of each leg.

🗺️ **A map that thinks along.** All nodes with a position, links from real message paths, eight map styles and
full screen. With **⚡ Live**, every packet flies as a coloured dot via the repeaters to you, with a small ripple
at each repeater. The trail stays for a moment; tap it to see type, sender, channel, text (where readable), path,
distance and SNR, and **Open packet** breaks it down byte by byte. Tapping a node shows its **profile**: packets,
relays, how you hear it, neighbours on paths, most common paths, latest adverts.

🔬 **Packet analyzer.** MeshMonitor's packet log as a filterable list: by type, route, repeater or sender.
One tap breaks the packet down **byte by byte** into coloured fields: header, path, key, signature, position, MAC …

🛰️ **Reach (experimental).** Whom does a repeater hear directly, and who hears it? MeshLink Chat works this out
from the paths of the packets your companion received. No extra nodes needed.

🧭 **Tools for tinkerers.** Custom traceroute via repeaters you pick, with SNR there and back, repeater status,
history and packet traffic per hour and day, neighbour lists, direct ping, reset path and resend a DM by flood, send advert.

📊 **Statistics.** Today, yesterday or 7 days. At the top, **at a glance** in plain sentences what went on. Plus:
whether your DMs arrived, how many repeaters pass on your channel messages, **airtime** at your place and the
**transmit time of your favourite repeaters** against the 10 % limit, **new on the mesh**, messages and packets per
hour, records, packet types, SNR/RSSI – and **packet forensics**: why there are so many more packets than messages
(copies via several repeaters), **foreign channels** with hash, scope and beat (automation stands out), **regular
senders** and **test names** for hashtag channels. Tap a block for details per hour/day. Every card explains itself
with **?**. Can be saved as **PDF**.

💬 **Ask the app.** Questions in your own words, e.g. “What's going on today?”, “Who renamed themselves?”, “Where
does Luke come from?” or “What is SNR?”. A name alone shows a **profile** with name history, duplicate names and the
repeater the node mostly comes in through. No AI and no outside service: the app maps the question to a fixed list
of answers by keywords and works them out from the data it already has.

🔔 **Push.** For DMs, mentions and reactions to your messages; adjustable per chat. Plus a **repeater watch** that
tells you when a favourite repeater goes silent, its battery runs low, it transmits too much or the noise at its
site rises.

🌍 **English and German.** The app follows the browser language and can be switched per device
(☰ → Settings → Language). Push notifications arrive in each device's language. More languages are a single file,
see [Adding a language](#adding-a-language).

🌗 **Light, dark or system.** A light, calm design with its own line icons and the bundled Inter typeface.
Switch the colour scheme per device right in the ☰ menu.

<p align="center">
  <img src="docs/screenshots/chats.png" width="190" alt="Chat list">
  <img src="docs/screenshots/dm.png" width="190" alt="DM with the path to the recipient">
  <img src="docs/screenshots/packets.png" width="190" alt="Packet analyzer: list">
  <img src="docs/screenshots/stats.png" width="190" alt="Statistics">
</p>
<p align="center">
  <img src="docs/screenshots/ask.png" width="240" alt="Ask the app: profile with duplicate name">
  <img src="docs/screenshots/diag.png" width="240" alt="Why didn't the DM arrive?">
  <img src="docs/screenshots/channels.png" width="240" alt="Manage channels and scopes">
</p>
<p align="center">
  <img src="docs/screenshots/reach.png" width="240" alt="Reach of a repeater">
  <img src="docs/screenshots/reach-map.png" width="240" alt="Reach on the map">
  <img src="docs/screenshots/admin.png" width="240" alt="Repeater admin: status">
</p>

<sub>All screenshots show made-up test data (German interface).</sub>

## How it works

```
Phone / PC (PWA) ──HTTPS── reverse proxy / tunnel ── MeshLink Chat :8090 ──REST API── MeshMonitor ── companion node
```

Three principles run through everything:

- **Only the MeshMonitor API.** MeshLink Chat never talks to the radio itself. The API token stays on the server
  and never reaches the browser.
- **No data hoard.** Messages, nodes and history come fresh from MeshMonitor and live only in memory. Every cache
  has a fixed limit. The only file on disk is `push.json` with at most 10 push subscriptions.
- **Removable without a trace.** No packages, no users, no cron jobs. `uninstall.sh` cleans everything up and
  checks afterwards.

## Requirements

- A Linux host or LXC with **systemd** and **Node.js ≥ 18**, ideally the same one MeshMonitor runs on.
  The service runs as a `DynamicUser` in a sandbox, with at most 192 MB RAM.
- **MeshMonitor 4.14 or newer** with an **API token** (user menu → *API Token*). 4.17.3 or newer is recommended:
  then the exact firmware message lengths apply and DMs show their repeater echoes.
- **HTTPS** for the full PWA (install, push, location), e.g. via a Cloudflare tunnel, Caddy/Nginx with
  Let's Encrypt or Tailscale. Over `http://` in the LAN the app works too, just without those three features.

<details>
<summary><b>Which permissions does the token need?</b></summary>

The token has the permissions of the user who created it. So grant the permissions to the user; you don't need a
new token. If a permission is missing, the app says so in the relevant place; everything else keeps working.

| Feature | Permission in MeshMonitor |
|---|---|
| Read / send messages, resend, reactions, room servers, repeater status | `messages` read / write |
| Contacts, map, telemetry history | `nodes` read |
| Favourites, direct ping, reset / discover path | `nodes` write |
| Send advert | `connection` write |
| Traceroute | `traceroute` read + write |
| Scope list and default scope | `configuration` read |
| Live map, packet analyzer, reach | `packetmonitor` read |
| Repeater admin (only with `REMOTE_ADMIN=1`) | `remote_admin` read + write |

</details>

## Installation

On the server or LXC where MeshMonitor runs, as root:

```bash
apt install -y git nodejs        # if not installed yet (Node.js ≥ 18)
git clone https://github.com/Felliglanz/Meshlink-Chat.git /root/meshlink-chat
cd /root/meshlink-chat && ./install.sh
```

`install.sh` asks for the MeshMonitor URL (usually detected), the API token, an app password, the bind address
and the port. It speaks German if the system language is German, otherwise English
(to choose: `MESHLINK_LANG=en ./install.sh`). It then copies the program to `/opt/meshlink-chat`, sets up the
`meshlink-chat` service and tests the connection. The clone folder is only the source; everything runs from `/opt`.

### Afterwards

1. **Put HTTPS in front**: tunnel or reverse proxy to `http://<server>:8090`. If it runs on the same host, you can
   choose `127.0.0.1` as the bind address during installation. Access protection in front, e.g. Cloudflare Access,
   never hurts.
   > **Important:** with `0.0.0.0` every device in the LAN can bypass the proxy and its login and reach the port
   > directly, unencrypted. Then only the app password protects it. If the proxy (e.g. `cloudflared`) runs on the
   > same host, use `BIND_ADDR=127.0.0.1`. If it runs on another host, allow the port only for that host in your firewall.
2. **Open it on your phone**, log in, *Add to Home Screen*.
3. **Turn on push**: ☰ → Settings → Push notifications.

### Switching from the old name "MeshChat"

If an older version is still running under `/opt/meshchat`, `install.sh` detects it. It offers to take over the
configuration (token, password, port) and remove the old installation. Afterwards turn push on again once on each
device and re-add the app to the home screen, because the name changed.

## Update, maintenance, removal

```bash
cd /root/meshlink-chat && git pull && ./install.sh --update   # update (.env is kept)
/opt/meshlink-chat/uninstall.sh                               # remove everything (asks first)
systemctl status meshlink-chat                                # is the service running?
journalctl -u meshlink-chat -f                                # follow the log
/opt/meshlink-chat/install.sh --check                         # connection test: source, MeshMonitor version, lengths
```

Open apps reload by themselves after an update. If you only want to change the configuration:
`nano /opt/meshlink-chat/.env` and then `/opt/meshlink-chat/install.sh --update`. Back to an older version:
`git checkout <tag or commit>` and then `./install.sh --update`. What changed in each version: [CHANGELOG.md](CHANGELOG.md).

<details>
<summary><b>All settings in the <code>.env</code></b></summary>

| Setting | Default | Meaning |
|---|---|---|
| `MM_URL`, `MM_TOKEN` | – | MeshMonitor address and API token |
| `APP_PASSWORD` | – | login password of the app (at least 8 characters) |
| `SESSION_SECRET` | random | key for sessions and push; changing it logs out all devices |
| `SESSION_DAYS` | `30` | how long a device stays logged in |
| `BIND_ADDR`, `HOST_PORT` | `0.0.0.0`, `8090` | address and port MeshLink Chat listens on |
| `MM_SOURCE` | primary source | fixed source (sourceId) in MeshMonitor |
| `MY_NODE_ID` | automatic | own node ID if detection fails (`!a1b2c3d4` or `mc:<pubkey>`) |
| `MY_NAME` | automatic | own sender name in channels, if it has not (yet) been learned from sent messages |
| `REMOTE_ADMIN` | `0` | `1` = repeater admin on (see below) |
| `POLL_MS`, `IDLE_POLL_MS` | `3000`, `15000` | poll interval in ms (app open / no app open) |
| `HISTORY_LIMIT` | `500` | messages the server fetches per full poll (at most three times that in memory) |
| `PUSH_CONTACT` | placeholder | contact for push services (`mailto:…` or `https://…`), only needed if a service asks for it |
| `PUSH_HOSTS` | – | more allowed push services (comma list, `*.domain` for subdomains); Google, Mozilla, Apple and Microsoft are known |
| `TRUST_PROXY` | `1` | trust headers of the proxy in front (real IP, HTTPS); set `0` without a proxy, otherwise they can be faked |

After every change: `/opt/meshlink-chat/install.sh --update`.

**Without a console:** under ☰ → Settings → **Server settings** the harmless values can be changed right in the app
and apply immediately: poll interval, messages per poll, how long a device stays logged in, own name and node ID,
source, `TRUST_PROXY` and more push services. Repeater admin can be switched off there, the app password changed and
all other devices logged out. This is stored in the service's data folder (`settings.json`, password only as a hash)
and takes precedence over the `.env`. MeshMonitor address, token, bind address, port and switching repeater admin on
deliberately stay with the console: the address could be used to send the token to a foreign server, and bind
address or port can lock you out.

</details>

`uninstall.sh` removes the service, `/opt/meshlink-chat` and the push subscriptions and checks at the end that
nothing is left. You clean up the clone folder and anything outside yourself: the HTTPS entry, the API token in
MeshMonitor and the app icon on your phone.

<details>
<summary><b>Alternative: from your PC with <code>scripts/deploy.sh</code></b></summary>

For development or if git shouldn't be on the server: create a `.deploy.env` in the project folder
(never committed):

```bash
MESHLINK_HOST=root@192.168.1.50      # your server/LXC
MESHLINK_KEY=~/.ssh/id_ed25519       # optional: SSH key
```

```bash
scripts/deploy.sh install    # first time: uploads the code and runs install.sh (asks everything)
scripts/deploy.sh            # update (.env is kept)
scripts/deploy.sh check      # connection test: source, MeshMonitor version, message lengths
scripts/deploy.sh status     # service status
scripts/deploy.sh logs       # last log lines
scripts/deploy.sh uninstall  # remove everything
```

Before each upload the script checks the syntax of all files and the language files. Nothing goes to the server
if something is broken.

</details>

## Using it in detail

<details>
<summary><b>💬 Chats</b></summary>

- **Bottom bar:** Chats · Contacts · Map · Repeaters (MeshCore only) · More (= the ☰ menu). The number on “Chats” counts
  the chats with unread messages. It is hidden while a chat is open; on a PC it sits below the chat list.
  The ☰ menu only lists what the bar doesn't have, plus the colour scheme switch **System · Light · Dark** (per device).
- **Search and filter:** the search line above the list searches chat names (message text: ☰ → Search messages).
  Below it the filters **All · Unread · ★ · DMs · Channels**; ★ shows DMs with favourite contacts. Each device remembers
  its filter.
- **Chat list:** the ⇅ button above the channels sorts them as on the device, by newest message, by most messages
  (in the loaded history) or alphabetically. Each device remembers its own choice.
- **Channel icon (MeshCore):** **#** = hashtag channel (key derived from the name, anyone with the name can read along),
  **lock** = private channel (own key), **globe** = Public. The server tells them apart by the key from MeshMonitor.
  The key itself never reaches the app.
- **Swipe a message to the right** to reply (Android vibrates briefly when letting go will reply).
- **Long press** (desktop: right click) on a message: reaction, reply, copy, DM, details.
  **Double tap**: ❤️. **Tap a reaction**: send the same reaction. Reactions go into the mesh and cannot be taken
  back (with MeshCore, "send reactions" must be allowed for the source in MeshMonitor).
- **The antenna symbol with a number** under your own channel messages shows how many repeaters were heard forwarding it. Tap it to see them
  with their position in the path and SNR. An SNR value only exists for the station your device heard directly.
  The others only appear in the path. The list comes straight from MeshMonitor (`heardBy`): it decrypts every heard
  copy and compares name and text. So echoes after a resend count too, and someone sending the same text at the same
  time is not counted.
- **Your own DM:** the antenna symbol appears once MeshMonitor has heard repeater echoes. MeshLink looks up the heard
  copies in the packet log and separates **flood** from **fixed route**: on a fixed route every repeater removes itself
  from the path before passing it on, so the heard copy only names the rest. MeshLink therefore shows the repeater that
  actually transmitted, with its SNR, followed by the remaining route. After delivery (✓✓) the details show the
  **path to the recipient** that the recipient reports back with the acknowledgement (used for new DMs from then on). Long-pressing your own DM
  offers **reset path** and, as long as it isn't delivered, **resend by flood**.
- **“Why?”** on a DM without a receipt: MeshLink checks whether the recipient has been silent for long, whether a
  repeater on the fixed route hasn't been heard for hours and whether your device heard the DM being passed on at
  all. The result is a sentence like “the fixed route is outdated” plus the fitting button (reset path and send by
  flood, resend). “Ask the app” gives the same diagnosis for “Why didn't my DM arrive?”.
- **Received:** `↳ 2 hops · 1B` shows the path to you and the hash size (1/2/3 bytes per repeater ID).
  "Show path on map" shows the route with the straight-line distance of each leg.
- **↻ Again** (if no repeater has heard it yet or a DM is unacknowledged; after 30 s, max. 3×, up to 1 h):
  a real resend via MeshMonitor, i.e. same message, same timestamp and no duplicate at the recipient.
- **Scope per channel:** shown in the chat header and next to the input field, tap to change. The choice only
  applies to this app on this device.
- **Length:** the counter counts bytes. MeshCore with MeshMonitor 4.17.3+: DM 160, channel 160 minus the length of
  your node name minus 2 (older versions: DM 150, channel 130 or 120 with scope). Meshtastic: 200. Long texts are
  **not** split.
- **🔔 in the chat header:** per chat *Default*, *All messages* or *Muted*.
- **Links and coordinates** are tappable; coordinates open the map with the distance to you. **📍** inserts your
  location (needs HTTPS).
- The **read state** is synced between phone and PC.

</details>

<details>
<summary><b>🗺️ Map</b></summary>

- Nodes with a position from the last 24 h / 3 / 7 / 30 days.
- **Tap a node:** its profile as a panel over the map (desktop on the right, phone from the bottom: drag up = large,
  swipe down = close), with distance and direction from you and the last 24 h of traffic from the packet log. Only as
  seen by your companion; when several nodes share a 1-byte ID, such matches count as “uncertain”.
  **Full profile** opens the node page with everything (adverts, clock, ID width …).
- **〰 Links:** seen in the path of received messages (solid), heard directly (dashed), repeater neighbours (dotted).
- **Map style** (top right): Automatic, OpenStreetMap, Dark, Dark grey, Light grey, Humanitarian, Satellite,
  Topographic. Only services without an API key are included; your device loads the tiles directly from the
  provider.
- **Full screen** (below it): back via the button, back gesture or Esc.
- **⚡ Live:** the server polls the packet log every 3 s, but only while a map with live is open. That's one poll
  for all devices. Colours: advert, channel, DM, ACK, path, trace, query. The trail stays tappable for ~12 s;
  **Open packet** shows the packet as in the analyzer, closing returns to the still running map. When you leave the
  map, nothing keeps running in the background.
- **Focus:** when the map shows a path, a traceroute, neighbours or reach, you only see the nodes involved and
  live pauses. "All nodes" shows the rest again, ✕ ends the focus.
- **🧭 Trace:** tap repeaters in order (the last one is the target), then "Send". The trace goes there and back,
  with SNR per leg. For this, MeshLink Chat briefly sets the stored path of the target and restores it right
  afterwards. The target must be a contact of your companion.

</details>

<details>
<summary><b>🔬 Packet analyzer and reach</b></summary>

- **Packet analyzer** (☰ → Tools): filter by type and route; the search takes text, names or a repeater ID
  (`b3f8` = "via this repeater"). ⚡ Live fetches new packets every 4 s. `×3` means: the same content arrived via
  three paths. The detail view breaks the packet down byte by byte; tapping a field highlights it in the hex block.
  Encrypted content stays encrypted, channel text appears if MeshMonitor knows the channel. Filtering happens in
  MeshMonitor: at most 100 packets per request, 500 in the app, everything is gone when you leave.
- **Reach** (node page of a repeater): if a packet's path reads "A › X › B", then X heard A and B heard X. If X is
  first, it heard the sender; if it's last, you hear it. Only flood packets count (for directly routed ones the
  path holds the planned route). **Limits:** only paths ending at you are visible, so distant neighbours are often
  missing. `?` means the ID matches several nodes; no position is guessed for those. On the map: green mutual,
  blue "it hears them", orange "they hear it". Tap a line to see both directions with their frequency.

</details>

<details>
<summary><b>📇 Contacts, repeaters, statistics and more</b></summary>

- **Contacts** (👥): Favourites / All / Repeaters. Each row shows the type, the stored route (direct, hops or flood) and
  the start of the key; ★ on the picture = favourite. Tapping opens the chat (repeaters and rooms: the node page), ⋮ opens
  the menu with message, details, favourite (in MeshMonitor and on the companion), map and "Copy public key".
- **Chat list:** channels with their own or a differing scope carry a small 🔒 tag.
- **Node page:** request status over the air (max. 1×/min), history (battery, noise, packets), traceroute,
  stored path, direct ping, reset/discover path, neighbours, reach. Everything can also be shown on the map.
- **Query neighbours:** a repeater sends at most 10 neighbours per request (firmware limit). "Load more" fetches the
  next ones, "On map" then shows all loaded ones. Every page is its own request over the air.
- **Repeater overview:** all favourite repeaters with a status light, last heard, battery, noise, SNR, uptime and
  packets per hour / 24 h.
- **Packet traffic** (node page of a repeater): packets received and sent per hour, in the last 24 h and per day for
  the last 7 days. The numbers come from the repeater's own counters (difference between two status values); nothing
  is estimated. After a restart of the repeater a "≥" (minimum) is shown; if a day boundary falls into a measurement
  gap of over 3 h, that day stays empty. Requirement: MeshMonitor requests the repeater's status regularly.
- **Repeater watch** (Settings): push when a favourite has been silent for 1–24 h, its battery drops below
  3.5/3.6/3.7 V, it transmitted more than 8/10/15 % of the time in the last 2 h or its noise floor rises above
  −105/−100/−95 dBm (an interferer nearby?), and an all-clear when it's fine again. Airtime and noise only work if
  MeshMonitor fetches the repeater's status regularly.
- **Statistics:** today, yesterday or 7 days, calculated fresh each time you open it. Packet numbers only go back
  as far as MeshMonitor's packet log (default 24 h / 1000 packets). **⤓ PDF** opens the print dialog with an A4
  layout.
  - **Airtime:** calculated from all heard packets and your device's radio settings (SF, bandwidth, CR). MeshLink reads
    the settings from MeshMonitor (needs the “connection read” permission). Your own transmit time is not in the
    packet log and is estimated from your messages.
  - **Transmit time of favourite repeaters:** from their own counters (transmit and receive time since start), which
    MeshMonitor stores as status telemetry. Only works for repeaters whose status MeshMonitor fetches regularly.
  - **New on the mesh:** nodes MeshMonitor heard for the first time in the period (needs a MeshMonitor with `firstHeard`).
  - **Packet forensics:** MeshLink decodes the raw packets from the packet log (`raw_hex`) itself: identical packets via
    different paths, channel hash (1 byte) of foreign channels, scope (only for names MeshMonitor knows), sender/destination
    ID, beat. **Test names** checks hashtag names against the check code of real packets – a match is certain; private
    channels with a random key stay unreadable. Memory only, nothing is stored.
- **Mentions:** all `@` mentions of the last 7 days across all channels.
- **Channels on the mesh** (menu, MeshCore): public hashtag channels you haven't subscribed to, from the packet log of
  the last 24 h – with activity, beat and the last 3 messages, plus **Add** to put one on your companion. Names are found
  from a list of common names, your scopes and hashtags mentioned in messages, and confirmed against real packets.
  Channels without a known name can be tested by name. Needs `packetmonitor:read`. Memory only, nothing is stored.
- **Channels & scopes** (menu, MeshCore): create, rename, scope and delete hashtag and private channels. MeshMonitor
  writes this straight to the companion; the API token needs write permission for the channel (`channel_<slot>:write`).
  New private channels come with a random key filled in, shown afterwards for sharing. Deleting needs the name typed
  in, because MeshMonitor deletes all messages of the channel along with it. Plus the default scope and the list of
  known regions (“configuration write” permission). MeshMonitor doesn't allow changing Public on slot 0.
- **Log** (☰ → Tools): the last 600 lines of the server console plus a short status overview, read only. **Copy**
  takes everything as text, e.g. for a bug report. Keys, tokens and passwords are blacked out; the log only lives
  in memory.
- **Ask the app** (menu): suggestions show up while you type, small typos in names don't matter. If the app doesn't
  understand a question, it says so and suggests fitting ones. It never guesses. Name history, duplicate names and
  heavy senders come from the adverts in MeshMonitor's packet log and only go back as far as the log. Channel senders
  are just a name in the text that anyone can use, so answers there are hints, not proof. The question history only
  lives in the page's memory.
- **Room servers:** read posts even without logging in, log in to write. The route to the room shows below the login.
- **My other nodes:** your own second devices. They appear as "via …", without counter and without push.
- **Source:** appears if MeshMonitor has several sources; set permanently with `MM_SOURCE` in `.env`.
- **Language** (Settings): *Automatic* follows the browser, otherwise English or German fixed. Applies to this
  device only; the choice is a cookie in the browser, nothing is stored on the server.
- **On desktop** (from 1000 px width): list and chat side by side, 😊 button, Enter sends, Shift+Enter adds a new
  line.
- **Reload:** ☰ → Reload. The app itself can no longer be dragged, so there is no pull-to-refresh.
- **Tap the version** at the bottom of the ☰ menu to open the project page on GitHub (just a link; the app itself never
  contacts GitHub).

</details>
<details>
<summary><b>🔧 Repeater admin</b></summary>

Off until you set **`REMOTE_ADMIN=1`** in the `.env` and restart the service (`systemctl restart meshlink-chat`).
Then the node page of a repeater or room server shows **Manage** (wrench). Everything runs through MeshMonitor; the token
needs `remote_admin` read + write, and the repeater must be saved as a contact on your device.

- **Log in** with the repeater's admin password. MeshLink Chat does not store it. If you like, **MeshMonitor**
  remembers it encrypted, then "Log in with remembered password" is enough later. The login can take up to 2 minutes.
  MeshMonitor remembers the session; "Log out" forgets it but sends nothing. The button shows the stored route to the
  repeater (direct, hops or flood). The guest password is not enough for managing.
- **Status:** battery, uptime, TX and RX air time, RSSI, SNR, noise floor, packet counters (flood/direct), duplicates, errors.
- **Console:** any repeater firmware command (`ver`, `get …`, `set …`, `neighbors` …), one reply per command.
- **Settings:** read and save name, position and advert intervals; forwarding on/off, send advert, read and sync the
  clock, neighbours (with map), radio settings, version, guest password, reboot.
- **Dangerous commands** (`reboot`, `erase`, `factory` …) only run after you type the repeater's name.
- **Every query is radio traffic**, so nothing runs automatically, only when you press a button.

**Keep in mind:** anyone who can open the app can reconfigure repeaters with it. Only turn it on if only you (or people
you trust with that) have access to the app.

</details>

## Troubleshooting

| Symptom | Cause / fix |
|---|---|
| "MeshMonitor unreachable" | `MM_URL` wrong or MeshMonitor down → `/opt/meshlink-chat/install.sh --check` |
| "MeshMonitor rejects the API token" | token revoked or expired → put a new one in `.env` |
| "No permission …" | give the token user the named permission (table above) |
| No push | HTTPS only; turn it off and on again in the menu, use "Send test notification" |
| Every DM arrives twice as push | MeshMonitor notifies DMs itself → turn off "Direct messages and room posts" under *Notifications* for the source there |
| Map stays grey | the device can't reach the tile provider → pick another map style |

If a data format changed after a MeshMonitor update, `/api/debug` (logged in, in the browser) shows MeshMonitor's
raw responses.

## Security

- Login with the app password, session cookie (HttpOnly, SameSite=Strict, 30 days). After 8 failed attempts per
  address (40 in total) login is locked for 15 minutes.
- The service runs without privileges in a systemd sandbox and may only write to its state directory.
- The Content Security Policy only allows the app's own files and the tile providers. Live connections are limited
  to 50.
- Repeater admin is off by default (`REMOTE_ADMIN`). MeshLink Chat never stores admin passwords.
- The app recognises its own messages by MeshMonitor's ID or your own node ID, not by name: someone writing under your
  name in a channel shows up as a foreign message. Add a second own device with the same name under "My other nodes".
- Please **don't expose it directly to the internet**, only behind an HTTPS proxy or tunnel, ideally with access
  protection.

## Adding a language

All texts live in `public/i18n/`, one file per language (`en.json`, `de.json`). For a new language:

1. Copy `public/i18n/en.json`, e.g. to `public/i18n/fr.json` (file name = language code).
2. Adjust `_meta` at the top: `"name": "Français"` (how it appears in the picker) and `"locale": "fr-FR"`
   (number and date format).
3. Translate the texts. Leave placeholders like `{name}` or `{n}` unchanged. Entries with `"one"`/`"other"` are
   plural forms; languages with more forms may add `"few"`, `"many"` etc.
   ([Intl.PluralRules](https://developer.mozilla.org/docs/Web/JavaScript/Reference/Global_Objects/Intl/PluralRules)).
   Simple HTML like `<b>` or `<br>` may stay.
4. Check it: `node scripts/check-i18n.js`. It reports wrong placeholders and lists missing texts.
5. Roll it out like an update (`./install.sh --update`). The language then shows up in the picker by itself.

If a text is missing in a language, the app shows the English one in that place. So you can also start with a
partial translation.

## Development

```bash
MOCK_PROTO=meshcore MOCK_MEPOS=1 node scripts/mock-meshmonitor.js &
MM_URL=http://127.0.0.1:18080 MM_TOKEN=mm_v1_test APP_PASSWORD=testtest123 PORT=18090 node server/server.js
# → http://127.0.0.1:18090  (password testtest123)
```

The mock is a fake MeshMonitor with made-up nodes, messages and live packets including raw data.
More switches: `MOCK_NODES=300` (many nodes), `MOCK_LIVE=0` (no live traffic), `MOCK_MMVER=4.17.2`
(older MeshMonitor version).

Tests without dependencies: `node --test test/`. They start the server without MeshMonitor and check, among other
things, the login brake, sessions, path tricks and broken cookies.

Texts never go straight into the code: in the app use `T('area.name', { … })`, on the server likewise via
`i18n.translator()`. Add new entries to `en.json` and `de.json` and check with `node scripts/check-i18n.js`
(`scripts/deploy.sh` does this before every upload).

| Path | Contents |
|---|---|
| `server/server.js` | start (and `--check`/`--probe`); everything else lives in modules next to it |
| `server/config.js`, `upstream.js`, `state.js`, `poll.js` | settings and version; MeshMonitor access and its data format (`normNode()`/`normMsg()`); shared in-memory state and live stream (SSE); regular sync with MeshMonitor |
| `server/nodes.js`, `msgs.js`, `dms.js`, `live.js`, `stats.js`, `repeaters.js`, `watch.js`, `ask.js`, `netch.js`, `forensics.js` | the features: node lookups, messages, DMs, live map, statistics, repeaters and watchdog, Ask the app, channels in the mesh, packet forensics |
| `server/routes/` | the `/api/…` endpoints by topic (`index.js` checks login and passes the request on) |
| `server/push.js` | Web push without a library (VAPID derived from `SESSION_SECRET`) |
| `server/i18n.js` | loads the language files, picks the language per device (cookie `ml_lang`, otherwise browser language) |
| `public/` | the PWA: `index.html`, `style.css`, `sw.js`, manifest, icons, Leaflet |
| `public/fonts/` | Inter typeface (SIL Open Font License, `OFL.txt`) |
| `public/js/` | the app as ES modules without a build step: entry `main.js`, basics in `core/` (language, state, API, helpers), views in `views/`, chat in `chat/`, map and packet analyzer in `map/` |
| `public/i18n/` | language files, one per language |
| `install.sh` / `uninstall.sh` | set up, update, remove on the server |
| `scripts/deploy.sh` | install, update, check from your PC |
| `scripts/mock-meshmonitor.js` | fake MeshMonitor for development |
| `scripts/check-i18n.js` | checks the language files against the code |
| `test/` | tests (`node --test test/`) |
| `scripts/make-icons.py` | generates the PNG icons |

## License

MIT, see [LICENSE](LICENSE). Includes [Leaflet](https://leafletjs.com) (BSD-2-Clause, `public/vendor/leaflet/LICENSE`)
and the [Inter](https://rsms.me/inter/) typeface (SIL Open Font License 1.1, `public/fonts/OFL.txt`).
MeshLink Chat is an independent project and is not affiliated with MeshMonitor, MeshCore or Meshtastic.
