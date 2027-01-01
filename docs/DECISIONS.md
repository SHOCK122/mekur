# Decisions

Settled decisions, newest first. One entry per decision: date, decision,
reason. To change one, add a new entry that supersedes it; don't edit the
old one.

## 2026-12-31: Check-off files use a smaller format, before the MVP

**Decision:** The check-off file (#150) gets a smaller format before the MVP
is published (#253): packed bitmaps and a packed log inside ordinary JSON,
without compression. For one-off items and list entries it keeps a short
fingerprint instead of the id. So it can say whether something is done, but
can't list those items by itself.

**Reason:** A busy person's file would have grown to about 150 KB in five
years, and this one stays under 32 KB. With the fixed schedule (#153) every
file is sent every 5 minutes, so that is less data for everyone. Changing it
is cheapest while only the owner has such a file. Nothing in the app lists
what is in the file, and no planned issue needs it. Compression was left out,
because sizes would then also depend on what is in the file.

## 2026-12-31: A second design only when there is much to gain

**Decision:** The four design steps stay (see the entry below), with one
change: a fresh agent is asked for a second design only when step 2 shows a
large gap between the obvious solution and the floor.

**Reason:** In the first trial, the log in the check-off file (#253), the
floor and the measurement cost little and showed where the room went. The
fresh agent was worth it there, because the gap was large. When a design is
already close to the floor, it has little to add, and it costs the most.

## 2026-12-31: Substantial designs start from the least they could need

**Decision:** For storage, syncing, encryption and major screens, four steps
come before the search for how others solved it:

1. Write down the floor: the least it could need in storage, requests,
   waiting and taps. What is already known needn't be stored or asked.
2. Measure the obvious solution with five years of realistic use, and
   compare it with the floor.
3. Get a second design from a fresh agent that knows the problem, the
   constraints and the floor, but not the first design. It is asked to borrow
   from another field.
4. Compare, combine, and try once more if the gap is still large. Stop when
   closing it adds more complexity than it is worth.

Small work is exempt. The first trial is the log in the check-off file. Its
result says whether the steps are kept or trimmed.

**Reason:** The owner found the bitmap for check-offs by asking what actually
has to be remembered: the dates follow from the repeat, so each day only
needs a mark. The plan had been to store a list of dates. Agents should find
such ideas themselves. The steps use more of the allowance, so they are only
for designs that are costly to change later.

## 2026-12-28: Until the MVP, less waits for the owner

**Decision:** Until the MVP is published, or someone other than the owner gets
an account, whichever comes first:

1. The outside reviewer's signed comments on container Claude's PRs reach it
   directly, and it acts on them.
2. Private findings go to container Claude, which checks and fixes them. The
   outside reviewer reviews the fixes. The owner approves them in advance.
   This replaces "Agents still report a weakness only to the owner" of
   2026-12-27.
3. Questions and proposals that are easy to undo go ahead about 24 hours after
   the coordinator listed them, unless the owner objects.
4. The outside reviewer may merge workflow files after review, unless they
   loosen a safeguard.

These stay with the owner: "Always ask the owner first" (`docs/PRODUCT.md`),
the agents' rules and permissions, releases, and the scripts on the owner's
server.

With it come these rules for the scheduled agents, from version 7 of the
server's scripts: a PR that waits for an answer is on hold and the builder
works around it, at most three at a time; one private finding no longer ends
the night, but a second from the same agent does; and the status "Reviewed"
(#79) doesn't count as CI. Details are in `docs/AGENTS.md`.

**Reason:** The owner doesn't want work to wait for them. Every change is
still reviewed by someone who didn't write it. The end is when a mistake
could reach other people.

## 2026-12-27: The MVP target moves to mid-February 2027

**Decision:** The MVP target is mid-February 2027 instead of 2027-01-22.
All planned features stay in it. It is still a target; missing it is fine.
This replaces "MVP target" of 2026-12-19, apart from "web only".

**Reason:** The owner's choice, to keep every planned feature.

## 2026-12-27: The outside reviewer may merge PRs it has reviewed

**Decision:** The outside reviewer (Cloud Claude) has access to the
repository. It reads issues, PRs and checks, posts its own reviews, and may
merge PRs it has reviewed once checks pass. It leaves these to the owner:

- anything waiting on an owner decision
- `packages/crypto`
- changes to the project's rules

What container Claude and the coordinator may merge doesn't change.

**Reason:** Reviews no longer have to be passed on by hand, so a reviewed PR
doesn't wait for someone to be around.

## 2026-12-27: Until the MVP, weaknesses are fixed in ordinary PRs

**Decision:** Until the MVP is published, a weakness in mekur's own code is
fixed in an ordinary PR with neutral wording that doesn't say what was
wrong. This replaces, until then, the step in "Urgent fixes" where the fix
is prepared in a private GitHub security advisory. Advisories start with
the MVP.

- Agents still report a weakness only to the owner.
- Neutral wording covers everything public: branch, title, description,
  commits, comments, code comments, test names and screenshots.
- Reviewers keep to it too, and send the details to the owner.

**Reason:** Before the MVP, nobody outside the owner's network relies on
mekur, so there is nobody to warn with an advisory. An ordinary PR gets the
usual checks and review.

## 2026-12-25: After the MVP, work goes into upgrade branches

**Decision:** Once the MVP is published, PRs go into a branch for each
major upgrade instead of `main`. The whole branch is then merged into
`main` as one big upgrade. The details, such as branch names and urgent
fixes, are settled in the issue "Switch to upgrade branches after the MVP".

**Reason:** From then on `main` is what people use. Collecting changes in
a branch lets each upgrade be tested as a whole before it reaches them.

## 2026-12-25: Until the MVP, container Claude and the coordinator may merge

**Decision:** Until the MVP is published, container Claude (the owner's
session in the dev container) and the coordinator may merge PRs into
`main`, including ones that touch protected paths. This replaces "the
owner merges protected PRs" in the entries below, "Urgent fixes" included,
until then. The owner can still merge anything. The builder's own limits
don't change.

"Always ask the owner first" items (`docs/PRODUCT.md`) still need the
owner's decision, and releases and deploys stay with the owner. The checks
before a merge are in `docs/AGENTS.md`, "Who merges".

**Reason:** Reviewed work was waiting for the owner to press a button.
Before the MVP `main` reaches no real users, so a mistake costs little and
can usually be reverted. The reviews stay, because they are what catches
problems.

## 2026-12-23: Urgent fixes: faster, but no emergency merge

**Decision:** Agents get no extra merge rights in an emergency.

- **Security fixes outside the protected paths** need no exception: the
  builder already merges them after review. Critical and high ones go
  first.
- **Security fixes that touch a protected path** wait for the owner,
  however severe. They also go first, and the owner is notified at once.
- **"Notified" means an `URGENT:` line** in the agent's output: a short,
  non-exploitable summary (what area, how severe, which run log has the
  details), which the server forwards to the owner privately.
- **Broken `main`** (CI red, or the app doesn't start): the builder may
  revert the merge that broke it, with the usual review, ahead of other
  work. It leaves the revert to the owner if the merge touched a
  protected path or was itself a security fix.
- **Unfixed vulnerabilities in mekur's own code stay private.** Agents
  notify the owner with an `URGENT:` line and put full details only in the
  run log, never on GitHub. The coordinator's public digest says only
  "URGENT: see your notification". From there it's the owner's step: the fix is
  prepared in a private GitHub security advisory, the one exception to
  "never on GitHub", and published with it.

**Reason:** Merging isn't deploying: a fix protects nobody until an
operator updates, so skipping the owner gains little. The protected paths
are where a rushed fix can do more harm than the bug. Migrations only run
forward, so reverting one doesn't undo it. This repo is public, so an
issue describing an unfixed hole tells attackers first. Revisit this once
mekur has real users.

## 2026-12-23: In-app feedback, logging and what the pop-over promises

**Decision:** Refines "In-app feedback" below.

- **Not logged by the API:** the API logs nothing about `POST /feedback`
  requests, no IP address and no exact time. Request logging is turned
  off for that route itself (`logLevel: "silent"`), not only by the
  API's global setting. That setting is off today (`logger: false` in
  `app.ts`), but it could be turned on later.
- **Not logged by the bundled nginx:** `infra/nginx.conf` turns off
  access logging for `/api/feedback` (`access_log off` in its own
  location block, proxied like the rest of `/api/`), with a comment
  saying why.
- **Other reverse proxies:** any other proxy in front (a host nginx, a
  load balancer, a CDN) may still log the IP address and time of each
  request, and needs the same setting. The self-hosting docs say so.
- **What the pop-over promises:** it says feedback is "not linked to
  your account", and no more. It does not call feedback anonymous or
  untraceable.

**Reason:** No overclaiming (PRODUCT.md non-goal 7). The API can keep its
own promise, and so can the nginx it ships with, but neither controls a
proxy the operator adds in front, or the residual link through the
database's write-ahead log. "Not linked to your account" is true of what
the app stores. "Anonymous" would also promise things about the network
that the app can't guarantee.

## 2026-12-23: In-app feedback

**Decision:** An in-app feedback button and pop-over, built under the
following rules.

- **Anonymous:** the server stores no account and no IP address with
  feedback. Each item is its text, a category, the app version and the
  day it was sent (no time of day). Sending it needs no sign-in, and the
  client sends no session token with it.
- **Plain text for the operator:** feedback is not end-to-end encrypted.
  The instance's operator reads it. The pop-over says so plainly before
  anything is sent.
- **Off by default:** `FEEDBACK_ENABLED` defaults to off, so a
  self-hosted instance collects nothing unless its operator turns it on.
  When it is off, the button is hidden and the endpoint doesn't exist.
- **Deleted after export:** the operator exports feedback with a CLI in
  the API image. Each item is deleted from the server 30 days after it
  was first exported.
- **Never quoted on GitHub:** agents that turn feedback into issues or
  comments paraphrase it. They never post users' words verbatim on
  GitHub. Such issues are labelled `user-feedback` (see `docs/AGENTS.md`,
  "User feedback").

**Reason:** The owner approved this as new data collection (PRODUCT.md,
"Always ask the owner first"). Feedback is something a person chooses to
send, which is the opt-in that non-goal 1 asks for, but it is plain text
the server can read, so it carries nothing that links it to an account,
says so where it is written, and is kept only as long as the operator
needs to copy it out. GitHub is public and permanent, and a person's own
words can identify them, so they don't go there.

## 2026-12-23: Protected PRs are reviewed before the owner merges

**Decision:** `needs-human` on a PR means the owner merges it, not that
the agents skip it. Such PRs go through the full review loop: the builder
fixes reviewer findings, waits for the owner on findings that need a
decision, and only once both reviewers approve with no blocking findings
and CI is green adds `ready-for-owner` and asks the owner to merge. The
owner merges only `ready-for-owner` PRs. See `docs/AGENTS.md`,
"Protected PRs".

**Reason:** #70 was merged with the guardian's blocking finding still
open, because `needs-human` PRs left the loop as soon as review began and
nothing signalled when one was actually ready.

## 2026-12-23: Invite codes, the residual link and `list`

**Decision:** Refines the 2026-12-20 entry below. "Nothing records which
account used a code" holds for the live database only. Until vacuum and
WAL recycling, and in copies of the database files (volume backups, base
backups, WAL archives) for as long as they exist, the deleted code's row
and the new account share a transaction id, so the two can be linked.
ARCHITECTURE.md and README.md say so. The owner confirmed that `list`
shows unused codes only, not used/unused, since used codes are deleted.

**Reason:** No overclaiming (PRODUCT.md non-goal 7). Self-hosters often
back up the whole volume, so the link outlives vacuum in practice. Showing
used codes would need a record that the deletion exists to avoid.

## 2026-12-20: Invite-only registration

**Decision:** `REGISTRATION_MODE` is `open` (default), `invite` or
`closed` (#59). Invite codes are single-use, have 100 random bits, are
stored only as hashes, and are created and listed with a CLI compiled
into the API image. Privacy option (a): when a code is used, nothing
records which account used it or when. The code is deleted in the same
transaction that creates the account, not marked used, because a "used"
flag written in that transaction would carry the same Postgres
transaction id (`xmin`) as the new account row and link the two. So the
list shows unused codes only; used codes drop off it.

**Reason:** Self-hosters need to control who signs up. The owner knows
who got each code, so a stored code-to-account link would let a database
dump name accounts.

## 2026-12-19: Dependabot policy

**Decision:** Dependabot PRs go through the same guardian and security
review as builder PRs. Security updates come first. Major updates also get
a release-note review. Updates touching protected paths, and Node,
PostgreSQL or TypeScript majors, go to the owner. Cooldowns are as set in
`.github/dependabot.yml`. See `docs/AGENTS.md`, "Dependabot PRs" (#61,
#63); planned until the server-side rules are updated.

**Reason:** Keep dependencies current without unreviewed changes.

## 2026-12-19: Best practice is the baseline

**Decision:** Current, widely accepted best practice is the minimum for
all work. Agents understand the reasoning behind a practice, then improve
on it where they can, made practical for mekur's current and planned use.
Going below it needs a written reason. Recorded in `CLAUDE.md`
Conventions.

**Reason:** The owner wants the app built well, not just working, and
wants practices adopted for their reasons rather than by rote.

## 2026-12-19: Start-without-end items are moments

**Decision:** Every item with a start and no end is a moment by default,
existing ones included (option B on #52). "Continuous" is an explicit
per-item option.

**Reason:** There is no real user data yet. Items are end-to-end
encrypted, so this changes how the client interprets items; it is not a
server-side migration.

## 2026-12-19: Dev container network isolation

**Decision:** Dev container network isolation is enforced on the host
(`mekur-dev-firewall.service`, matching the dev network `172.29.199.0/24`),
not in the container. Public-internet egress stays open for now (npm,
GitHub, Anthropic, Remote Control); it's a known gap. An in-container
firewall (#24) was closed as superseded. Removing the dev user's sudo is
still wanted, once root-only installs move into the Dockerfile after the
integration tester is set up.

**Reason:** In-container firewalls can be undone by anything with sudo;
host rules can't.

## 2026-12-19: MVP target

**Decision:** MVP target 2027-01-22, web only.

**Reason:** The owner's choice; a target, not a hard deadline.

## 2026-12-19: Ad payouts

**Decision:** The server may know how much an account earned, but never
which ads it saw. Ad views are proven with blind-signed, fixed-value
credit tokens, cashed in periodically.

**Reason:** Payouts need an account; ad viewing must stay unlinkable.

## 2026-12-19: Agents may merge their own PRs

**Decision:** Agents (the builder) may squash-merge their own PRs when CI
is green, except for changes listed under "Always ask the owner first" in
`docs/PRODUCT.md` and the builder's protected paths.

**Reason:** Speed, with the owner keeping control of principles, crypto,
data and setup.
