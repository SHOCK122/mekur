# Plan: check-offs, dismissals and shared nesting

How check-offs are stored, saved and shared (#133, #134, #145, #149 to
#155, #158, #159). It adds to `core-features.md`. If the code shows a better
way, change this plan in the same PR, except for what the owner decided.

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
8. All push notifications use one text: "You have something new in mekur."
9. Shared lists follow the same schedule in the MVP, with an "Update now"
   button that saves and fetches at once.

## What others do

| Question | Found | What mekur does with it |
|---|---|---|
| How is completion shared? | iCalendar and JSCalendar store progress for each participant. JSCalendar calls a task completed when *all* participants have completed it [1][2]. Todoist allows one person per task, and suggests copying the task for each person if several must do it [3]. | Store it per person, as the standards do. The rule on top is ours: anyone counts for everyone. "One each" is JSCalendar's rule, so it fits later. |
| Which states? | Loop Habit Tracker, an open-source habit app, stores a small number per day, with separate values for no, yes and skipped [4]. | The same idea, with a bit for each day. |
| How do devices merge? | Replicache keeps unconfirmed changes on the device and replays them on the server's newest version [5]. Actual Budget merges messages ordered by a hybrid logical clock [6]. | Replay, because saves can be made to follow one another (see "Saving"). There is no need to merge two bitmaps, and a full CRDT library would be large for three states. The clock idea is useful for ordering. |
| How do logs stay small? | Actual keeps every change. The way to shrink its file is a "sync reset", which discards changes other devices haven't synced yet [7]. Secsync, for encrypted documents, uses snapshots with the updates since then [8]. | Snapshot and updates in one file: the bitmap is the snapshot. A late device keeps its changes, which is where the reset fails. |
| Forgetting too early? | Cassandra, a distributed database, documents deleted data coming back as "zombies" when a machine returns after the deletion marker has expired [9]. | After folding, the bitmap still holds the result, so an old change can be compared with it. |
| How are group files encrypted? | CryptPad puts the keys in what is shared, gives editors a signing key, and says that access can't be revoked, so former members keep the keys [10][11]. Messaging Layer Security (MLS) changes keys when members change [12]. | Like CryptPad. MLS needs a service that orders membership changes, and mekur can't remove anyone yet. Look at it again with re-keying in Phase 10. |
| Hiding when and how much? | Vuvuzela sends messages of one size at a constant rate, with empty ones when there is nothing to say [13]. Padding to sensible steps hides most of what sizes reveal [14]. | The same, while the app is open. |
| Moving things at the same time? | Two moves that are each fine can together put an item inside itself. Researchers found such bugs in Google Drive and Dropbox [15]. | One save at a time per file, and a reader that breaks loops the same way everywhere. |

## The file

Both kinds are saved as an ordinary item, with the same `keyId`, so the
database doesn't mark them. The private file is ordinary JSON with packed
parts (#253):

```
file
  v, revision          format, and a count that only goes up
  clock                the latest time the server is known to have had
  foldedUntil          log entries before this are in the history
  salt                 part of every fingerprint
  archives[]           older files, with the years they hold
  repeats[]            one for each repeat and time of day
    item, track          the item's id, and which time of day
    person               left out for the file's owner
    done                 for each year, a bit for each day
    dismissed, undone    the same. Rarely there
    times                of a repeat by the hour or minute, a list instead
  once[]               one for each year: what doesn't repeat
    year                 when it was checked off. Left out for the oldest
    done                 fingerprints, sorted
    dismissed, undone    the same. Rarely there
  log                  one packed text, and the names it refers to:
  devices[], people[]
```

A group file (#151) has one section for each item, encrypted separately, and
each section has this shape, with "i" in place of the item's id. The file
itself knows a section by a tag that only holders of the item can make:

```
group file
  v
  closed               made for a code, so nothing is added. Only a hint
  sections             by tag, each an encrypted text
```

People and devices have other names in each section, made from the account's
key, so that all of someone's devices find the same ones. A section also has:

```
  names                names and contact details, encrypted with a key that
                       people who join by code don't get
  nesting              shared sub-items, in order
```

Fields that an app doesn't know are kept when it saves. A change to what is
inside a packed text needs a new `v`: an older app then refuses to save, and
asks to reload.

**Bitmaps.** One for each person and time of day. Each local day, in the
repeat's own time zone, has a fixed position.

- The position follows from the date alone, so nothing walks the series from
  its start. Weekly and monthly repeats leave gaps, which cost little: a
  year is 46 bytes.
- One year is one piece, so old years can move on by themselves.
- A day without a bit is not done. Dismissed days have a bitmap of their own,
  which is only there when there are some. So do days that are `undone`: not
  done, also when an older file says otherwise. Without that, undoing
  something from a year that has moved on would not last.
- A changed repeat starts a new bitmap from that moment. The old one stays
  readable without knowing the old repeat.
- As built (#134), the day is the one that the occurrence would have if the
  series had never been moved. The item itself says how far it was moved and
  when its repeat changed (`history`), so everyone who has it can see that,
  but not what anyone checked off. A monthly or yearly repeat uses the first
  day of the month or year, because "the first Monday" moved by a day moves
  each month by another number of days.
- Repeats by the hour or minute keep a list of their latest 200.

**Fingerprints.** For one-off items and entries of lists, the file has the
first 6 bytes of a salted SHA-256 of the item's id, the entry and the person.
Whoever asks whether something is done has its id. So the file can't list
what is in it, and nothing needs that.

- They are in one sorted group for each year, so that the oldest can move to
  an older file first. What comes from the first format has no year, and
  counts as the oldest.
- Two of them can be the same, and then one item would show as done. For one
  file with 5,000 of them, the chance is about 1 in 20 million.

**Whose and by whom.** Each log entry says whose state it changes and who
changed it. These differ when Sam unchecks what Ada did. Unchecking for
everyone is one entry for "everyone", so it also covers a check-off that
arrives late from someone else's device but was made earlier.

**A change** is known by its device, the time and count it was made with, and
a random number that each tab picks. So one that is sent twice counts once,
also when its time was corrected because of a wrong clock: then the original
is kept with it. Two tabs can record something in the same millisecond, as
recording takes no lock.

**The log** keeps about 30 days, and at most 1,000 changes in the
private file or 200 for one shared item. Older ones are folded into the
history, which keeps who and what, but not when. Each change takes about 8
bytes: its state, which repeat, which device, the milliseconds since the one
before, and the tab's number. Anything else is there only if it is needed.

**Size.** Measured with the real code, before encryption (#253):

| | After 1 year | After 5 years |
|---|---|---|
| Light: 5 daily, 3 weekly, 100 one-offs a year | 3 KB | 9 KB |
| Busy: 20 daily, 5 weekly, 300 one-offs a year | 11 KB | 28 KB |
| Heavy: 30 daily (5 of them 4 times a day), 10 weekly, 1,000 one-offs or list ticks a year | 26 KB | 73 KB |

So light and busy use stay within the smallest step of #153, 32 KB, for five
years. The first format (#150) took 48, 150 and 425 KB after five years. Ten
years of a daily item take under 1 KB, besides the log.

**Files in the first format** are read, and turned into this one on the next
save. Their changes keep the ids they had until they are folded, at most 30
days later. So a change that still waits on another device in the old form is
known again. There is no way back: an app from before #253 asks to reload.

An item holds just under 96 KB (128 KB as base64, encryption included). When
the private file is full, its oldest years move to a second file, which is
read only when someone scrolls back that far. One-off items move as well, the
oldest year first. Because an old item can still be on screen, a
file with such items is read along with the first. The log is shortened only
when that isn't enough, and this year's bitmaps move last. The older file is
saved before the first one, so an interruption leaves history in both, not in
neither. An older file is never changed: a new one takes its place, with
what the last one held if there is room. So an interrupted save can't leave
one that disagrees.

Group files fill up sooner, because each section is padded and encrypted by
itself. Measured with the real code after five years (#151), with a fifth of
the items daily, two fifths weekly and the rest once:

| | Least it could take | Sections of 1, 2, 4, 8 KB | 1 KB, then steps of 512 bytes |
|---|---|---|---|
| 12 items, 2 people | 1 KB | 26 KB | 22 KB |
| 30 items, 4 people | 4 KB | 83 KB | 69 KB |
| 10 items, 12 people | 2 KB | 70 KB | 45 KB |
| 80 items, 4 people | 11 KB | 221 KB | 183 KB |

How often others could see a section grow in those five years, and on which
day first, for an item that 4 people share:

| | 1, 2, 4, 8 KB | Steps of 512 bytes | 1 KB, then steps of 512 bytes |
|---|---|---|---|
| Once | never | never | never |
| Weekly, a fifth done | 1 time, day 959 | 3 times, day 147 | 2 times, day 959 |
| Weekly, all done | 1 time, day 623 | 3 times, day 28 | 2 times, day 623 |
| Daily, a tenth done | 1 time, day 548 | 3 times, day 29 | 2 times, day 548 |
| Daily, all done | 2 times, day 153 | 4 times, day 4 | 3 times, day 153 |

So sections take 1, 2, 4, 8 KB and so on, as that shows the least. Smaller
steps would hardly save data anyway once whole files are padded to 32, 64 or
96 KB (#153). Above 64 KB a section goes up by 1 KB, as twice as much wouldn't
fit. Once a file passes 64 KB, newly shared items start another one for the same person. When one
would pass 96 KB, its biggest items move to a file of their own. One item
that is too big by itself isn't saved, and the app says so. That takes
thousands of ticks in one list.

## Saving

1. A change applies on screen at once, and goes on a waiting list on the
   device.
2. To save: read the newest file, apply the waiting changes, fold old log
   entries, and save **only if the stored version is still the one that was
   read** (#149). Otherwise start again. The version is the envelope's `nonce`,
   which is new on every save, compared inside the `UPDATE` itself.
3. Only then does the change leave the waiting list.

So every file has one line of versions, and folding happens in one place.

**Which change wins?** For the same item, person and occurrence, the later
one. Times come from a hybrid logical clock, so a slow clock can't undo a
change it has already seen. No change can be later than the moment the
server stored it, so a later time comes from a wrong clock and becomes that
moment. Every device that reads this version finds the same, which it
wouldn't with its own clock. The file remembers the latest such moment, in
case the server's clock is behind for a while. A time more than a day beyond
both the file and the device isn't believed, in case that clock is ahead. The
30 days are counted from the latest such moment too.

**Offline for more than 30 days.** The change may be older than
`foldedUntil`, so there is no time to compare with. Then the stronger state
stays: **done, then dismissed, then not done**. So a late "done" always wins,
also over "dismissed", and a check-off is never lost. A late *uncheck* can
be, which is the smaller harm.

**The waiting list** has to survive closing the app:

- It is written to the device before the screen shows the change. If that
  fails, the person is told.
- It is encrypted with the account's key. While you are signed in, that key
  is on the device too, so this protects no more than the events already
  stored there (Phase 11 in the roadmap). After signing out, the key is gone
  and the list can't be read.
- Each change is stored by itself, so two tabs can't undo each other.
- One tab saves at a time (Web Locks; without HTTPS there are none, and the
  server then refuses one of two saves). Each change has an id, so applying it
  twice changes nothing.
- **Signing out** first tries to save. If that fails, the app says how many
  changes are still waiting. The person can stay signed in, sign out and keep
  them, or discard them. Kept changes stay encrypted on this device, and are
  saved when the same person signs in here again. An expired session keeps
  them in the same way.

**An older version from the server.** Each device remembers the highest
`revision` it has seen. If the server sends a lower one, the device keeps
its own copy and says so. Another device may have saved on top of the older
version first, and then the count says nothing. So a device also puts back
each change from its copy that is newer than `foldedUntil` and not in the
log: it can't have been folded, so it was lost.

**Fixed schedule and size (#153).** All files are saved after the app opens
and every 5 minutes while it is open, changed or not. They are padded to
32, 64 or 96 KB, encryption included. Each file waits a random moment of up
to 30 seconds, so they aren't all saved together. Until #153 is built, saves
happen at once, and the server can see when something was checked off. **The
MVP isn't published before #153.**

**When the app is hidden,** it tries to save all files once more, changed or
not. This is best effort, because the browser may stop it:

- Requests that outlive a page (`keepalive`) may hold 64 KiB in total [16].
  One 32 KB file takes about 43 KB as sent, so only one fits.
- The app has a service worker, which can be asked to finish work after the
  page is gone [17]. It isn't bound by that limit, but the browser still
  decides how long it runs. #153 tries this and measures it.
- There is no time to read the file first, so it is based on the version read
  last. If another device saved since, the server refuses it.
- Either way, a change leaves the waiting list only once it is saved.

**How late do others see it?** Up to about 10 minutes while both apps are
open: up to 5 to save, and up to 5 for the other app to fetch. If the app was
closed before saving, not until it is opened again.

**"Update now"** (#153) saves and fetches all files at once. The server can
see that someone pressed it, but not why, or for which item.

## Group files

**Which file.** What someone shares by name goes in one file for each
person they invite. The keyring says which, by that person's public key. An
item that is shared with Ada and later with Sam stays in the file for Ada,
and Sam joins it. Choosing by the exact group instead would start a new file
for nearly every item, as people are invited one at a time, and then the
server could count the items. Two people who each share things with the other
have two files, because neither can know of the other's.

Anything shared by code gets its own, because nobody knows who will use the
code. Nothing else is ever added to it. What makes sure of that is the
keyring, which never names such a file for a person. The file itself says
that it is closed, but whoever uses the code could change that. So a file that
was made for a person is never used for a code, even if it holds only that
item.

**Moving to another file** happens when an item gets a code while it is in a
file for a person, and when a file is too big:

1. The item's section is saved in a new file.
2. In the old file, a note takes its place that says where it went. That is
   saved only if the old file is still the version that was copied, so
   nothing can be lost in between.
3. The item's content names the new file. Only then is the code made.

After step 2, whoever reads the old file follows the note, also a device that
was offline, and the next person who can edit the item does step 3. Before
step 2, nothing points to the new file, so it does no harm. The tests cut this
off at every request.

**Finding it.** The item's encrypted content holds the file's id, tokens and
key. Everyone who has the item can therefore open it, also someone who was
invited by another guest. No separate exchange is needed.

**Sections.** A new person must not be able to read activity on the *other*
items in the file. So each section is encrypted with a key derived from its
item's key (HKDF, in `packages/crypto`), and its tag is derived the same way.

Comparing two versions of a file could still show which section changed. So:

- every save encrypts again **every section the app can open**, changed or
  not
- sections are padded to 1, 2, 4, 8 KB and so on, and never get smaller

What someone in the group can still see about sections they can't open:

- how many there are, their tags, which stay the same, and when one is added
  or moves to another file
- when a section grows to the next size, which over the years hints at how
  much an item is used
- whether the file is closed, so that someone may have joined by code
- which sections are encrypted again together, and so belong to items that
  one person has. If they also share an item with that person, its log may
  tell them who that is.

They can't see whether anything changed, or what. Hiding the rest would need
encryption that people can renew without the key, or a file for each item,
which would show the server more.

**Joining.** The person sees the item's history. The share dialog says so.

**Leaving.** Their app stops using the file. Their check-offs stay. They
could still have the keys, and the app never claims otherwise.

**View-only people** can dismiss, so they need to be able to write to the
file. Apps stop them from checking off. The server can't, and someone with a
changed app could also alter or erase the file. Each device keeps its last
good copy, so this is a nuisance rather than a loss. A signature for each
change would prove who made it, but mekur has no signing keys yet.

A file that can't be read or saved only holds up its own items: what was done
to them keeps waiting on the device, and the app says so. Private check-offs
and other files are saved as usual. Otherwise one person could stop another
from saving anything.

**Names** (#159) are what people call themselves. They must never reach
someone who joined by code, because a one-time code promises that neither
side learns who the other is.

- Each section has a separate **names key**, chosen at random. It travels
  only in invitations sent by name, and is kept in the keyring. Names in the
  section are encrypted with it.
- Codes never carry it: not one-time codes, and not event codes. Someone who
  joined by code can't read names, whenever they were written. To them,
  everyone is "Someone".
- Their app has no names key, so it can't write a name either. To others they
  are "Someone" too.
- People invited by name still see each other's names after a code is used.
- Someone who joined by code and is later invited by name gets the key then.

The reviewer suggested removing names before a code is used, and never
writing them again. That depends on every device knowing in time, also one
that was offline, and older copies would still hold the names. With a
separate key there is nothing to remove.

People who joined by code can still tell people apart by their random ids, and
see when each of them did something.

**Shared or private?** When an item becomes shared, its section is first
written to the group file and then removed from the private one. If that is
interrupted, both hold the same changes, and applying them twice changes
nothing. Each save first looks for such leftovers in the private file. So it
also finds what a device saved there that didn't know yet.

**Dismissals** stay in the private file, also of shared items, until #154:
people are told first that others will see them. So a shared item can have
something in both files. Undoing a dismissal is saved in both, and stays in
the private one until it is folded. Otherwise another device, whose copy still
has the dismissal, would put it back. Not covered: undoing one from a year that
has already moved to an older private file (#154 should look at it).

**Items shared before #151** get a file when someone who can edit them shares
them again. Checking them off doesn't do it: nothing says that they are
shared, as neither the server nor the keyring ever kept that. People who were
invited could only view them, so they can't do it either.

## Rules on top

`lib/checkoffs.ts` is the only code that knows about files. It answers "what
is the state of this occurrence, for me?":

- **done** if anyone's latest state is done. Unchecking clears "done" for
  everyone, and records who did it. It leaves dismissals alone.
- otherwise **dismissed** if I dismissed it
- otherwise **not done**

The first line is the rule "anyone". "One each" replaces only that line, and
unchecking then clears only your own state. An item without a rule, or with
one the app doesn't know, uses "anyone".

## Telling others about a dismissal

A notice is a sealed inbox message, so sending one needs the recipient's
account id and public key.

- **Finding them:** when someone invited by name opens the item, their app
  adds their name, account id and public key to the names part of the section.
  Everyone with the names key can then reach them. Guests who were both invited
  by name can therefore notify each other.
- **Who can't be reached:** people who joined by code, and people who haven't
  opened the item in the app yet. The dialog names who will be notified, and
  says that people who joined by code won't be. It can't count them, because
  someone who joined by code and did nothing leaves no trace. Someone who
  joined by code can't notify others either.
- **What the server sees:** messages from one account to several others at the
  same moment, as with invitations. Only when the person chooses it.
- **Older apps** delete kinds of message they don't know. So #158 comes well
  before #154: unknown kinds are kept, and the push text is neutral.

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
- when someone presses "Update now"
- that one account sends messages to others at the same moment, if someone
  chooses to notify them
- edits to items themselves, as today

**In a copied database,** files aren't stored with an account. But files saved
in the same session have times close together, so someone could guess which
belong to one person, and more surely with several copies. The random delay
blurs this and doesn't prevent it.

It can't see what was checked off, when, how often, by whom, or that anything
was.

## Sources

Read on 2026-12-26. For 12 to 15, only abstracts and summaries.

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
16. [Fetch standard](https://fetch.spec.whatwg.org/), on `keepalive`
17. [MDN: ExtendableEvent.waitUntil()](https://developer.mozilla.org/en-US/docs/Web/API/ExtendableEvent/waitUntil)
    and [ExtendableMessageEvent](https://developer.mozilla.org/en-US/docs/Web/API/ExtendableMessageEvent)
