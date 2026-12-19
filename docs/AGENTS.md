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

Everything else it may squash-merge itself once CI is green, except for
anything under "Always ask the owner first" in `docs/PRODUCT.md` (see
`docs/DECISIONS.md`).

## Labels

| Label | Meaning |
|---|---|
| `claude` | A task for the builder. Applied by the "Task for the builder" issue form. |
| `bug` | A bug with a reproduction. Highest priority for the builder. |
| `approved` | The owner has approved it for building. Ahead of plain `claude`. |
| `proposal` | A suggestion from an agent, waiting for the owner. Not picked up. |
| `in-progress` | An agent is working on it. Skipped by the builder. |
| `needs-human` | An agent is blocked or the change is protected; the owner must act. Skipped by the builder. |

To get something built: open an issue with the "Task for the builder" or
"Bug" form. To have it built ahead of other `claude` tasks, add
`approved`.
