# Plan: core features

How the task and organising issues of the MVP fit together. Each issue has
its own acceptance criteria. This plan only covers what they share. If the
code shows a better way, change this plan in the same PR.

## Order

Built after #114 to #116 and #119 to #121 (`timeline.md`).

| Order | Issue | Needs |
|---|---|---|
| 1 | #128 Load more than 500 items |  |
| 2 | #130 A plain task list beside the timeline | #119 |
| 3 | #131 Goals: items without a start time | #130 |
| 4 | #132 Deadlines: set, list and show on the timeline | #131, #121 |
| 5 | #137 Keep private organising details in the encrypted keyring |  |
| 6 | #138 Tags: create, assign, rename and delete | #137, #131 |
| 7 | #139 Show or hide a tag in one tap | #138 |
| 8 | #141 Nesting: put items under other items | #137, #131 |
| 9 | #147 Share tags and nested items, as an option | #138, #141 |
| 10 | #149 Refuse a save that is based on an old version |  |
| 11 | #150 The private check-off file | #149, #137 |
| 12 | #133 Check off one-off items | #150, #131 |
| 13 | #134 Check off repeating items, one occurrence at a time | #133, #98 |
| 14 | #135 Carry undone items forward, with missed counts | #134 |
| 15 | #136 Order the task list by urgency, with rising deadlines | #132, #135 |
| 16 | #142 Nesting: checking off a parent makes its first child next | #141, #136 |
| 17 | #143 Repeats without a time of day | #135 |
| 18 | #144 Plain lists | #133 |
| 19 | #145 "Did these happen?": past events that weren't checked off | #135 |
| 20 | #146 Deadlines on repeating items, and due marks for items with a start | #136 |
| 21 | #158 One neutral push text, and keep inbox messages this version doesn't know |  |
| 22 | #151 Group files for shared items | #134, #158 |
| 23 | #155 Shared nesting that updates for everyone | #147, #151 |
| 24 | #159 Names in group files, hidden from people who join by code | #151 |
| 25 | #152 Check off shared items for everyone | #159 |
| 26 | #153 Save check-off files on a fixed schedule and at a fixed size, with "Update now" | #152, #253 |
| 27 | #154 Dismissing shared items: tell the others | #145, #152 |

This is the order the builder reaches them in: the oldest issue whose needs
are met. #133 no longer needs #107, because a check-off doesn't change the
item.

## Where each thing is stored

The test is who should see it.

| What | Where | Who sees it |
|---|---|---|
| Start, end, repeat, deadline, list entries | the item's encrypted content | everyone who has the item |
| Tags shared on purpose | the item's encrypted content | everyone who has the item |
| Private tags, tag names, nesting | the encrypted keyring | only you |
| Nesting shared on purpose | the group file (#155); until then the invitation and the recipient's keyring (#147) | people who have both items |
| Hidden tags, layout, folded groups | this device | only this device |
| Check-offs and dismissals of private items, ticks in private lists | the private check-off file (#150) | only you |
| The same for shared items | the group file (#151) | everyone who has the item |

How the check-off files work is in [`checkoffs.md`](checkoffs.md).

The server can read none of it. It can still see when something is saved
and roughly how big it is (`docs/ARCHITECTURE.md`, "What the server can
still infer").

## Shared data

**The item** (`EventContent` in `packages/shared`). Every new field is
optional, so existing items stay valid:

- `startTime` is optional (#131). `hasStart` separates items with a start
  from items without, for the compiler too. `START_FIELDS` need one: a new
  field that does belongs in that list.
- `deadline` (#132): a local date such as `2027-01-14`, or an instant if it
  has a time. Repeating items have `dueAfter` instead (#146), the distance
  from each occurrence's start: local days and a time, or minutes for repeats
  by the hour or minute. It is a field of its own, so that an older version
  keeps it instead of finding a deadline that it can't read.
- `tags` (#147): the names of shared tags.
- `entries` (#144): marks the item as a list, and holds its entries, in
  order. Each entry has its own id. Ticks are check-offs of the list's item
  with that id as the occurrence, not part of the item.
- a pointer to the group file (#151), only on shared items.

**The keyring** (#137): each entry can have private details (its tags and
its parent). The keyring also has a list of tags with ids and names, and
points to the private check-off file. Reading and writing must keep fields
the code doesn't know.

**One occurrence** is identified by the item's id and its `recurrenceId`,
as for skips and moves. Check-offs, missed counts and the timeline all use
that pair. The files use a name made from it (`lib/occurrenceKeys.ts`), which
stays the same when the series is moved.

**Decrypted content isn't trusted.** Check each field when reading it, and
drop what is wrong without losing the item.

## Shared code

| Part | File | From |
|---|---|---|
| What is on today's list | `lib/taskList.ts` | #130, then #131, #135, #142, #145 |
| In what order it is | `lib/taskOrder.ts` | #136, #142 |
| Drawing the list | `components/TaskList.tsx` | #130 |
| Deadlines: when due, how near, overdue | `lib/deadline.ts` | #132, #146 |
| Done, undone, dismissed | `lib/checkoffs.ts` | #133, #134, #145, #152, #154 |
| Missed counts | `lib/missed.ts` | #135, #145 |
| Reading and saving check-off files | `lib/stateFile.ts` | #150, #151, #153, #159 |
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
  an occurrence is done, and never reads the files itself. Shared items
  (#151, #152) and the schedule (#153) then fit in without changing the rest.
- **#137 for everything that adds a field:** it keeps fields it doesn't know,
  so it does that first.
- **#135 for #145 and #146:** it finds undone occurrences since the last
  check-off or dismissal, with a limit on how far back it looks.
- **#137 for #147:** private and shared details never mix by accident. One
  function decides what a share contains.

## Always

Check-offs, counts and warnings are never shown by colour alone. Everything
works by keyboard and in the user's own time zone, clock changes included.
Few words, no guilt (`docs/PRODUCT.md`, "How it feels").
