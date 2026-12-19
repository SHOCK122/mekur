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

Oldest first within each label.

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
2. **Guardian:** reviews it against `docs/PRODUCT.md` and
   `docs/DECISIONS.md`.
3. **Security:** reviews it for security problems.
4. **Builder:** responds to the reviews, and merges if it may.

**Merging:** the builder never merges a PR until it has both
`guardian-ok` and `security-ok` and CI is green.

**Changes requested:** when a reviewer adds `changes-requested`, the
builder fixes the issues, then removes the review labels (`guardian-ok`,
`security-ok`, `changes-requested`) so both reviewers look again.

**Reviewers only comment and label.** They can't edit, commit, push or
merge.

**One at a time:** the builder keeps at most one of its PRs in review.
PRs labelled `needs-human` don't count, since they wait on the owner.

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
