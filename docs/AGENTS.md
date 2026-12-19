# Agents

How the agent pipeline works on this repo. This is a summary: the
**authoritative rules live on the server, outside the dev container, on
purpose**, so an agent working in the repo can't change its own rules. If
this file and the server disagree, the server wins; fix this file.

## The builder

The builder turns issues into PRs, one issue per run.

**What it picks up:** open issues created by the owner (`SHOCK122`) that
are not labelled `needs-human` or `in-progress`. Issues from anyone else
are ignored, whatever their labels.

**In what order:**

1. `bug`
2. `approved`
3. `claude`

Oldest first within each label. Planned: Dependabot security updates
will come before all of these (see "Dependabot PRs" below).

**What it never merges:** changes touching any of these, which it labels
`needs-human` instead and leaves for the owner:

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

## Review pipeline

Each night the agents run in this order:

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
- dependency changes (`npm audit --omit=dev`); planned (see "Dependabot
  PRs"): for a dependency update, also the release notes and changelog for breaking or security-relevant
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
PRs labelled `needs-human` don't count, since they wait on the owner.

## Dependabot PRs

> **Planned, not yet active.** The server-side rules don't do this yet;
> the owner removes this note once they do. Until then, Dependabot PRs
> are handled by the owner by hand. The cooldowns and ignore rules in
> `.github/dependabot.yml` are already in effect.

Dependabot (a GitHub service, configured in `.github/dependabot.yml`)
opens PRs for dependency updates. They go through the same review
pipeline as builder PRs, triaged by risk:

| Kind | What happens |
|---|---|
| Security update | Handled first, ahead of `bug`. Same review. |
| Patch or minor, CI green | Guardian and security review; the builder merges once both approve. |
| Major, CI green | As above, and the security review reads the release notes for breaking changes. |
| Major, CI failing | The builder fixes the code on the PR (or, if the fix is large, opens an issue and links it), then the same review. |
| Touches a protected path, or a runtime or toolchain major | Labelled `needs-human`; the owner merges. |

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

## Labels

| Label | Meaning |
|---|---|
| `claude` | A task for the builder. Applied by the "Task for the builder" issue form. |
| `bug` | A bug with a reproduction. Highest priority for the builder. |
| `approved` | The owner has approved it for building. Ahead of plain `claude`. |
| `proposal` | A suggestion from an agent, waiting for the owner. Not picked up. |
| `in-progress` | An agent is working on it. Skipped by the builder. |
| `needs-human` | An agent is blocked or the change is protected; the owner must act. Skipped by the builder. |
| `guardian-ok` | On a PR: the guardian reviewer approved it. |
| `security-ok` | On a PR: the security reviewer approved it. |
| `changes-requested` | On a PR: a reviewer asked for changes. The builder fixes them and clears the review labels. |

To get something built: open an issue with the "Task for the builder" or
"Bug" form. To have it built ahead of other `claude` tasks, add
`approved`.
