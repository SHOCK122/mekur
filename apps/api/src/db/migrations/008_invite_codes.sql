-- Invite codes, used when REGISTRATION_MODE=invite. See docs/DECISIONS.md.
--
-- Only a hash of each code is stored. A code is DELETED in the same
-- transaction that creates the account it admitted, and nothing records
-- which account used it or when: the owner knows who received each code,
-- so a code -> account link would let a database dump name accounts.
--
-- Deleting rather than marking the row used is deliberate. Every row a
-- transaction writes carries that transaction's id (Postgres' `xmin`
-- system column), so a "used" flag set alongside the account insert would
-- share the new user row's xmin -- readable with a plain SELECT, linking
-- the code to the account. A deleted row is gone from every query and
-- from pg_dump.
--
-- `label` is a short random name, unrelated to the code, printed next to
-- the code when it is created, so the owner can tell which codes are
-- still unused. created_at is when the code was created, not used.
CREATE TABLE invite_codes (
    code_hash  TEXT PRIMARY KEY,
    label      TEXT NOT NULL UNIQUE,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
