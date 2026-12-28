# Mekur: product vision

Every agent working on this repo reads this. Changes are reviewed against
it. When it conflicts with a feature request, ask the owner. How things
are built is in `ARCHITECTURE.md`; what is built is in `ROADMAP.md`.

## Who it's for

Ordinary people who want a planner: the pen-and-paper organizer, on their
phone. Mekur is a to-do list, a calendar and a planner in one.

Secondary audiences, served by the same design rather than separate
features: people at real risk (journalists, sources, activists), privacy-
minded people, self-hosters, and AI agents acting for a user.

## What it does for them

It helps you get through your day and remember what matters, without
pestering you. Privacy is something users mostly notice as an absence:
nothing tracks them, nothing nags them to come back, no ads unless they
ask for them.

## One kind of thing

Everything is an **item**. Start time, end time and a repeat rule are all
optional:

- No times, no repeat: a **goal**. "Learn Spanish."
- A start, no end: a **moment** by default. "Bedtime 22:30" does not run
  into the next day. The user can make it continuous instead.
- A start and an end: an **event**. "Soccer game 10:00-11:30", with a
  **lead time** ("leave 30 minutes before") that triggers a reminder.
- Any of these can **repeat** ("every day", "every hour during work") and
  can have a **deadline**.

Items **nest**. "Brush teeth" and "Breakfast" sit under "Wake up"; checking
off "Wake up" makes "Brush teeth" next. Nesting must be discoverable
without instructions.

Items carry **tags**, like labels: one item can have several, and users
create their own. Defaults are **work**, **life** and **birthdays**.
Showing or hiding a tag is one tap, so "only work" during the day and
"everything but work" in the evening is easy. **Lists** hold anything; a
list marked as a shopping list is the only place ads can ever appear.

## The core experience

In their first five minutes, a new user plans their average day: wake up,
brush teeth, breakfast, work, lunch, meetings, gym, picking up the kids,
dinner, bed, each with its own cadence. They add one long-term thing with
a deadline, like "Send Sam a birthday card by the 14th."

After that, the app shows **today**:

- A **task list** floats over the **timeline**. Tasks drift gently,
  roughly in priority order, faded until the user taps the list, which
  opens into a scrollable list showing when each was scheduled and when it
  is due.
- **Undone tasks carry forward.** A missed repeating task does not replace
  today's copy; today's copy grows more noticeable and shows a count:
  "Breakfast ×3".
- **Deadlines rise.** "Paper due Friday" floats higher and grows more
  visible as Friday nears. Once overdue it shows an alert symbol.
- **Gestures:** single tap opens details, double tap completes, swipe
  snoozes. Each also has a button in the details view and a keyboard path.
- **Reminders scale with priority.** An urgent or due-today task may push;
  "stretch every hour" nudges quietly. Users can always turn it down.

## How it feels

- **Clean.** Plenty of space, little decoration, nothing on screen that
  isn't earning its place.
- **Calm and airy, but alive.** Motion is gentle. An overdue task jitters
  occasionally, not constantly; its glow pulses at the pace of slow
  breathing.
- **Few words.** "Breakfast ×3", not "You've missed breakfast 3 days in a
  row!" No guilt, no exclamation marks.
- **Sunset pastels, slightly desaturated,** as backgrounds, with dark text
  on top.

## Principles, in order

1. **Privacy beats convenience, but try hard for both.** When a feature
   needs the server to learn something, first look for a design where it
   doesn't, even if it costs more work, battery or delay. If there is
   none, the feature is opt-in with the trade-off spelled out in plain
   words, or it waits. Example: timed reminders. The server can't know
   when lunch is. Mobile apps schedule reminders on the device; on the
   web, push reminders are opt-in with the trade-off explained (browsers
   don't allow silent decoy pushes, so hiding real pings among fake ones
   isn't possible there), and otherwise reminders appear while the app is
   open.
2. **Accessible by default.** See below. Not traded away for looks.
3. **Simple first; hide complexity until it's needed.** A new user sees
   items, today and the timeline. Advanced options exist but don't crowd
   the first screen.
4. **Features last.** A feature that breaks 1-3 waits.

## Accessibility

- **High contrast is the default.** A softer palette ships only if it
  measures as passing.
- **Reduce motion** stops the floating. The task list becomes a Rolodex:
  3-7 tasks visible depending on screen size, scrolled through, with tasks
  sliding in behind their neighbours and receding at the top.
- **Keyboard:** Tab moves between the task list and the timeline; arrow
  keys move within each. Every gesture has a single-tap or key equivalent.
- **Colour never carries meaning alone.** Overdue has a symbol, missed has
  a count.
- Before building the task list, research best practice, including apps
  and games known for accessibility.

## Platforms

The phone is the main device; web and desktop must be fully usable.
Planned: mobile (native vs. wrapped PWA still to be weighed), desktop (the
web app in a wrapper, like Jellyfin), and watch. **Offline editing is
required**: changes made offline sync when the connection returns, and
conflicts between devices are surfaced, never silently overwritten.

## Money

Ads are the **last** priority and **opt-in only**, and only on shopping
lists. The client matches ads locally against the shopping list; the server
never sees the list. Users who opt in get a base revenue share. Users
**never share information with advertisers**. Proving that an ad was seen
uses zero-knowledge tokens (blind-signed, as in `ARCHITECTURE.md`), so the
server can count views and pay people without learning which ads any
person saw. Ads are off on self-hosted instances unless the host turns them on.

## Non-goals

1. **No ads or data collection without opt-in.** The most important rule.
2. No dark patterns: no streak-shaming, guilt messages or notifications
   designed to pull people back.
3. No central account needed to self-host.
4. Not a social network: no feeds, followers or public profiles.
5. No selling or sharing data with anyone the user hasn't explicitly
   chosen.
6. No lock-in: users can always export everything they put in.
7. No overclaiming: don't promise safety we haven't verified. Until
   Mekur has had an independent security review, say so plainly.

This list will grow.

## Priorities

1. **MVP by mid-February 2027, web only** (a target; missing it is fine): the
   item model (optional start, end, repeat), nesting, checking off, missed
   counts, a plain task list beside the timeline, rising deadlines, tags
   (with the defaults), plain lists.
2. Offline editing.
3. Floating and breathing visuals; timed reminders.
4. Mobile, desktop and watch apps.
5. Group scheduling.
6. Ads.

## Always ask the owner first

- Anything that lets the server learn something new about users, however
  small or documented.
- Anything touching ads or payments.
- Changing a principle, a non-goal, or this document.
- New notification behaviour, especially anything pushier than the user
  chose.
- Changing the visual identity: palette, motion style, tone of text.
- Removing or downgrading an accessibility feature.
- Removing a feature users already have.
- Weakening encryption or the capability model, or changing a documented
  accepted leak.
- Migrations that drop or rewrite existing data.
- A language or stack migration.
- Force-pushing, or committing to `main` directly.
- Releases, deploys, or anything else that reaches real users.

## When in doubt

- **Would the server learn something new?** Find another way, make it
  opt-in with the trade-off explained, or ask.
- **Is this more than the first screen needs?** Hide it behind a tap.
- **Does it nag?** Make it quieter, or let the user turn it up.
- **Does it move?** Make it calm, and give it a still version for reduce
  motion.
- **Is meaning carried by colour or a gesture alone?** Add text, a symbol
  or a button.
- **Is it a new kind of thing?** Try to express it as an item first.
- **Does it need many words?** Use fewer.
- **Not sure it fits this document?** Ask; don't guess.
