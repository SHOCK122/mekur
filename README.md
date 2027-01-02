# Schedule App

An open-source, end-to-end encrypted scheduling application. Self-hostable
via Docker, usable by both humans and agentic AI clients, and designed to
work on flaky connections and low-end devices.

**Status:** single-user scheduling, sharing, and the timeline work end to
end. Group scheduling (candidate slots + voting) is not currently
available. See [`docs/ROADMAP.md`](docs/ROADMAP.md) for what's built,
what's deferred, and what's next.

## Where it's going

An everyday planner for ordinary people: a to-do list, a calendar and a
planner in one, private without making a fuss about it. See
[`docs/PRODUCT.md`](docs/PRODUCT.md). In order:

1. **Tasks** (web, targeting mid-February 2027): goals, moments and
   events as one kind of item, nesting ("brush teeth" under "wake up"),
   checking off, missed counts, deadlines that rise as they near, tags
   (work, life, birthdays) and plain lists.
2. **Offline editing.**
3. **A floating task list and timed reminders.**
4. **Mobile, desktop and watch apps.**
5. **Group scheduling.**
6. **Opt-in ads on shopping lists**, last, with nothing shared with
   advertisers.

## What it does today

- **Timeline** — a real time axis from minutes to years, down the page or
  across it in either direction, with a live present-time marker. Drag an
  event's edges to change its times, drag it away from the base to raise its
  priority. In vertical layouts, names that don't all fit become a list that
  moves the timeline with it, and columns for the time, day, month and year
  open from the right edge and move the timeline too.
- **Today's list** — what is on today, the most urgent first, beside the
  timeline or above it on a phone. It stays still while you use it. What
  wasn't done stays until you check it off, reschedule or dismiss it. Past
  events wait in a group of their own, "Did these happen?".
- **Deadlines** — a day, or a day and a time. Something with only a
  deadline is on the timeline when it is due; something that repeats can be
  due a few days after each start, with a mark in its own row. In the list it rises and
  stands out more as that nears.
- **Tags** — *work*, *life*, *birthdays* and your own, as many per item as
  you like. Only you see them, unless you share an item's tags with everyone
  who has it. Show or hide each in one tap.
- **Items under other items** — "Brush teeth" under "Wake up", in your own
  order. Check off "Wake up" and "Brush teeth" is next. An invitation can
  bring them along.
- **Lists** — groceries, books to read, anything. Add entries one after
  another, tick them, clear what is ticked. A list can be shared like an
  event.
- **Encrypted events** — title, times, location, notes and recurrence are
  encrypted on your device with a per-event key. The server stores
  ciphertext and never learns which events are yours.
- **Recurring events** — any interval ("every 37 minutes", "every 2
  weeks") or chosen days of the week, with an optional end date. Skip a single occurrence and restore
  it later.
- **Priority and importance** — stacking order uses fractional ranks (one
  write per reorder, no ties); "important" is a separate flag that changes
  styling only.
- **Sharing** — invite someone by username, or by their one-time friend
  code (which keeps both of you anonymous to each other), or hand out an
  event code. Invitations are sealed so the server can't tell who sent
  them. Connections and blocks stay on your device, and a block can be undone.
- **Works offline for reading** — the app shell and your last-synced
  schedule load with no network. Offline *editing* is on the roadmap.
- **Push notifications** — optional, deliberately generic ("You have
  something new in mekur."): the server can't read your events, so it can't
  leak them.
- **Agent-friendly API** — API keys for programmatic clients; the REST
  surface is documented via OpenAPI at `GET /api/openapi.json`.

## Design principles

- **Encrypted by default, and no social graph.** Access is by capability
  token, not by account: the database holds no link between users and
  events. See [`docs/ARCHITECTURE.md`](docs/ARCHITECTURE.md) for the model
  and its honest limitations.
- **Self-hostable.** A single `docker compose up` runs the whole stack.
- **Measured, not asserted.** Statelessness is verified with two instances
  on one database, and throughput numbers are real measurements.
- **Honest about gaps.** Known limitations are written down in the roadmap
  rather than quietly omitted.

## Quick start (Docker)

```bash
git clone https://github.com/SHOCK122/mekur.git
cd mekur
cp .env.example .env
```

Then edit `.env` and set real values — the stack intentionally refuses to
start with placeholders:

```bash
# a long random string
openssl rand -base64 48

# a VAPID keypair for push notifications
npx web-push generate-vapid-keys
```

```bash
docker compose up --build
```

Open **http://localhost:3080**. Register an account and you're going.

> The API container isn't published to the host — nginx serves the app and
> reverse-proxies `/api/*` to it over the internal Docker network.

### Who can sign up

`REGISTRATION_MODE` in `.env` controls registration:

- `open` (the default): anyone who can reach the server can register.
- `invite`: registering needs a single-use invite code.
- `closed`: nobody can register. Existing accounts still sign in.

In `invite` mode, create codes inside the running api container:

```bash
docker compose exec api node apps/api/dist/cli/invites.js create --count 5
docker compose exec api node apps/api/dist/cli/invites.js list
```

`create` prints each code once, next to a short label. Copy the codes
then: only a hash of each is stored, so they can't be shown again. `list`
shows how many codes are unused, and the label and creation date of each.
A code is deleted when someone registers with it, so used codes drop off
the list. The live database records no link between a code and the
account that used it, but copies of the database files (volume backups,
base backups, WAL archives) can keep one for as long as they exist; see
`docs/ARCHITECTURE.md`. During
development, `npm run invites:create -- --count 5` and
`npm run invites:list` in `apps/api` do the same, after `npm run build`.

## Quick start (development)

Requires Node.js 22+ and a local PostgreSQL.

```bash
npm install
npm run test        # every package's test suite
npm run typecheck   # typecheck every package

cd apps/api && npm run dev    # API on :3000
cd apps/web && npm run dev    # PWA (Vite prints the URL), proxies /api to :3000
```

API tests run against a real PostgreSQL instance, not mocks (test files
run one at a time, since they share the database):

```bash
createdb scheduleapp_test
TEST_DATABASE_URL=postgres://postgres:postgres@localhost:5432/scheduleapp_test npm run test
```

Load testing against a running instance:

```bash
cd apps/api && BASE_URL=http://localhost:3000 npm run loadtest
```

### End-to-end tests

Playwright drives a real browser through the main journeys (register and
sign in, create events, share one, keyboard-only use, invite-mode
registration) and runs an axe accessibility check on each screen. It
needs PostgreSQL, like the API tests, and a Chromium build once:

```bash
npx playwright install --with-deps chromium   # once; the dev container does this
npm run e2e
```

It starts its own servers and never touches the development ones: an API
on port 3100 (plus an invite-mode API on 3101) using the
`scheduleapp_e2e` database, created and migrated if missing, and a web
dev server on 5273. Set `E2E_DATABASE_URL` to use another PostgreSQL;
the database name must stay `scheduleapp_e2e`. Only one run at a time
fits on a machine: a second one stops at once and says that a port is
already used. Wait for the first to end, then start it again. Failures
leave a trace in `test-results/`; open it with
`npx playwright show-trace <path>`.

## Project structure

```
apps/
  api/      Fastify backend (TypeScript, PostgreSQL)
  web/      Progressive Web App client (React + Vite)
packages/
  shared/   Shared types and validation schemas (Zod)
  crypto/   Client-side encryption (X25519, XChaCha20-Poly1305, scrypt, HKDF)
e2e/        Playwright end-to-end tests (npm run e2e)
infra/
  Dockerfile.api, Dockerfile.web, nginx.conf
docs/
  ARCHITECTURE.md   threat model, keys, capability model, invitations, scaling
  PRODUCT.md        who it's for, principles, non-goals, priorities
  ROADMAP.md        phase-by-phase status, decisions, known gaps
```

## Security notes

- Passwords never leave your device. A single scrypt run derives an auth
  key (proves your password to the server), an encryption key (encrypts
  your keyring), and an X25519 identity keypair (receives invitations).
- The server stores a hash of the auth key it receives — a leaked database
  alone isn't a usable login credential.
- Each event has its own random key; capability tokens are stored only as
  hashes. A database dump doesn't reveal who can reach which event.
- API keys can't mint further API keys; only a signed-in session can.
- **Known limitation:** your keys live in `localStorage` so a refresh
  doesn't sign you out, which means an XSS bug could read them. The page is
  served with a strict CSP to make that harder; proper hardening is tracked
  in the roadmap. Your events are kept there too, unencrypted, so you can
  read them offline: while you're signed in, anyone who can use the browser
  can read them. Signing out removes the keys and the events. The people
  you've connected with or blocked stay listed on the device.
- **Known limitation:** public keys come from the server, so a malicious
  server could substitute its own. Key fingerprint verification is on the
  roadmap.

## Contributing

The architecture is still settling. [`docs/ROADMAP.md`](docs/ROADMAP.md)
tracks the current phase, decisions made along the way, and known gaps.

Every phase ends with a bughunt pass — actually exercising what was built,
not just re-reading it — with regression tests for anything found. Several
real bugs have been caught this way.

## License

AGPL-3.0-or-later. Chosen deliberately for a self-hostable service: anyone
running a modified version as a network service must also share their
modifications.
