# Agents

How the agent pipeline works on this repo. This is a summary: the
**authoritative rules live on the server, outside the dev container, on
purpose**, so an agent working in the repo can't change its own rules. If
this file and the server disagree, the server wins; fix this file.

## The builder

The builder turns issues into PRs, one issue per round (see "Nightly
rounds" below).

**What it picks up:** open issues created by the owner (`SHOCK122`) that
are not labelled `needs-human` or `in-progress`. Issues from anyone else
are ignored, whatever their labels.

**Dependencies:** an issue that starts with "Depends on #N" is skipped
until #N is closed as completed.

**In what order:**

1. features, meaning issues without the `bug` label: `approved` first, then
   `claude`
2. `bug`

Oldest first within each. A broken `main`, critical and high security
updates in production dependencies, and the builder's own unfinished PRs
come before all of these, in every round
(see "Urgent fixes" and "Dependabot PRs" below).

**What it never merges:** changes touching any of these, which it labels
`needs-human` and leaves for others to merge, after review (see
"Who merges" and "Protected PRs" below):

- `packages/crypto`
- auth and sessions
- database migrations
- `.github/`
- `.devcontainer/`
- `.claude/`
- `CLAUDE.md`
- principle docs (`docs/PRODUCT.md`, `docs/DECISIONS.md`, and the like)

Everything else it may squash-merge itself once it has passed review (see
below), except for anything under "Always ask the owner first" in
`docs/PRODUCT.md` (see `docs/DECISIONS.md`).

## Nightly rounds

Each night the review pipeline below repeats for five rounds, one issue per
round. More rounds follow while the usage allowance lasts, keeping 30% of
it in reserve for the owner: at most twelve rounds a night. The tester then
runs once.

No new round starts, and the tester still runs, if:

- there are no tasks;
- the builder's own PR (an `agent/builder/` branch) is still waiting for
  review when a round ends. PRs labelled `ready-for-owner` don't count, nor
  do PRs [on hold](#prs-on-hold);
- a run fails;
- the same agent reports a second private finding that night (see
  [Urgent fixes](#urgent-fixes)). One doesn't end the night;
- four hours have passed since the night's run began.

**The tester** runs the end-to-end tests (`npm run e2e`), then explores the
app. It files what it finds as `bug` issues with a reproduction, or as
`proposal` issues for the owner to decide on, at most three issues a run.
It never files a vulnerability in code already on `main`: that goes in an
`URGENT:` line instead (see [Urgent fixes](#urgent-fixes)).

## Review pipeline

In each round the agents run in this order:

1. **Builder:** builds or updates a PR.
2. **Guardian:** reviews it against the product and project rules.
3. **Security:** reviews it for security problems.
4. **Builder:** responds to the reviews, and merges if it may.

### Guardian review

Reviews against `CLAUDE.md`, `docs/PRODUCT.md` (principles in order,
non-goals, "Always ask the owner first"), `docs/DECISIONS.md`,
`docs/ARCHITECTURE.md` and `docs/AGENTS.md`. It checks:

- the PR does what the issue asks, and no more;
- accessibility: keyboard, reduce motion, colour not the only signal,
  contrast;
- UI text is calm and short;
- tests are meaningful;
- docs are updated;
- no overclaiming.

### Security review

Checks:

- the encryption boundary: nothing decrypted, and no key material, reaches
  the server or logs;
- anything new the server could learn;
- authentication and capability checks on every route;
- input validation with the shared Zod schemas, and parameterised SQL;
- bounded lists;
- XSS;
- no hand-rolled crypto;
- no secrets;
- dependency changes (`npm audit --omit=dev`); for a dependency update,
  also the release notes and changelog for breaking or security-relevant
  changes, new install scripts, and a change of maintainer or publisher;
- tests for security behaviour.

### Both reviewers

- Findings are marked **blocking** or **nit**. Nits never block.
- Anything that needs the owner's decision also gets `needs-human`.
  Security always adds it for changes touching encryption, keys, the
  capability model or an accepted leak.

**Merging:** the builder never merges a PR until it has both
`guardian-ok` and `security-ok` and CI is green.

**Changes requested:** when a reviewer adds `changes-requested`, the
builder fixes the issues, then removes the review labels (`guardian-ok`,
`security-ok`, `changes-requested`) so both reviewers look again.

**Reviewers only comment and label.** They can't edit, commit, push or
merge.

**One at a time:** the builder keeps at most one of its PRs in review.
PRs labelled `ready-for-owner` don't count, since the builder is done with
them. Nor do PRs on hold.

### PRs on hold

A PR is on hold while either is true:

- Its newest "Sent to the owner." has no later comment that starts with
  "Cleared by".
- An "Owner decision needed" in it has no answer. A comment that starts with
  "Decided by default by the coordinator." is an answer.

The builder works around PRs on hold, up to three at a time, and goes on with
one as soon as it is cleared or answered.

## What waits for the owner

Until the MVP is published, or someone outside the owner's network gets an
account, whichever comes first (`docs/DECISIONS.md`, 2026-12-28):

- **Reviews by the outside reviewer** reach container Claude directly. It acts
  on signed comments ("Reviewed by Cloud Claude ...") on its own PRs.
- **Private findings** go to container Claude. It checks each one, fixes what
  is real in a neutral PR (see [Urgent fixes](#urgent-fixes)), and the outside
  reviewer reviews that. The owner has approved these fixes in advance. Then
  it comments "Cleared by container Claude." on the PR that was waiting, and
  nothing about why.
- **Questions and proposals that are easy to undo** go ahead about 24 hours
  after the coordinator listed them, unless the owner objects. The coordinator
  then comments "Decided by default by the coordinator." and what was decided.
- **Workflow files** (`.github/workflows`) may be merged by the outside
  reviewer after its review, unless they loosen a safeguard.

**Still only the owner's:** "Always ask the owner first" in `docs/PRODUCT.md`,
the agents' rules and permissions, releases and deploys, and the scripts on
the owner's server.

## Who merges

Until the MVP is published (`docs/DECISIONS.md`, 2026-12-25):

| Who | What they may merge |
|---|---|
| The builder | Its own PRs and Dependabot's, except protected ones. |
| Container Claude (the owner's session in the dev container) and the coordinator | Any reviewed PR, protected ones included. |
| The outside reviewer (Cloud Claude) | PRs it has reviewed itself, once checks pass, workflow files included unless they loosen a safeguard. Not anything waiting on an owner decision, `packages/crypto`, or changes to the project's rules: those are for the owner. |
| The owner | Anything. |

**Before container Claude, the coordinator or the outside reviewer merges:**

- CI is green on the latest commit and there are no conflicts. The status
  "Reviewed" doesn't count as CI, here or anywhere else in this file.
- No blocking finding or owner decision is open. "Always ask the owner
  first" items (`docs/PRODUCT.md`) still need the owner's decision.
- **Builder and Dependabot PRs** have `guardian-ok` and `security-ok`, plus
  `ready-for-owner` if they are labelled `needs-human`.
- **PRs container Claude opens** have been reviewed by the coordinator or
  the outside reviewer (Cloud Claude), in a comment on the PR that covers
  the latest commit. These PRs don't get the labels above. Nobody merges
  their own unreviewed work.
- A comment on the PR says who is merging and what they checked, starting
  "Merged by container Claude.", "Merged by the coordinator." or "Merged by
  Cloud Claude." Everyone shares one GitHub account, so GitHub alone
  doesn't show who merged.

Releases and deploys stay with the owner.

**The "Reviewed" check** compares a PR's labels with the rules above and
says which label is missing (`.github/workflows/review-gate.yml`):

- **Builder and Dependabot PRs** pass with `guardian-ok` and `security-ok`,
  plus `ready-for-owner` if they are labelled `needs-human`.
- **All other PRs** pass with `outside-review-ok`. The reviewer adds it
  along with their review comment. Whoever opened the PR never adds it.
- `changes-requested` fails any PR.
- A new commit, or reopening the PR, removes `outside-review-ok`, so the
  PR needs another review. The builder still clears the other review labels
  itself.

The check fails until the PR is reviewed, so it isn't part of "CI is
green": don't wait for it before reviewing.

It catches mistakes, not a deliberate bypass: everyone shares one GitHub
account, so it can't tell who added a label. *Planned: it doesn't block
merging until the owner makes "Reviewed" a required status check on
`main`. Before that, the coordinator's instructions need to mention
`outside-review-ok`, and open PRs need the right labels.*

**After the MVP (planned):** PRs go into a branch for each major upgrade,
and the whole branch is merged into `main` at once. See the issue "Switch
to upgrade branches after the MVP".

## Protected PRs: merged after review, not by the builder

`needs-human` on a PR means **the builder doesn't merge it**, not "skip
it". It still goes through the whole review loop:

1. **Both reviewers review it** like any other PR, and the builder fixes
   their findings and clears the review labels, as above.
2. **Owner decisions:** when a finding needs the owner's decision, the
   reviewer says so in the review ("Owner decision needed: ..."). The
   builder doesn't guess. It waits for an answer in a PR comment, from the
   owner or by default (see "What waits for the owner"), then acts on it.
   Until then the PR is on hold.
3. **Asking for the merge:** only when the PR has `guardian-ok` and
   `security-ok`, no `changes-requested`, no open owner decisions, and
   green CI, the builder adds `ready-for-owner` and comments asking for
   the merge. The comment summarises what changed and how each owner
   decision was answered.
4. **Any new commit** clears `ready-for-owner` along with the review
   labels, so it goes back through review.

**A protected builder or Dependabot PR is merged only with
`ready-for-owner`.** Without it, the PR still has open findings or hasn't
been reviewed. Until the MVP the label means ready for anyone in "Who
merges" who may merge protected PRs, not only the owner.

When a protected PR is merged, the builder removes `in-progress` from
its issue.

## Dependabot PRs

Dependabot (a GitHub service, configured in `.github/dependabot.yml`)
opens PRs for dependency updates. They go through the same review
pipeline as builder PRs, triaged by risk:

| Kind | What happens |
|---|---|
| Security update | A critical or high one in a production dependency is handled first, ahead of all issues. Same review. |
| Patch or minor, CI green | Guardian and security review; the builder merges once both approve. |
| Major, CI green | As above, and the security review reads the release notes for breaking changes. |
| Major, CI failing | The builder fixes the code on the PR (or, if the fix is large, opens an issue and links it), then the same review. |
| Touches a protected path, or a runtime or toolchain major | Labelled `needs-human`; merged as in "Who merges". |

Protected for dependency updates: everything on the builder's
never-merge list (so `.github/` Actions bumps, `.devcontainer/` features
and anything in `packages/crypto`, including its `@noble/*` libraries),
plus majors of Node, PostgreSQL and TypeScript.

- **Cooldown:** Dependabot waits a few days after a release before
  proposing it, so a compromised release has time to be caught and
  pulled. Security updates skip the wait.
- **Separate from the one-at-a-time rule:** Dependabot PRs don't count
  towards the builder's one PR in review, and vice versa.
- **No review shortcuts:** a green CI run alone never merges a dependency
  update.

## Urgent fixes

See `docs/DECISIONS.md`, "Urgent fixes", for the reasons.

- **Order:** a revert of a merge that broke `main` comes first, then
  critical and high security fixes, then everything else.
- **Same review, same merge rules:** both reviewers and green CI, and the
  builder doesn't merge anything on a protected path, however severe (see
  "Who merges").
- **Notifying the owner:** for a critical or high vulnerability, or a
  broken `main`, the agent prints a line starting `URGENT:` in its output
  as soon as it finds the problem. The line is a short, non-exploitable
  summary: what area, how severe, and which run log has the details. The
  server forwards `URGENT:` lines to the owner privately, limited in rate
  and length.
- **Reverts:** only a plain `git revert` of the merge that broke `main`.
  If that merge touched a protected path or was a security fix, the PR
  gets `needs-human`.
- **Unfixed vulnerabilities in mekur's own code**, meaning code already on
  `main`, never go on GitHub: no issue, PR, comment or commit describes
  them. Whatever the severity, the agent prints an `URGENT:` line, puts
  the full details only in its run output (the run log), and stops.
  Findings about code still in an open PR are reviewed there as usual, and
  so are published advisories for dependencies.
- **Fixing them until the MVP is published:** the fix is an ordinary PR
  with neutral wording that doesn't say what was wrong, in the branch,
  title, description, commits, comments, code comments, test names and
  screenshots. Container Claude makes these fixes (see "What waits for the
  owner"). The scheduled agents don't start one.
  Private security advisories start with the MVP.
- **Reviewing them:** if a finding or a comment would reveal a
  weakness in code already on `main`, the reviewer doesn't post it on the
  PR, whatever the PR says about itself. It prints an `URGENT:` line, puts
  the details in its run output, and adds `needs-human`. The public comment
  says only "Sent to the owner." The PR is then on hold until container
  Claude clears it.
- **The coordinator's digest is public**, so it never describes an unfixed
  vulnerability, not even its area or severity. It marks one only as
  "URGENT: see your notification".

## User feedback (planned)

*Planned: the scheduled agents' rules on the owner's server don't do this
yet. The feature itself is not built (see `docs/DECISIONS.md`, "In-app
feedback").*

When an agent turns exported user feedback into an issue or a comment:

- It paraphrases. It never posts a user's words verbatim on GitHub, not
  even as a short quote, and leaves out anything that could identify
  the person (names, places, dates, account details).
- It labels the issue `user-feedback`, plus `proposal`, so the owner
  decides whether it becomes work.
- It never commits an export file, or puts one in a PR, issue, comment or
  log.

## Labels

| Label | Meaning |
|---|---|
| `claude` | A task for the builder. Applied by the "Task for the builder" issue form. |
| `bug` | A bug with a reproduction. The builder takes these after the features. |
| `approved` | The owner has approved it for building. Ahead of plain `claude`. |
| `proposal` | A suggestion from an agent, waiting for the owner. Not picked up. |
| `user-feedback` | Comes from users' in-app feedback, paraphrased (see "User feedback"). |
| `in-progress` | An agent is working on it. Skipped by the builder. |
| `needs-human` | On an issue: blocked on the owner; skipped by the builder. On a PR: the builder doesn't merge it; see "Who merges". |
| `ready-for-owner` | On a PR: review is done, no blocking findings or open owner decisions, CI green. Ready to merge; see "Who merges". |
| `guardian-ok` | On a PR: the guardian reviewer approved it. |
| `security-ok` | On a PR: the security reviewer approved it. |
| `outside-review-ok` | On a PR not from the builder or Dependabot: independently reviewed at the latest commit. Never added by whoever opened the PR. A new commit removes it. |
| `changes-requested` | On a PR: a reviewer asked for changes. The builder fixes them and clears the review labels. |

To get something built: open an issue with the "Task for the builder" or
"Bug" form. To have it built ahead of other `claude` tasks, add
`approved`.
