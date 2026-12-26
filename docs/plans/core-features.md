# Plan: core features

How the task and organising issues of the MVP fit together. Each issue has
its own acceptance criteria. This plan only covers what they share. If the
code shows a better way, change this plan in the same PR.

## Order

Built after #114 to #116 and #119 to #121 (`timeline.md`).

| Order | Issue | Needs |
|---|---|---|
| 1 | #128 Load more than 500 items | |
| 2 | #130 Plain task list | #119 |
| 3 | #131 Goals: items without a start time | #130 |
| 4 | #132 Deadlines | #131, #121 |
| 5 | #133 Check off one-off items (waiting for a decision) | #131, #107 |
| 6 | #134 Check off repeating items (waiting for a decision) | #133, #98 |
| 7 | #135 Carry undone items forward, missed counts | #134 |
| 8 | #136 Urgency order, rising deadlines | #132, #135 |
| 9 | #137 Private details in the keyring | |
| 10 | #138 Tags | #137, #131 |
| 11 | #139 Show or hide a tag | #138 |
| 12 | #141 Nesting | #137, #131 |
| 13 | #142 Checking off a parent makes its first child next | #141, #136 |
| 14 | #143 Repeats without a time of day | #135 |
| 15 | #144 Plain lists | #133 |
| 16 | #145 "Did these happen?" | #135 |
| 17 | #146 Deadlines on repeating items | #136 |
| 18 | #147 Share tags and nested items | #138, #141 |

## Where each thing is stored

The test is who should see it.

| What | Where | Who sees it |
|---|---|---|
| Start, end, repeat, deadline, list entries | the item's encrypted content | everyone who has the item |
| Tags shared on purpose | the item's encrypted content | everyone who has the item |
| Private tags, tag names, nesting | the encrypted keyring | only you |
| Nesting shared on purpose | the encrypted invitation, then the recipient's keyring | the recipient |
| Hidden tags, layout, folded groups | this device | only this device |
| Check-offs and dismissals | **not decided yet** (#133) | shared items: check-offs count for everyone who has them |

The server can read none of it. It can still see when something is saved
and roughly how big it is (`docs/ARCHITECTURE.md`, "What the server can
still infer").

## Shared data

**The item** (`EventContent` in `packages/shared`). Every new field is
optional, so existing items stay valid:

- `startTime` becomes optional (#131). Use a type that separates items with
  a start from items without.
- `deadline` (#132): a local date such as `2027-01-14`, or an instant if it
  has a time. For repeating items, the distance from each occurrence's
  start: local days and a time, or a duration for repeats by the hour or
  minute (#146).
- `tags` (#147): the names of shared tags.
- `entries` (#144): marks the item as a list, and holds its entries. Each
  entry has its own id, so that two devices can merge their changes.

**The keyring** (#137): each entry can have private details (its tags and
its parent), and the keyring has a list of tags with ids and names. Reading
and writing must keep fields the code doesn't know.

**One occurrence** is identified by the item's id and its `recurrenceId`,
as for skips and moves. Check-offs, missed counts and the timeline all use
that pair.

**Decrypted content isn't trusted.** Check each field when reading it, and
drop what is wrong without losing the item.

## Shared code

| Part | File | From |
|---|---|---|
| What is on today's list, and in what order | `lib/taskList.ts` | #130, then #131, #135, #136, #142 |
| Drawing the list | `components/TaskList.tsx` | #130 |
| Deadlines: when due, how near, overdue | `lib/deadline.ts` | #132, #146 |
| Done, undone, missed counts | `lib/checkoffs.ts` | #133, #134, #135 |
| Tags and which are shown | `lib/tags.ts` | #138, #139 |
| Nesting | `lib/nesting.ts` | #141, #142 |

`lib/taskList.ts` is pure: items, check-offs and the time in, a list of
rows out. The list only draws rows. The floating list planned after the MVP
can then use the same rows.

## What later issues need from earlier ones

- **#130:** rows have a kind (task, and later goal, group and child) and a
  stable identity, so focus survives when the order changes. "Now" is an
  input, so tests can choose it.
- **#132 for the timeline:** a deadline without a start is a
  `TimelineEntry` like any other (`timeline.md`).
- **#133 for everything after it:** the rest asks `lib/checkoffs.ts` whether
  an occurrence is done, and never reads where that is stored. The storage
  can then still change.
- **#135 for #145 and #146:** it finds undone occurrences since the last
  check-off or dismissal, with a limit on how far back it looks.
- **#137 for #147:** private and shared details never mix by accident. One
  function decides what a share contains.

## Always

Check-offs, counts and warnings are never shown by colour alone. Everything
works by keyboard and in the user's own time zone, clock changes included.
Few words, no guilt (`docs/PRODUCT.md`, "How it feels").
