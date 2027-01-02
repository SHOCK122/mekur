# Architecture

## Goals and threat model

The server should be able to store, relay and (eventually) compute on
scheduling data while learning as little as possible: not event content,
not event times, and not who schedules with whom. A full database dump
should yield ciphertext, token hashes and public keys -- nothing that
connects an account to an event.

What is **not** defended against: a malicious server substituting public
keys (Phase 11: fingerprint verification), traffic analysis by an observer
with full database *and* request-log access, and script injection into
the web page (the keys are in `localStorage`; Phase 11).

## Keys

| Key | Derived from | Held by | Purpose |
|---|---|---|---|
| Auth key | Password (scrypt -> HKDF) | Sent at login; server stores `sha256` of it | Proves the password without revealing it |
| Encryption key | Password (scrypt -> HKDF) | Client only | Encrypts the account's keyring |
| Identity keypair (X25519) | Password (scrypt -> HKDF) | Public: server. Secret: client only | Address that invitations are sealed to |
| Event key | Random, per event | Every holder's keyring | Encrypts that event's content |
| Capability tokens | Random, per grant | Holders' keyrings; server stores hashes | Authorise reading (view) or writing (edit) one event |
| Ephemeral keypair | Random, per invitation | Sender only, then discarded | Seals one invitation without identifying the sender |

All three password-derived values come from **one** scrypt run (cheap on
low-end devices to pay that cost once), split by HKDF with distinct
labels. Deriving the identity keypair rather than generating it means the
private key never needs separate backup; it is re-derived at every login.

## Architecture decision: capability-based access (supersedes the ACL model)

**Status:** adopted (migration 006), replacing the previous design where
the server stored `group_event_participants` rows linking user IDs to
events. Leftovers of the old model were removed in migration 007.

### The problem with the previous model
Event *content* was encrypted, but the **social graph was not**. The server
could see who shared an event with whom, when, and how often. For the
motivating case -- a source handing a journalist a code to arrange a
meeting -- a breach would not reveal what the meeting was, but would
reveal that those two accounts met. That defeats the point.

### The model
Events are standalone rows with no owner column and no participant table.
Access is by capability:

- `event_id` + **view token** -> may read the row
- `event_id` + **edit token** -> may modify it

The server stores no user->event association whatsoever. A database breach
yields encrypted blobs and capability token *hashes*, with nothing
connecting them to accounts.

### Consequences (all necessary, not optional)

**Users need an encrypted keyring.** With no server-side association,
`GET /events` is unanswerable -- the server cannot know which events are
yours. The client holds `(eventId, viewToken, editToken, eventKey)` per
event, synced as a single opaque encrypted blob per account. An entry for
anything but an event also has an `itemKind`; a version of the app that
doesn't know it keeps the entry and does nothing else with it. The server
learns only the approximate *size* of that blob, i.e. roughly how many
events an account has. That is the one leak accepted by design.

An event's entry can also hold `details`: how this person organises it (its
tags, the item it is under, and its place there). The names of the tags are in one entry of the
kind `tags`, which isn't there until someone changes their tags: until then
they have the default ones. One of the kind `carry` says since when what isn't
done stays on the list. None of it goes into an event, an invitation or a
code by itself (`lib/itemDetails.ts`). Someone can choose to copy two things
out of it when they share an item (#147):

- **The names of its tags** go into the item's encrypted content, so everyone
  who has the item sees them, now and later. Only someone who can edit the
  item can do that, and they can take them out again. That doesn't undo that
  others have seen them. A shared tag with the name of one of the recipient's
  own is that tag for them.
- **The items under it** go into the invitation (below).

Fields that a version doesn't know are written back,
in the keyring and in each entry. But versions from before #137 write back
only the entries, so **new things belong in an entry, never beside them**:
one device that hasn't updated would erase them. Details make the blob
bigger, so its size also hints at how much someone organises.

A list is an ordinary item to the server too. All its entries are in its
encrypted content, so the server sees roughly how long it is, and when it is
changed. What someone ticks is in their check-off file.

The entry of the kind `checkoffs` says where the person's private check-off
file is: an ordinary item to the server, with its key and tokens here
(`docs/plans/checkoffs.md`). The entry of the kind `groups` says, by public
key, in which file the things go that are shared with someone.

*Risk:* the keyring is a single point of failure. Lose it and the events
remain on the server, intact and permanently unreachable, because nothing
else records that access existed. Mitigated by versioning and append-safe
writes, not eliminated.

**Invites need an inbox.** Granting a capability means delivering it. The
inviter writes a blob sealed to the invitee's public key containing the
event id, tokens and key (see "Invitations" below). The server sees that an
account received something, not from whom or about what. Writes must
authenticate as *some valid account* rather than as a specific sender --
authenticating the writer against the recipient would rebuild the graph in
the logs. Abuse is handled by rate limiting, not by identifying senders.
(Inviting needs the recipient's account id, which comes from resolving a
username or a one-time friend code; usernames are therefore not secret.)

**Blocking is client-side.** The server cannot filter on someone's behalf
without knowing who contacts whom. Sender identity travels inside the
encrypted invite; the recipient's client filters. The server never learns
a block list. What a blocked person sent is hidden at once, and deleted when
the block can no longer be undone: at the next action, or when the app opens
again.

**Votes become per-event pseudonyms** (when group scheduling returns --
roadmap Phase 10). A voter is identified by a pseudonym derived from their
capability for that event, not a global user id. The server sees N
pseudonymous voters and cannot link the same person across two events.

**Revocation requires re-keying.** A capability that has been copied
cannot be retracted. Revoking a token stops *new* access; existing holders
keep it until the event is re-keyed and redistributed to remaining
participants. Join codes must therefore be treated as sensitive as
passwords, and the UI says so. The server can revoke a token, but the app
doesn't offer that yet, so it must not promise it.

### Unified event model
Group and personal events collapse into one type. A personal event is one
whose capability has been granted to exactly one person; a shared event
has more. End time is optional (open-ended events). This removes the
"convert a private event into a group event" operation entirely -- sharing
is just granting a capability. Candidate slots and voting will be optional
additions to the same type (Phase 10), not a second type.

### What the server can still infer
The private check-off file is one item that is saved whenever something is
checked off. So until it is saved on a fixed schedule (#153, before the MVP),
its modification times show when that happens, though not what it was.

People who share items by name keep those check-offs in a file they have in
common (`lib/groupFile.ts`). Several accounts read and save that one item, so
with its logs **the server can work out that these accounts share
something**. The owner accepted that (`docs/plans/checkoffs.md`). It can't
tell which items or how many: the items' own content says where the file is,
and that is encrypted. In the file, each item has a section of its own,
encrypted with a key that comes from the item's key. So someone who has one of
the items can't read the others. They can see how many sections there are, and
with a changed app they could erase them. Each device keeps a copy to restore
its own from. Someone who leaves an item may still have the keys, and the app
doesn't claim otherwise.

Honest accounting of the residual leak: row counts and timestamps
(creation and modification times of events and keyrings), approximate
keyring size, encrypted payload sizes, and traffic patterns. Timing
correlation between two accounts' requests remains possible for an
observer with full database *and* log access. In `invite` registration
mode the server knows each account registered with *some* valid invite
code, not which one: a used code is deleted in the account-creating
transaction (deleted rather than flagged, since a flag would share the new
account row's transaction id), and no column, timestamp or log in the
live database ties a code to an account. The link isn't gone from disk,
though: until PostgreSQL vacuums the deleted row, its dead tuple (which
still holds the code's hash) carries the same transaction id as the new
account row, and the write-ahead log records both in one commit until it
is recycled. Copies of the database files keep the link for as long as the
copy exists: volume backups, `pg_basebackup` base backups and WAL
archives. Someone holding such a copy, or a superuser inspecting pages
before vacuum, could therefore tie a code to an account, and since the
operator knows who received each code, name the account. Plain SQL
queries and `pg_dump` can't. Defeating timing correlation needs mixnet
or private-information-retrieval techniques and is out of scope; it is
documented here rather than implied to be solved.

## Invitations (sealed envelopes)

An invitation carries an event's id, a view token and the event key,
sealed to the recipient's identity public key
(`packages/crypto`: `sealToRecipient` / `openSealed`):

1. The sender generates a fresh **ephemeral** X25519 keypair.
2. The content key is HKDF(ECDH(ephemeral, recipient), salt = both public
   keys). The ephemeral public key travels in the clear as `epk`; it is
   linked to no account, so the envelope identifies nobody.
3. For a **named** invite, the sender adds, *inside* the ciphertext, their
   static public key plus an HMAC keyed by ECDH(sender, recipient) over
   `epk` and the payload. Only the real sender (or the recipient) can
   compute it, so the recipient gets a verifiable sender identity and the
   server gets nothing. A proof that doesn't verify makes the whole
   envelope fail to open.
4. For an invite to someone reached by **one-time friend code**, step 3 is
   skipped: the code exists so that no identity is exchanged, in either
   direction.

If the sender chooses it, the invitation also has the items under the event:
the id, view token and key of each, and which of the others it is under. It
is always view access. The recipient's keyring keeps the arrangement from
then on, and later changes to the sender's aren't sent. The recipient isn't
told about anything else: not that the event is itself under something, and
not that an item was left out (those the sender can only view, or that were
deleted since). What was under such an item goes under the next one up. An
event code is always for one event.

A named invitation also says what the event is called and when it starts (for
one that repeats, when it is next on), so that the recipient can decide before
accepting. That is what it was when it was sent. Reading the event instead
would always be current, but would show the server that someone reads it before
they accepted anything. The title is cut to 100 characters by both sides, since
the sender's app isn't trusted, and the title and start are filled up to a
fixed size, so the envelope's size says nothing about them. An invitation by
one-time code has neither: nothing from someone unknown is shown.

**What the server can still see:** the size of the envelope, and so roughly
how many items are in it. Each adds about 300 bytes. When it is accepted, the
app asks for all of them in one request, as it does for the whole schedule
each time it opens.

This replaced an earlier scheme that encrypted with ECDH(sender static,
recipient static). Since the server records no sender, recipients had no
way to know whose public key to use, and only self-addressed invites ever
opened.

**Messages that an app doesn't know** are for a newer version, so it keeps
them and shows nothing: the newest 50, for 30 days. It deletes the rest, and
what it can't open. The server returns the newest 200 messages, so what stays
can't push invitations out of view.

**Connections and blocks** live on the recipient's device, keyed by the
sender's verified public key. The display name in an invite is
self-described; a saved connection's name takes precedence. The server
never learns a block list.

**Friend codes** are single-use: resolving one replaces it in place, and
nothing records who used whose code (migration 007 removed a
`consumed_by` column that did).

## Group scheduling (planned -- roadmap Phase 10)

Not currently built. The design carried over from the ACL era, adapted to
capabilities:

1. Candidate time slots live inside the encrypted event content, keyed by
   opaque slot ids. The server stores only the ids.
2. Each holder ranks slot ids under a per-event pseudonym derived from
   their capability, so the server sees `(pseudonym, slot_id, rank)` and
   nothing else -- no times, no titles, no account ids.
3. The server resolves with a pluggable aggregation rule (default: lowest
   rank sum, Borda-style; alternative: minimise the worst individual rank)
   and returns a slot id that every client can already map to a time.

Terminology note: this is preference aggregation (a voting rule), not
stable matching -- Gale-Shapley solves two-sided matching, a different
problem.

## Scaling

- **Stateless API, verified.** Auth is a JWT or an API-key hash lookup; no
  session store or in-process caches. Two instances against one database
  interoperate (tokens and data). Concurrent startup is safe: migrations
  take a Postgres advisory lock (`apps/api/src/db/migrate.ts`).
- **No background queue.** Everything happens inline except push delivery:
  requests don't wait for it, each attempt has a 5-second limit, and one
  that fails, or is cut off by a restart, isn't retried. The message
  itself is already in the inbox. Every push has the same text: the server
  can't tell what a message is, and other people may see the screen.
- **Push sending is limited** (`services/notificationService.ts`). Each user
  is notified one round at a time, and deliveries during a round share one
  round after it, so several invitations within moments show as one or two
  notifications. At most 50 push requests run at once, with 200 waiting;
  beyond that, pushes are dropped. The limits are held in each process and
  cover only work in progress, so instances don't need to share them.
- **Push endpoints** must be `https` on port 443 at a public address,
  checked when subscribing and when sending. There is no fixed list of push
  services, so less common browsers and self-hosted services work. Each
  user keeps their 20 newest subscriptions.
- **Every list is bounded.** Batch reads take at most 500 capabilities, so
  the client reads a larger schedule in several requests; the inbox returns
  the newest 200. The server can see that such requests come together, and
  so about how many items an account has. The size of the keyring already
  shows that.
- **Behind a proxy**, `TRUST_PROXY` must list the proxy's address or range
  (docker-compose sets `uniquelocal`, the private ranges), or every request
  appears to come from nginx and all users share a single rate-limit
  bucket. Hop counts aren't accepted: since Fastify 5.12 a numeric value
  trusts nothing, because a count can't tell the proxy from a client
  faking the header.

**Measured** with `apps/api/scripts/loadtest.ts` (dependency-free; see the
file for why autocannon was dropped): one API instance, Postgres and the
load generator on one machine, concurrency 20, rate limits raised. A
rough baseline, not a network-realistic production number.

| Endpoint | Throughput | p50 | p99 |
|---|---|---|---|
| `GET /health` | ~3,370 req/s | 4.5ms | 16.9ms |
| `POST /events` | ~1,000 req/s | 17.9ms | 48.4ms |
| `POST /events/batch-read`, 100 capabilities | ~430 req/s | 44.9ms | 83.7ms |

Batch read was rewritten from two queries per presented capability to one
query per request. Same machine, same 100-capability batch: **48 req/s,
p50 398ms before; 432 req/s, p50 45ms after** (~9x).

Not yet verified: multi-machine latency, connection-pool exhaustion far
beyond the tested concurrency, multi-region deployment.

The Docker Compose stack targets small self-hosted deployments on one
machine. Scaling further is more instances of the same stateless API
behind a load balancer, then Postgres read replicas -- not a
re-architecture.

## Offline behaviour

What exists today:

1. **App shell** -- precached by the service worker; the app loads with no
   network.
2. **Event data, read-only** -- the last synced, decrypted event list is
   cached in `localStorage`. If loading fails, the cached copy is shown
   with a notice: that the device is offline if no answer came, or else
   that the schedule couldn't be updated just now. If the server refuses the session instead, the
   page says that it has ended and offers to sign in again.

What does **not** exist: offline *edits*. An earlier version of this
document described a mutation queue (`mutationQueue.ts`, `sync.ts`); that
code was lost in a sandbox reset and never rebuilt. Rebuilding it is
roadmap Phase 9, to this design:

- Queue creates/updates/deletes while offline; collapse before replay
  (repeated edits become one write, a delete supersedes earlier edits, a
  create+delete pair vanishes).
- On replay, compare the `updatedAt` last seen with the server's. If it
  moved, another device changed the event: surface the conflict rather
  than overwrite it. Last-write-wins is less code but silently destroys
  the other change.
- Not a CRDT: an event has one logical writer at a time, so there is no
  concurrent multi-writer merge to perform.

Online edits follow the same rule. A save reads the event again first and
applies only what was changed here (`lib/mergeChanges.ts`). It then sends the
`nonce` of the envelope it read as `expectedNonce`. The server compares that
inside the `UPDATE` and answers 409 if another version is stored, and the app
starts again from the newest one, at most five times. The nonce is new on
every save and was already in the envelope, so the server learns nothing.
`updated_at` isn't used: the API returns milliseconds and PostgreSQL stores
microseconds. If both devices changed the same field to different values,
nothing is saved and the person is told; saving again replaces it. Requests
without `expectedNonce`, as from scripts, always replace what is stored.

Note that the offline cache holds **decrypted** content. Encrypting it
would add nothing while the encryption key sits beside it in the same
storage; that is fixed together with key storage in Phase 11. So while
someone is signed in, anyone who can use that browser can read their events
without a password.

Signing out removes the keys and the cached events of every account from
the device, and a refresh that is still under way stores nothing afterwards.
Connections and blocks stay, in readable form: they exist only on the
device, so removing them would lose them.

## Client

- A Progressive Web App (Vite + React), structured as: `lib/` for
  network, crypto and pure logic (timeline geometry, recurrence,
  fractional ranks); `hooks/useEvents` for loading and mutations;
  components that only decide what to show.
- The timeline is the main view, with a list of today's items beside it
  (`TaskList`). What is on the list is worked out on the client
  (`lib/taskList.ts`, and `lib/taskOrder.ts` for the order), like everything else about when events happen.
  Every event action -- edit, repeat,
  skip/restore or move one occurrence, share, delete, or remove a view-only event
  from your own schedule -- is reachable from the event's edit panel.
- Native iOS/Android would start as the same PWA in Capacitor, with a
  native rewrite only if real usage shows it's needed.

## Future: advertising (separate project, constraints recorded here)

Not built, and intended to live in its own project talking to this one
through a narrow interface. Recorded here because the requirements collide
with the capability model, and the collision is far cheaper to resolve on
paper than in a schema.

### The collision
Two requirements reintroduce what the capability model exists to remove:
"users earn revenue from ads they receive" implies counting impressions per
user, and "save a user's brand associations" implies a server-side
user->preference link. Both are the server knowing things about
identifiable people.

### Constraints any implementation must satisfy
1. **No server-side user->content association.** The server cannot read
   schedules -- that property must not be weakened to enable targeting.
2. **Matching happens client-side.** The server publishes an ad catalogue;
   the client, which holds the only decrypted copy of the schedule, matches
   locally. This falls out of the existing design rather than being bolted
   on.
3. **Attribution via anonymous tokens, not user records.** See below.
4. **Opt-out by default**, with the second tier a separate, explicit opt-in.

### Attribution: why single-use blind tokens over stable per-user tokens
A tempting simplification is one stable token per (user, ad), counting
requests from it. It does produce the two aggregates needed -- per-ad
totals to bill advertisers, per-user totals to pay users -- without any
per-impression user record.

It is nonetheless weaker than it appears, and the weakness is the one that
matters. A stable token is a **long-term pseudonym**. Requests carry IP
addresses, timing and TLS fingerprints, so two tokens used in one session
can be correlated and the profile reassembled. And deanonymisation is
retroactive: identify the person behind a token once and every past and
future request under it becomes theirs. This is close to how third-party
cookies worked, which the industry has spent a decade moving away from.

**Preferred: single-use blind-signed tokens** (Privacy Pass; used by Brave
Ads, alongside Apple's Private Click Measurement and Google's Attribution
Reporting API, which add aggregation and noise). The client receives a
batch of blind-signed tokens; at redemption the server verifies
authenticity but **cannot link a token to its issuance**. The same two
aggregates fall out, and unlinkability survives correlation. Cost is one
additional crypto primitive with mature libraries available.

The stable-token scheme is recorded as an acceptable fallback if
simplicity ever has to win, with its limitation understood rather than
forgotten.

### Tier two, and a tension worth naming
Higher-value targeting works precisely because those users are more
identifiable. The privacy guarantee therefore stands against a real and
persistent economic incentive to erode it, and whoever operates the server
will always have a reason to weaken it a little further.

That makes it worth deciding deliberately whether anonymity is
**architecturally enforced** (the server *cannot* deanonymise) or **policy**
(the server *promises* not to). Only the former survives a change of
ownership, an acquisition, or a subpoena. Tier-two associations should
therefore be stored under a user-controlled, resettable pseudonym that the
server cannot join to an account -- not under a user id with an access rule
in front of it.

### Why a separate project
Keeping this out of the scheduling codebase protects the core privacy
property from being gradually compromised by commercial requirements, and
keeps this project's threat model small enough to reason about. The
interface should stay narrow: a read-only ad catalogue out, anonymous
redemption tokens in.
