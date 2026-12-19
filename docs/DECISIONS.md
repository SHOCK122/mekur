# Decisions

Settled decisions, newest first. One entry per decision: date, decision,
reason. To change one, add a new entry that supersedes it; don't edit the
old one.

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
