# Changelog

**English** · [Deutsch](CHANGELOG.de.md)

What changed from version to version, in plain words. The newest version is at the top.

**Update:** `cd /root/meshlink-chat && git pull && ./install.sh --update`. Open apps reload by themselves afterwards.
**Back to an older version:** `git checkout v1.10.7 && ./install.sh --update` (use any tag).

## At a glance

| Version | Date | Highlights |
|---|---|---|
| [1.13](#1135--2026-12-07) | Dec 2026 | Map and nodes in detail: live popup with text, open packet, node profile, @ picker |
| [1.12](#1120--2026-12-03) | Dec 2026 | Channels on the mesh: find and add public hashtag channels |
| [1.11](#1112--2026-12-03) | Dec 2026 | Statistics with packet forensics, foreign channels and automations |
| [1.10](#1107--2026-12-01) | Nov 2026 | Server settings in the app, channels & scopes, DM diagnosis, splitting long messages |
| [1.9](#190--2026-11-27) | Nov 2026 | Statistics for everyone, airtime, Ask the app |
| [1.8](#181--2026-11-25) | Nov 2026 | New look with own icons |
| [1.5–1.7](#170--2026-11-25) | Nov 2026 | Bottom bar, filters, contacts with route, app as modules |
| [1.4](#146--2026-11-19) | Nov 2026 | Repeater admin |
| [1.0–1.3](#130--2026-11-15) | Nov 2026 | First version, two languages, repeater packet traffic |

---

## 1.13.5 – 2026-12-07

- Tapping a reaction emoji now shows who reacted (a small sheet with the names), which previously only worked by hovering with a mouse and could not be done on a phone. Tapping no longer sends your own reaction by accident. New reactions are still added by long-pressing the message; MeshCore reactions cannot be taken back.

## 1.13.4 – 2026-12-06

- Reactions (emoji) that others send to your messages are now shown again, as a small emoji under the message – on your own messages and on other people's. MeshMonitor delivers reactions on a separate channel that never appears in the normal message list, so the app did not turn them into something it could display. Only the emoji is shown, never the raw reaction text or any id.

## 1.13.3 – 2026-12-05

- Live map, packet window and packet list now show the sender of channel messages (own channels). MeshMonitor's packet log only contains the text; the sender now comes from MeshMonitor's own "decode packet" function. Nothing is sent to the mesh, keys stay in MeshMonitor, results are kept in memory only (at most 500).
- Route type "TRANSPORT_FLOOD" was cut off to "TRANSPORT_FL" on the live map; it now reads "Flood with scope".

## 1.13.2 – 2026-12-05

- Map: tapping a live packet trace now opens the details in the same window as a node profile (right side on a PC, from the bottom on a phone) instead of a map popup. The map no longer jumps when it opens, and long paths with many hops can be scrolled instead of being cut off.

## 1.13.1 – 2026-12-05

- Right after a service restart the app could briefly get an empty node list if it loaded exactly during the first sync with MeshMonitor. It now waits for that sync.

## 1.13.0 – 2026-12-05

**New: map and nodes in detail** (MeshCore)

- **Live map:** Tapping a packet trail now also shows **who sent** it, in **which channel**, and the **text** (for your own channels that MeshMonitor can read; shortened when space is tight). Foreign channels show the found hashtag name or the ID.
- **Open packet** right from the live window: the same packet window as in the analyzer, byte by byte, as a sheet over the map. Closing returns to the map, which keeps running; zoom and position stay.
- **Node profile:** Tapping a node on the map opens a panel over the map (desktop on the right, phone from the bottom: drag up = large, swipe down = close). From the last 24 h of the packet log it shows packets from the node, adverts, how much it relayed (and its share of the traffic you hear), how you hear it (directly / as the last repeater, with average SNR), neighbours on paths, most common paths and the latest packets to tap. Plus distance and direction from you.
- **Full profile** on the node page, additionally with packet types, latest adverts, ID width on paths and the node's clock offset. “Ask the app” mentions the last 24 h of traffic as well.
- Counted honestly: everything only as seen by your companion. When several nodes share a 1-byte ID, such matches count as “uncertain”; nothing is guessed.
- **@ picker in channels:** typing `@` shows who wrote in this channel, newest first. Keep typing to filter; tap or Enter inserts `@[Name]`.
- Leaving the map with a window open leaves nothing running in the background (no polling, no animations).

**Improved**

- **Splitting long messages:** parts are now the same length instead of “first one full, rest in the last”, and every part stays at least 10 bytes below the limit (one more part if needed, at most 4). Full packets are on air the longest and got lost more often, especially the first part.
- Live map: “without position” no longer counts packets that were only skipped because too many were flying at once. Those now show separately as “skipped”.
- Wide layout: the bottom bar appears right away, also when only the chat list is open.

**Internal, no visible change**

- The server is split from one big file into modules by topic (`server/*.js`, `server/routes/`). Checked by comparing that the old and new server give the same answers.

## 1.12.0 – 2026-12-03

**New: Channels on the mesh** (☰ → Network, MeshCore)

- Shows public hashtag channels you haven't subscribed to yet, from the packet log of the last 24 h: messages, last activity, beat, scope and the last 3 messages as a preview.
- **Add** puts a channel on your companion with one tap (after a short confirmation that shows the free slots).
- A channel's name is never transmitted, so the app checks names against real packets: common names, your scopes and **hashtags mentioned in messages** (“come over to #city”). A match is certain because check code and decryption both have to fit.
- Channels without a known name are listed below; tap one to test names. Real private channels stay unreadable.
- Computed fresh and kept in memory only. Needs the `packetmonitor:read` permission, and write permission on channels to add one.

## 1.11.2 – 2026-12-03

**Heard repeaters on DMs, with names**

- When a DM goes along a fixed route, the bubble now names the repeater your device heard passing it on, with its SNR. Below it is the rest of the learned route to the recipient: “RPT 1 · then via RPT 2 › RPT 3 to the recipient”.
- This also works without ✓✓. Before, the app only knew the route after delivery and showed “First repeater on the route”. The server now remembers which route the DM went out on (in memory only).
- New: this changelog.

## 1.11.1 – 2026-12-02

**Statistics easier to read**, also for people who don't know MeshCore.

- **Foreign channels:** channels sending on a fixed beat (beacons, bots, automations) are always at the top, even if they send rarely. Below them, the busiest channels.
- **Regular senders** in plain sentences: “#45 polls 3 devices · ~every 30 min” instead of lists of IDs. A device polling several others on the same beat shows as one line.
- **At a glance** names how many foreign channels send on a beat, and the busiest automation on the mesh.
- **Packet types** with a short explanation; unknown ones are called “Unknown type 12”.

## 1.11.0 – 2026-12-02

**Statistics with packet forensics (MeshCore)**

- **Why so many packets?** Goes from “received” via “unique packets” to “messages for you”, with the share of copies (the same packet via several repeaters), mesh traffic and foreign channels.
- **Foreign channels:** channel ID, scope and beat. Automations stand out: fixed interval, around the clock, always the same packet size.
- **Regular senders:** requests or DMs between the same devices on a fixed beat.
- **Test names:** a guessed hashtag name is checked against the check code of real packets, so a match is certain. Private channels with a random key stay unreadable.
- Sections with a jump bar; tapping opens details (history, time of day, first repeater, receive paths).
- Everything is computed fresh from MeshMonitor's packet log each time and kept in memory only.

## 1.10.7 – 2026-12-01

**More reliable DM delivery (MeshCore)**

- If no DM reached a contact in the last 2 hours, MeshLink resets the old route before sending. The DM then goes by flood, the companion learns the fresh route from the ACK, and further DMs go direct again. This saves three failed attempts on a stale route.
- **“Always send DMs by flood”** per contact (contact details → Connection) for contacts whose route keeps changing.
- A `[dm]` line in the log shows when a DM goes by flood.

## 1.10.6 – 2026-12-01

**Split messages wait for each other**

- DM: the next part only goes out once the previous one is delivered (✓✓). If that fails, the app stops and the rest is back in the input field.
- Channel: the next part waits for the first echo from a repeater.
- “Send again” also counts MeshMonitor's automatic resends.
- Repeater admin: “No status received” counts as a missing answer, not an error.

## 1.10.5 – 2026-11-30

**Split long messages** (☰ → Settings, per device, off by default)

- Messages that are too long are split into up to 4 numbered parts `(1/2)`. Splits prefer sentence ends and never cut through umlauts, emoji or mentions.
- The counter shows beforehand how many parts it will be. Every part costs airtime, hence at most 4.

## 1.10.4 – 2026-11-30

**Sending without false alarms**

- If MeshMonitor answers slowly because the companion is busy, the app no longer reports an error. It waits and checks whether the message got through anyway.
- “Send again” shows MeshMonitor's waiting time as a countdown.
- If MeshMonitor can't deliver channel messages, MeshLink takes another route for 6 hours, so mentions work again.

## 1.10.3 – 2026-11-29

- Older own channel messages no longer show up as “new” in the log on every poll.

## 1.10.2 – 2026-11-29

- **Fix:** since 1.10.0 the heard repeaters were missing on your own channel messages.
- **New:** ☰ → Tools → **Log**: the last 600 lines of the server console, with keys and passwords blacked out.

## 1.10.1 – 2026-11-29

- “Ask the app” no longer mistakes questions for node names (a node called “Repeater” hijacked every question about repeaters).

## 1.10.0 – 2026-11-29

**Server settings, channels & scopes, DM diagnosis, hardening**

- **Server settings in the app** instead of `nano`: poll interval, history, session length, source, app password and more. Token and address deliberately stay with the console.
- **Channels & scopes:** create, rename and delete them on the companion. Deleting asks you to type the name.
- **“Why?”** on DMs without a receipt: checks recipient, route and heard copies and suggests the next step.
- **Repeater watch** also alerts on high airtime and rising noise.
- Channel echoes come straight from MeshMonitor.
- **Hardening**, e.g. against a broken language cookie, plus automated tests.

## 1.9.0 – 2026-11-27

**Statistics for everyone, airtime, correct repeaters on DMs, Ask the app**

- **Statistics at a glance:** a summary in plain sentences, a “Your messages” card and a **?** explanation on every card.
- **Airtime:** how much of the time the air was busy, plus the transmit time of your favourite repeaters against the 10 % limit.
- **New on the mesh:** nodes heard for the first time.
- **Correct repeaters on your own DMs:** on a fixed route the heard copy only names the rest of the route. MeshLink looks up the copies in the packet log and shows who really transmitted.
- **Ask the app:** questions in your own words, e.g. “Who renamed themselves?” or “How busy is the air?”. No AI, nothing leaves your setup.

## 1.8.1 – 2026-11-25

- **Fix:** the statistics PDF on a PC only showed “Counting messages …”.

## 1.8.0 – 2026-11-25

**New look**

- Light header bar, green only as an accent, own line icons instead of emojis, bundled Inter typeface.
- New node page with fixed actions (Message · Map · Favourite · Ping · Manage).
- **System · Light · Dark** switch, swipe right to reply, subtle motion.

## 1.7.0 – 2026-11-25

- Internal rebuild without visible changes: the app now consists of modules instead of one big file. Still no build step and no dependencies.

## 1.6.0 – 2026-11-25

- **Contacts** show type, stored route and key prefix; ⋮ opens a menu.
- Channels with their own scope carry a 🔒 tag. Repeater login shows the route to the repeater.

## 1.5.0 – 2026-11-25

- **Bottom bar:** Chats · Contacts · Map · Repeaters · More.
- **Chat list** with a search line and filters: All · Unread · ★ · DMs · Channels.

## 1.4.6 – 2026-11-19

- In a busy mesh, a DM's ACK did not show up in the app although MeshMonitor showed it as delivered. Fixed.

## 1.4.5 – 2026-11-17

- The MeshMonitor version is detected again, so the full message lengths apply again.

## 1.4.4 – 2026-11-17

- Fixed channel colours per kind (hashtag, private, Public), better visible switches in dark mode.

## 1.4.3 – 2026-11-16

- The guest password can't be removed through MeshMonitor; the app now says so instead of reporting “deleted”.

## 1.4.2 – 2026-11-16

- Fixes from a code review. Among others, someone using your name no longer shows up as “you”, and every source keeps its own read state.

## 1.4.1 – 2026-11-15

- On phones, the input line no longer slips off screen after a reload.

## 1.4.0 – 2026-11-15

**Repeater admin** (off by default, `REMOTE_ADMIN=1`)

- Status, console and settings of a repeater through MeshMonitor. Dangerous commands only run after you type the name.
- Load neighbours page by page and show them on the map.

## 1.3.0 – 2026-11-15

- Sort channels (as on the device, newest, most, A–Z). Channel icon by kind: # hashtag, lock private, globe Public.

## 1.2.1 – 2026-11-15

- Repeater echoes are matched by the packet's fingerprint; echoes after a resend now count.

## 1.2.0 – 2026-11-14

- **Packet traffic of your repeaters** per hour and day, from their own counters. Nothing is estimated.

## 1.1.0 – 2026-11-14

- The whole app in **English and German**, switchable per device. More languages via `public/i18n/<code>.json`.

## 1.0.0 – 2026-11-14

**The first version**

- Chat with channels, DMs, replies, reactions and mentions; repeater echoes under every own message.
- Map with live packets, packet analyzer, tools (traceroute, ping, reset path), statistics as PDF, push.
- Talks only to the MeshMonitor API, stores nothing but push subscriptions, no npm dependencies.
