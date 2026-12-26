# Plan: check-offs, dismissals and shared nesting

How check-offs are stored, saved and shared (#133, #134, #145, #149 to
#155). It adds to `core-features.md`. If the code shows a better way, change
this plan in the same PR, except for what the owner decided.

## Decided by the owner (2026-12-26)

1. Private check-offs live in one encrypted file per person, stored as an
   ordinary item.
2. Shared check-offs, dismissals and nesting live in one encrypted file per
   group of people who share items. The server may work out that these people
   share something.
3. Both files hold a compact bitmap for history and a short log of recent
   changes. Three states: not done, done, dismissed.
4. Both files are saved on a fixed schedule and at a fixed size. This may
   come second, but before the MVP is published.
5. One person checking off a shared item makes it done for everyone, and
   shows who. "One each" comes later and must not need rework.
6. Dismissing is only for you. Others see it quietly. You are told first, and
   can choose to notify them.
7. Rearranging shared sub-items updates everyone. Anyone who can edit the
   parent can do it. Sharing new sub-items is asked, and off by default. A
   shared item under a private one stays private.

## What others do

| Question | Found | What mekur does with it |
|---|---|---|
| How is completion shared? | iCalendar and JSCalendar store progress for each participant. JSCalendar calls a task completed when *all* participants have completed it [1][2]. Todoist allows one person per task, and suggests copying the task for each person if several must do it [3]. | Store it per person, as the standards do. The rule on top is ours: anyone counts for everyone. "One each" is JSCalendar's rule, so it fits later. |
| Which states? | Loop Habit Tracker, an open-source habit app, stores a small number per day, with separate values for no, yes and skipped [4]. | The same idea, in 2 bits. |
| How do devices merge? | Replicache keeps unconfirmed changes on the device and replays them on the server's newest version [5]. Actual Budget merges messages ordered by a hybrid logical clock [6]. | Replay, because saves can be made to follow one another (see "Saving"). There is no need to merge two bitmaps, and a full CRDT library would be large for three states. The clock idea is useful for ordering. |
| How do logs stay small? | Actual keeps every change. The way to shrink its file is a "sync reset", which discards changes other devices haven't synced yet [7]. Secsync, for encrypted documents, uses snapshots with the updates since then [8]. | Snapshot and updates in one file: the bitmap is the snapshot. A late device keeps its changes, which is where the reset fails. |
| Forgetting too early? | Cassandra, a distributed database, documents deleted data coming back as "zombies" when a machine returns after the deletion marker has expired [9]. | After folding, the bitmap still holds the result, so an old change can be compared with it. |
| How are group files encrypted? | CryptPad puts the keys in what is shared, gives editors a signing key, and says that access can't be revoked, so former members keep the keys [10][11]. Messaging Layer Security (MLS) changes keys when members change [12]. | Like CryptPad. MLS needs a service that orders membership changes, and mekur can't remove anyone yet. Look at it again with re-keying in Phase 10. |
| Hiding when and how much? | Vuvuzela sends messages of one size at a constant rate, with empty ones when there is nothing to say [13]. Padding to sensible steps hides most of what sizes reveal [14]. | The same, while the app is open. |
| Moving things at the same time? | Two moves that are each fine can together put an item inside itself. Researchers found such bugs in Google Drive and Dropbox [15]. | One save at a time per file, and a reader that breaks loops the same way everywhere. |

## The file

Both kinds have the same shape and are saved as an ordinary item, with the
same `keyId`, so the database doesn't mark them.

```
file
  v, revision          format, and a count that only goes up
  sections[]           private file: one for each item
                       group file: one for each item, encrypted separately
section
  item                 private file: the item's id
                       group file: a tag only holders of the item can make
  people[]             random id for this file, name if known
  history[]            bitmaps, or a list
  log[]                who, occurrence, state, when, device
  foldedUntil          log entries before this are in the history
  nesting              group file only: shared sub-items, in order
```

**Bitmaps.** One for each person and time of day. Each local day, in the
repeat's own time zone, has a fixed position of 2 bits.

- The position follows from the date alone, so nothing walks the series from
  its start. Weekly and monthly repeats leave gaps, which cost little: a
  year is 92 bytes.
- `0` not done, `1` done, `2` dismissed. `3` is kept free, and read as not
  done.
- A changed repeat starts a new bitmap from that moment. The old one stays
  readable without knowing the old repeat.
- One-off items, list entries, and repeats by the hour or minute use a list.

**The log** keeps about 30 days, and at most 1,000 changes. Older ones are
folded into the history, which keeps who and what, but not when.

**Size.** A test with 20 daily items, 20 check-offs a day and 300 one-off
items took about 25 KB after a year and 62 KB after five, before encryption.
An item holds at most 96 KB. A list of dates would need about 250 KB a year.
When a file is nearly full, its oldest years move to a second file, which is
read only when someone scrolls back that far.

## Saving

1. A change applies on screen at once, and goes on a waiting list on the
   device.
2. To save: read the newest file, apply the waiting changes, fold old log
   entries, and save **only if the stored version is still the one that was
   read** (#149). Otherwise start again.
3. Only then does the change leave the waiting list.

So every file has one line of versions, and folding happens in one place.

**Which change wins?** For the same item, person and occurrence, the later
one. Times come from a hybrid logical clock, so a slow clock can't undo a
change it has already seen. Times too far in the future are capped.

**Offline for more than 30 days.** The change may be older than
`foldedUntil`, so there is nothing to compare times with. If the history says
"not done", the waiting change applies. If it says done or dismissed, that
stays. So a late check-off is never lost. A late *uncheck* can be, which is
the smaller harm.

**An older version from the server.** Each device remembers the highest
`revision` it has seen. If the server sends a lower one, the device keeps
its own copy and says so.

**Fixed schedule and size (#153).** All files are saved when the app opens,
every 5 minutes, and when it is hidden, changed or not, padded to 32, 64 or
96 KB. Until #153 is built, saves happen at once, and the server can see when
something was checked off. **The MVP isn't published before #153.**

## Group files

**Which file.** Items shared by name with the same people use the same file.
Anything shared by code gets its own, because nobody knows who will use the
code. An item keeps its file for good. When someone else joins, they join
that file.

**Finding it.** The item's encrypted content holds the file's id, tokens and
key. Everyone who has the item can therefore open it, also someone who was
invited by another guest. No separate exchange is needed.

**Sections.** A new person must not see activity on the *other* items in the
file. So each section is encrypted with a key derived from its item's key
(HKDF, in `packages/crypto`), and its tag is derived the same way. Others
see only that a section exists.

**Joining.** The person sees the item's history. The share dialog says so.

**Leaving.** Their app stops using the file. Their check-offs stay. They
could still have the keys, and the app never claims otherwise.

**View-only people** can dismiss, so they need to be able to write to the
file. Apps stop them from checking off. The server can't, and someone with a
changed app could also alter or erase the file. Each device keeps its last
good copy, so this is a nuisance rather than a loss. A signature for each
change would prove who made it, but mekur has no signing keys yet.

**Names** are what people call themselves. Someone who joined by code shows as
"Someone". Items shared by one-time code show no names at all, because the
code promises that neither side learns who the other is.

**Shared or private?** When an item becomes shared, its section is first
written to the group file and then removed from the private one. If that is
interrupted, both hold the same changes, and applying them twice changes
nothing.

## Rules on top

`lib/checkoffs.ts` is the only code that knows about files. It answers "what
is the state of this occurrence, for me?":

- **done** if anyone's latest state is done. Unchecking clears it for
  everyone, and records who did it.
- otherwise **dismissed** if I dismissed it
- otherwise **not done**

The first line is the rule "anyone". "One each" replaces only that line, and
unchecking then clears only your own state. An item without a rule, or with
one the app doesn't know, uses "anyone".

## Shared nesting

The parent's section lists its shared sub-items in order. A sub-item appears
there only by the tag its own key makes, so only people who have both can
connect them. Someone with only the parent could count such tags, but the
app never shows them.

Your own private arrangement, in the keyring, wins on your screen and is
never sent. If shared arrangements together form a loop, every app drops the
link with the lowest tag in it, so people who see the same links see the same
result.

## What the server can still see

- when the app is open, and that these files are saved regularly. It can
  probably tell which items are such files
- which accounts use the same group file, and so share something
- when a file grows to the next size
- edits to items themselves, as today

It can't see what was checked off, when, how often, by whom, or that anything
was. If the database is copied, the files aren't tied to an account in it.

## Open

- **Generic push text.** It says "Someone shared an event with you." That is
  wrong for "Sam dismissed this", and the server can't tell the two apart.
  The owner decides on a neutral text (#154).
- **Shared shopping lists.** With #153, a tick shows for others after up to 5
  minutes, and only while their app is open. Two people in one shop may
  notice. Saving more often while a list is open would tell the server that
  a list is open. The owner decides.

## Sources

Read on 2026-12-26.

1. [RFC 5545, iCalendar](https://www.rfc-editor.org/rfc/rfc5545), section
   3.2.12
2. [RFC 8984, JSCalendar](https://www.rfc-editor.org/rfc/rfc8984), sections
   4.4.6 and 5.2.5
3. [Todoist: Manage team tasks](https://www.todoist.com/help/articles/manage-team-tasks-in-todoist-S99543QzY)
4. [Loop Habit Tracker, `Entry.kt`](https://github.com/iSoron/uhabits/blob/dev/uhabits-core/src/commonMain/kotlin/org/isoron/uhabits/core/models/Entry.kt)
5. [Replicache: How it works](https://doc.replicache.dev/concepts/how-it-works)
6. [James Long: Using CRDTs in the wild](https://jlongster.com/using-crdts-in-the-wild)
7. [Actual Budget: Syncing](https://actualbudget.org/docs/getting-started/sync/)
8. [Secsync](https://github.com/nikgraf/secsync)
9. [Cassandra: Tombstones](https://cassandra.apache.org/doc/latest/cassandra/managing/operating/compaction/tombstones.html)
10. [CryptPad: Security](https://docs.cryptpad.org/en/user_guide/security.html)
11. [CryptPad: Revocation](https://blueprints.cryptpad.org/prototypes/revocation/)
12. [RFC 9420, Messaging Layer Security](https://www.rfc-editor.org/rfc/rfc9420)
13. [Vuvuzela](https://people.csail.mit.edu/matei/papers/2015/sosp_vuvuzela.pdf)
14. [Reducing metadata leakage with PURBs](https://arxiv.org/abs/1806.03160)
15. [A highly-available move operation for replicated trees](https://martin.kleppmann.com/papers/move-op.pdf)
