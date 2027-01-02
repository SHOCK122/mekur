# Roadmap

Phases are ordered core-first, complexity-in-the-middle, polish-last. Each
phase leaves the repo with all tests passing and both production builds
working.

**Standing process, every phase:** after a phase's features are built and
tested, do a dedicated bughunt pass -- actually exercise what was built
(not just re-read the code), fix what's found, add a regression test for
each fix, then re-run the full suite and both production builds before
calling the phase done.

**Standing requirement, all new UI:** accessible by keyboard and screen
reader, contrast measured rather than eyeballed, colour never the only
carrier of meaning.

## Where things stand

The project changed shape mid-way. Phases 1-2 were built on an ACL model
(the server stored which user owned or was invited to which event). That
model leaked the social graph, so it was replaced by the **capability
model** described in `docs/ARCHITECTURE.md`: events have no owner column,
access is proven by presenting a token, and each account keeps an
encrypted keyring of the events it can reach.

Phase 7 consolidates the codebase on that model. Everything the old model
needed and the new one doesn't -- group-event tables, participant lists,
integer priorities, a directory lookup, the list view -- has been removed
rather than left lying around, and several features that were broken by
the switch (invitations, sharing from the timeline) have been repaired.

A port of the API to Rust was started after Phase 8 and fully reverted
(PRs #13-#21); the stack stays TypeScript. See `docs/HANDOFF.md`.

Group scheduling (candidate slots + voting) is **not** currently
available. It was part of the ACL model, and its capability-model
replacement is Phase 10. The schema scaffolding for it was removed in
Phase 7 because nothing used it; it will be re-added with the feature.

## Order of work (from `docs/PRODUCT.md`)

In December 2026 the product direction was written down in
`docs/PRODUCT.md`: Mekur becomes an everyday planner for ordinary people,
combining a to-do list, a calendar and a planner. Its priorities set the
order of the open work below:

1. **Tasks MVP**, web only, target mid-February 2027 (missing it is fine).
2. **Phase 9**: sync efficiency and offline writes.
3. **Floating task list and timed reminders.**
4. **Mobile, desktop and watch apps.**
5. **Phase 10**: group scheduling.
6. **Advertising**, last (see Backlog).

Phase 8's two open items and the Maintenance items go on alongside.
**Phase 11** (key handling hardening) isn't ranked in `PRODUCT.md`; ask
the owner where it goes before starting it.

## Completed phases (summary)

Kept short on purpose -- `git log` has the detail. What's recorded here is
the decisions and lessons that still matter.

### Phase 0 -- Scaffolding ✅
Monorepo (`apps/`, `packages/`), shared Zod schemas, client-side crypto
package, Fastify API, Vite + React PWA, Dockerfiles, CI.

### Phase 1 -- Core single-user scheduling ✅
- Password auth where the password never leaves the device: one scrypt run
  -> HKDF into an auth key, an encryption key, and an X25519 identity
  keypair. The server hashes the auth key it receives, so a DB leak alone
  is not a replayable credential.
- Encrypted event CRUD; offline **read** cache of decrypted events.
- Recurrence on the iCalendar RRULE model, expanded client-side with an
  early-stopping iterator (a minutely rule over months used to freeze the
  UI).

### Phase 2 -- Multi-user (ACL model, since superseded) ✅
Per-event symmetric keys wrapped to each participant via X25519 ECDH,
API keys for agentic clients, readable validation errors. The group
scheduling built here was removed when the capability model landed.

### Phase 3 -- Scale ✅
- Load-tested; real numbers in `docs/ARCHITECTURE.md`.
- Statelessness proven with two API instances on one database. Found and
  fixed a migration race between simultaneously-starting instances
  (advisory lock).
- Web Push (VAPID) with deliberately generic payloads.
- **Correction:** this phase originally claimed an offline *mutation
  queue* (`mutationQueue.ts` / `sync.ts`). That code was lost in a sandbox
  reset and never rebuilt; the docs kept describing it. Offline **writes
  do not exist today** -- they are rescheduled in Phase 9.

### Phase 6 -- Security & accessibility pass ✅
Rate limiting (global + tight auth limit), helmet/CSP on the API, 30-day
JWT expiry, bounded payloads, UUID validation at route boundaries,
accessible names on icon controls, live regions for loading states,
`prefers-reduced-motion`.

### Capability model & timeline (Phase 7 groundwork) ✅
- Capability-based events, encrypted keyrings with optimistic
  concurrency, inboxes with no sender column (ADR in ARCHITECTURE.md).
- One-time friend codes; event codes (capability + key in one string).
- Timeline: real time axis, four orientations, configurable base edge,
  present indicator, continuous zoom, drag-to-pan, drag edges to resize,
  drag away from the base to raise priority, background-only fade,
  open-ended events (now "continuous" items, see the Tasks MVP),
  recurring series on a single row.
- **Fractional ordering** for priority (one write per reorder, no ties)
  and an orthogonal **important** flag (bold + ★ + maroon + hidden
  "Important:" prefix, per WCAG 1.4.1).
- Skipping a single occurrence of a series (EXDATE-style, inside the
  encrypted content so everyone holding the key agrees).

## Phase 7 -- Consolidate on the capability model (this pass)

A refactor phase: no big new features, but it removes a whole model's
worth of dead code and fixes what the model switch broke.

### Fixes for things the switch broke
- [x] **Invitations were undecryptable.** An invite was encrypted with
      ECDH(sender, recipient), but the server (correctly) records no
      sender, and the client only tried its *own* public key -- so every
      invite from anyone else failed silently. Replaced with a sealed box:
      an ephemeral X25519 key per message (sent alongside the ciphertext,
      unlinkable to anyone), plus an optional sender proof inside the
      ciphertext so a named invite's sender is verifiable by the recipient
      but invisible to the server.
- [x] Connections and blocks were keyed by the sender's *friend code*,
      which rotates the moment anyone uses it -- so blocks stopped working
      almost immediately. Now keyed by the sender's verified public key.
- [x] Sharing was only reachable from the hidden list view. It now lives
      in the event edit panel, along with recurrence editing and restoring
      skipped occurrences.
- [x] "Repeat until" was collected by the form and silently ignored.
- [x] "Skip this one" from the edit panel skipped the series' *first*
      occurrence rather than the one clicked.
- [x] People holding a view-only capability had no way to remove an event
      from their schedule. "Remove from my schedule" drops the keyring
      entry (the event itself is untouched for everyone else).
- [x] The repeat-interval field couldn't be cleared while typing (it
      snapped back to 1, so "clear, type 2" gave 12).
- [x] Bughunt in a real browser (two accounts: create, share by username,
      accept, view-only removal, anonymous code invite) found two more:
      the event-code "Add event" button had the same accessible name as
      the create form's (now "Join event"), and the create form's
      datetime inputs overflowed the card.
- [x] Found in PR review: saving any edit rounded an event's start to the
      minute (the inputs show minutes; new events start to the second),
      shifting recurring series and un-skipping their skipped dates.
      Untouched time fields now save the original instant.
- [x] Found in PR review: invites from blocked senders and unreadable
      messages were hidden but never deleted, so they still counted toward
      the 200-message inbox cap and could crowd out real invitations.

### Privacy and security fixes
- [x] `friend_codes.consumed_by` recorded *who redeemed whose code* in
      plaintext -- precisely the social-graph edge the capability model
      exists to avoid storing. Codes are now deleted on use; nothing
      records who used them.
- [x] The public-key "repair" endpoint let any bearer token (including an
      API key) replace an account's public key, redirecting future
      invites to an attacker. Repair now happens inside login, which
      proves knowledge of the password.
- [x] API keys can no longer mint further API keys (Phase 2 hardening
      item); only an interactive session can.
- [x] Removed `GET /users/:username`. Its only purpose was the old invite
      flow, and it was an enumeration surface. `POST /tags/resolve`
      covers inviting.
- [x] Keyring and inbox payloads are validated as envelopes with explicit
      size limits instead of accepted as arbitrary JSON.
- [x] Security headers (CSP, frame-ancestors, nosniff, referrer policy)
      on the **HTML** served by nginx. Helmet only ever covered API
      responses, but XSS in the page is what would expose the locally
      stored keys.
- [x] **Rate limits were shared by every user** in the Docker deployment:
      the API didn't trust nginx's `X-Forwarded-For`, so all requests
      came from one IP and ten failed logins anywhere locked everyone out.
      `TRUST_PROXY` is now configurable. (Originally a hop count; since
      the 2026-11 dependency updates it lists trusted proxy addresses --
      see Maintenance.)

### Removals
- [x] Group-event schemas (`GroupEvent*`, `Slot*`, votes), the API's
      group-event request schemas, `event_votes`, `events.slot_ids/status/
      resolved_slot_id`, `user_relationships`, pseudonym derivation, and
      unused crypto helpers.
- [x] Integer `priority` and the up/down arrows (superseded by fractional
      rank), and the list view that hosted them.
- [x] Stale OpenAPI paths (`/group-events`, `ownerId`); the spec now
      describes the routes that exist.

### Structure
- [x] `POST /events/batch-read` is one SQL query instead of two per event
      (up to 1,000 round trips for a full keyring).
- [x] The web client's 540-line `Calendar` is split into a data hook
      (`useEvents`), a schedule container, a create form, and a shared
      recurrence editor used by both create and edit.
- [x] The keyring is cached in memory per session, so an edit no longer
      re-downloads and re-decrypts it just to find a token.
- [x] One header: sign-out, notifications, invite code, event codes and
      invitations live together instead of being split across two.
- [x] OpenAPI drift is now a test failure: the suite compares the spec
      against the routes Fastify actually registers.

### Test suite
- [x] API test files shared one database and truncated it concurrently,
      so one file could delete another's users mid-test. This was the
      source of the intermittent 401s and "timeouts". Files now run
      serially.
- [x] Tests no longer run scrypt (~2s each) except for the one end-to-end
      login test; the API and web client never see *how* keys were
      derived. Added coverage for friend codes/tags (previously none),
      sealed invitations, the edit panel, and the schedule flows above.

## Phase 8 -- Timeline completion & accessibility

- [x] **Keyboard alternatives for every drag** (WCAG 2.5.7). On a
      focused, editable event: arrows along the time axis move it,
      Shift+arrows move its end, Alt+Shift+arrows its start, arrows across
      the axis re-rank it (away from the base = higher priority). Keys
      follow the orientation, so "later" is whichever arrow points the way
      the event visibly travels. Each press is announced in a polite live
      region, and the keys are described via `aria-describedby`.
      - Step is the largest round unit <= ~1% of the visible span (15 min
        on a day view, never under 1s).
      - Presses preview immediately and are saved as **one** write once
        the keys go quiet for 500ms (or on blur), so holding an arrow is
        not dozens of encrypted round trips -- and later presses build on
        the pending preview rather than a stale copy of the event.
      - Re-ranking passes the next event the focused one actually
        *overlaps* (label separation included, as in `assignLanes`);
        passing a non-overlapping event would change nothing visible. The
        new rank is placed against the passed event's global neighbour so
        it can't tie with anything.
      - Plain Alt is deliberately unused: Alt+Left/Right is browser
        history navigation. Ctrl/Meta combinations are left to the
        browser/OS.
      - Simplification: there are no separately focusable resize handles
        (that would be three tab stops per event); modifiers on the one
        focusable label cover all three drags.
      - Found while exercising it: moving an event entirely out of the
        visible window unmounted its label, so keyboard focus was lost.
        Fixed by the auto-pan item below.
      - Found in PR review and fixed: after one event's save was sent,
        pressing an arrow on a *different* event started from the first
        event's times (and re-sent its save); saves for one event could
        land out of order; raising an event reordered the DOM and dropped
        focus; dragging or opening the editor mid-save started from stale
        times; a failed save was never announced; announcements lacked the
        date. Saves now run one at a time and stay on screen until they
        land, series render in stable (not rank) order, and the editor
        opens once pending changes are saved.
      - Known limitation (shared with dragging): events stored before
        ranks existed get placeholder ranks recomputed each render, so
        passing one of them may not stick. Every event created since has
        a real rank.
- [x] **Keep a keyboard-moved event in view.** A nudge that would carry
      the focused event off screen now pans the timeline with it, so its
      label stays mounted and keeps focus. (`panToKeepInView`, pure.)
      - The view follows the edge being changed (the start for a move or
        Alt+Shift, the end for Shift) once it comes within a label's width
        of the view's edge, so the label is still readable, not just
        mounted. The margin is measured along the time axis (height in the
        vertical layouts) and capped at a quarter of the view.
      - It only ever pans in the direction the edge moved: nudging an
        event that already sits near one edge never makes the view jump
        the other way.
      - Following the end never pans the start past the earlier margin:
        an occurrence is only rendered while its start is in view (see
        the bug below), so stretching an event longer than the view lets
        its end run off screen rather than its label. (Lifted once that
        bug was fixed; see below.)
      - For a series the followed occurrence is the first visible one,
        which carries the label; a change shifts every occurrence alike.
      - Simplification: the pan is not announced. The live region already
        announces the event's new time; the view moving is a consequence.
      - Re-ranking never pans: it changes the lane, not the time.
      - Found in PR review and fixed: the first version followed the end
        unconditionally, so 120 Shift+arrow presses on a day view still
        pushed the start off screen and dropped focus.
      - Known limitation: moving a series with an `until` (or onto skipped
        dates) doesn't shift its occurrences uniformly, so its only
        visible occurrence can cease to exist; no pan can keep that in
        view.
- [x] **Bug (found while building the above): events in progress at the
      start of the view are not drawn.** `expandOccurrences` kept an
      occurrence only if its *start* was inside the view, so an event from
      11:00 to 13:00 vanished once the view was panned to start at 12:00.
      It now keeps every occurrence that *overlaps* the view.
      - The in-progress occurrence is drawn from the view's edge with its
        label pinned there, and competes for a lane from that edge (where
        its label actually is), not from its off-screen start. Both resize
        handles stay, as they already did for an event running past the
        view's end; drags are relative, so the start handle at the edge
        still moves the real start.
      - Of a series' occurrences in progress at the view's start, only the
        latest is returned: repeats share a duration, so it ends last and
        every earlier one lies entirely underneath it in the series' row.
        Skipped repeats don't count (with `includeSkipped`, a later
        skipped one is returned alongside the real one, not instead).
        That keeps a long event repeating more often than it lasts (a
        year-long event every minute) to one extra occurrence, found by
        walking at most 100 repeats back -- so if the latest 100 were all
        skipped, an older one still in progress is not drawn.
      - Simplification: open-ended events still appear only while their
        start is in view. Without an end there is nothing to overlap, and
        counting them would keep every open-ended repeat that ever began
        on screen forever.
      - Lifts the cap on keyboard-following noted above: Shift+arrow now
        follows the end of an event stretched longer than the view, and
        moving an in-progress event earlier follows its end rather than
        yanking the view back to its off-screen start. Moving it later
        never pans: nothing can carry it out of view that way.
      - Found in PR review and fixed: without the old cap, following an
        edge that was *already* off screen jumped the view by however far
        away it was (Shift+arrow on an end three days out panned three
        days), and Alt+Shift on an in-progress event's start yanked the
        view back to it. An edge already off screen is no longer followed.
      - Found while fixing it: jsdom has no `PointerEvent`, so every
        `fireEvent.pointer*(el, { clientX })` in the web tests silently
        dropped its coordinates. The pan test computed a `NaN` view and
        passed only because the old start-in-view check was false against
        `NaN`; with real coordinates its drag overshot the event by two
        days. The test setup now polyfills `PointerEvent` and the test's
        arithmetic is corrected.
- [x] **Label collision: text never overlaps text**, with overlapping
      modals separated by at least one text-height. Exercised in Chromium
      with seven overlapping events and long names, checking every pair of
      label boxes: `main` had 19 overlaps across the six layouts and
      enlarged text; now none.
      - Every label was assumed to be 90px wide, so a long name on a short
        event ran over the next name in its lane. Each event's lane now
        stays taken until the later of its end and its *label's* end, plus
        an 8px gap (`occupiedUntil`, shared by lane assignment and keyboard
        re-ranking). An event that outlasts its name no longer reserves
        90px past its end, so lanes pack tighter too.
      - Label sizes are **measured** after render and fed back into the
        layout (one extra render; sizes depend only on the text, so it
        settles). Until then -- and always in jsdom -- a deliberately
        generous estimate is used. Measuring forces layout, so it runs
        only when the set of labels on screen or the axis changes, plus a
        `ResizeObserver` on the labels for text-size changes and late
        fonts. Measurements persist across pans, capped at 500.
      - Lanes are at least as thick as the thickest label on screen (min
        28px), so names in neighbouring lanes can't overlap even with the
        browser's text size doubled. Neighbouring modals are therefore
        offset by at least one full label: a text-height plus padding.
      - Vertical layouts: names are now set sideways (`writing-mode:
        vertical-rl`), running along time like the horizontal ones.
        Written across, any name wider than a 28px lane covered the names
        in neighbouring lanes, and no lane width short of the longest name
        would fix that. Simplification: sideways text is less pleasant to
        read; the alternative was lanes as wide as the longest name.
      - Found while doing it: with the base on the **left**, every label
        sat at the base whatever its lane (the modal reached the base, and
        the label was pinned to its corner), so all overlapping names were
        drawn in one place. With the base at the **top**, the modal ran
        from its lane *away* from the base.
      - Found in PR review and fixed: because the whole event box reached
        the base, its resize handles and body lay over every lower lane's
        event, and since each box was its own stacking context, a name
        overhanging its event could be painted under (and have its clicks
        taken by) a later neighbour. Now the event -- label, handles, hit
        area -- stays in its own lane, and only its fill reaches the base
        (`fillToBase`), ignoring pointer events. Fills, handles and names
        each share one layer across all events, names on top. This also
        fixes both base-left and base-top above.
      - Consequence: a skipped occurrence now dims only its fill, not its
        name (dimming the whole box made it a stacking context again, and
        dimmed text fails contrast anyway).
      - Found while doing it: the label reservation converted px to time
        using the viewport's *width* even in vertical layouts, where the
        time axis is the height.
      - Also from review: the important star's margin is logical, so it
        stays between star and name when set sideways; measurements are
        keyed by the title as rendered, not trimmed.
- [x] **Clear affordance that the stack axis scrolls when lanes
      overflow.** A count ("N more events stacked beyond the edge") and a
      fade already existed; exercising them in Chromium showed they
      mostly pointed the wrong way.
      - Found while doing it: with the base at the **bottom** (the
        default) or the **right**, an overflowing timeline opened at
        scroll position 0 -- the lanes *furthest* from the base -- with
        the base itself scrolled out of view, and the fade on the edge
        that had nothing past it. The view is now kept a fixed distance
        from the base (`stackOffsetFromScroll` / `scrollForStackOffset`,
        pure), re-applied whenever the stack's size or the layout changes,
        so it opens at the base and stays put as lanes come and go.
      - The note now says how many events are hidden **on each side**,
        and follows the scroll position ("34 more events above, 18
        below."), with a button per side that scrolls a view's worth
        (less a lane, for context) toward them, smoothly unless reduced
        motion is preferred. The old count assumed the view never moved.
        Counts were checked against the real DOM at several scroll
        positions. (`stackOverflow`: a partly visible lane counts as
        hidden.)
      - Each edge with events past it gets a cue -- a fade plus a chevron
        on its own surface-coloured disc (5.0:1, so it never depends on
        the colour of the fill behind it) -- in all four layouts. The old
        fade existed only for horizontal layouts, and only on one edge.
        The cues sit outside the scrolling box, so they stay put while
        it scrolls (the old sticky fade also added 24px of empty scroll).
      - Found while doing it: the stack axis could not be scrolled on a
        **touch screen** at all -- the canvas had `touch-action: none`
        for drag-to-pan, and the canvas fills the scroll area. Drags
        across the time axis are now left to the browser (`pan-y` /
        `pan-x`), so they scroll the stack, while drags along it still
        pan time. Verified with synthesized touch input in Chromium.
        Event labels keep `touch-action: none` (they drag both ways), so
        a swipe has to start on the background.
      - Simplification: the scroll state only re-renders the timeline
        when it changes which events are hidden, not every scroll frame.
      - Found in PR review and fixed: dragging an event re-ranked it by
        the pointer's position in the *viewport*, ignoring the scroll
        offset -- harmless while the view opened at scroll 0, but opening
        at the base made every drag of a base-lane event jump it ~28
        lanes. Lanes are now measured against the canvas. Also: the wheel
        both zoomed and scrolled the stack (React's wheel listener is
        passive, so `preventDefault` did nothing; now a native listener);
        a scroll button that ran out of events unmounted and dropped
        focus (both stay while overflowing, `aria-disabled` when empty);
        the per-side counts were a live region that re-announced at every
        lane while scrolling (the live region now says only how many
        don't fit, which scrolling doesn't change); the cues covered names
        in the outermost visible lane, focus ring included (now layered
        under names, over fills), and the scrollbar (now inset by its
        measured width); a second press during a smooth scroll went a page
        from wherever the animation was (now from where the first was
        headed); and a swipe reaching the end of the stack chained on to
        scroll the page (`overscroll-behavior: contain`).
      - Known trade-off: when the stack *doesn't* overflow, a vertical
        swipe over the timeline now scrolls the page (it previously did
        nothing). That is the expected behaviour for a page on a phone,
        and a horizontal swipe still pans time.
- [x] **Richer recurrence: `bySetPos`, `byMonthDay`, `byMonth`** ("first
      Monday of every month"). Schema, expansion and editor.
      - Monthly and yearly repeats get an "On" choice derived from the
        start: the same date, "the third Tuesday", "the last Friday" (when
        the start is in a month's final week), "the last day" (when it is
        a month's last; yearly, only for February -- otherwise it is just
        the date); yearly ones name the month. Moving the start keeps the
        kind of pattern ("the third Tuesday" moved to a Wednesday becomes
        "the third Wednesday"; a fifth Tuesday becomes the last), so the
        start is always an occurrence of its own series
        (`followStart`, pure). This applies to the editor **and** to
        dragging or keyboard-moving a series on the timeline, previews
        included. Changing the unit to or from months/years resets the
        pattern.
      - Simplification: no free-form day/month pickers ("the 1st and 15th",
        "only in summer"). The schema and expansion support them; a rule
        from another client that matches no offered pattern is shown by its
        description and kept as is (also when its start moves).
      - Found while doing it: rrule evaluates `BYDAY`/`BYMONTHDAY` in UTC,
        so "the first Monday" at 09:00 in Sydney (22:00 UTC on Sunday)
        repeated on Tuesdays -- and, found in review, a plain "day 31" set
        at 20:00 in New York (01:00 UTC on the 1st) repeated on every
        month's last day instead of skipping short months. Rules now carry
        an optional **`tzid`** and are evaluated on that zone's wall clock
        (`lib/zonedTime.ts`, using Temporal; DST gaps resolve forward,
        repeated hours to the earlier one). Every monthly/yearly rule the
        editor writes sets it to the creator's zone, and patterns are read
        in the rule's zone when someone elsewhere edits or drags it, so
        everyone sharing the event sees the same instants. Rules without
        one run in UTC exactly as before -- adding a zone to existing
        series would move their post-DST occurrences by an hour and orphan
        their skipped dates. (Daily and weekly repeats have a zone too
        since #96, below.) Privacy note:
        the zone travels inside the encrypted content, so the server
        learns nothing, but everyone the event is shared with learns the
        time zone it was set in -- inherent in "09:00 on the first Monday,
        there".
      - Found while doing it: **a rule that never matches freezes the
        page.** rrule walks to the year 9999 looking for a match, ignoring
        `until` (it only checks it against matches): ~0.5s per expansion
        for "the sixth Monday", ~7s for a daily "February 30th". The schema
        restricts calendar parts to monthly/yearly rules, requires
        `bySetPos` to have something to pick from and to stay within the
        most days a month or year can offer, and rejects days no chosen
        month has. Decrypted content isn't schema-checked anywhere and
        comes from whoever holds the edit token, so expansion re-validates
        the calendar fields and drops just the ones that fail (an unknown
        zone falls back to UTC; a bad position takes its weekday with it,
        so "the sixth Tuesday" doesn't become every Tuesday). For what
        validation can't see -- "every 12 months from January, only in
        February" -- it remembers per rule whether it ever occurs, so the
        walk is paid once, not on every render.
      - Found in review: validation ran on every expansion (every pan
        frame), so it is memoised per rule object; zoned expansion
        confirmed each occurrence's offset with the previous one's instead
        of a full search, halving the `Intl` work. Temporal has since
        replaced both, and is about twice as fast.
- [x] **Single-occurrence overrides** (iCalendar `RECURRENCE-ID`): move
      one occurrence without splitting the series by hand. Opening an
      occurrence of a series you can edit offers "Change: every occurrence
      / only this one"; "only this one" edits that occurrence's start and
      end and records an `occurrenceOverrides` entry inside the encrypted
      content (`{ occurrence, startTime, endTime? }`, keyed by the start
      the rule gives it, like skips). The panel lists moved occurrences
      with "Put back"; moving one back to the series' times removes the
      entry. Nothing changes server-side.
      - Simplification: only times can differ. Title, importance and the
        rest belong to the series, so the timeline keeps one name per
        series.
      - A moved occurrence is shown wherever it was moved to (also into a
        window its original slot isn't in), and only while the series
        still occurs at its original start -- checked against the rule,
        remembered alongside the list for as long as the rule, start and
        zone stay the same -- so an entry left behind by a change to the
        series is ignored rather than resurrected, and isn't listed (saving
        another move drops it). A skip wins over a move; restoring the skip
        brings the move back. Decrypted content isn't schema-checked, so
        expansion and the panel take at most `MAX_OCCURRENCE_OVERRIDES`
        (200, also the schema's cap; the panel refuses a 201st) and drop
        entries with unreadable or backwards times.
      - **Moving a series now carries its skips and moves along** (editor,
        drag and keyboard alike) where that is exact: fixed-length repeats
        in UTC with no day filter. Before, any change to a series' start
        left its skips keyed to times it no longer had, so they silently
        stopped applying. Moved occurrences keep the times they were moved
        to.
      - A moved occurrence on the timeline has no drag handles or arrow
        keys: those change the whole series, which the moved occurrence
        doesn't follow. It is changed from its edit panel. (Superseded:
        they now change that occurrence alone -- see below.)
      - Found while doing it: the timeline handed the panel the clicked
        occurrence's *displayed* start, which for a moved one is not the
        occurrence it is -- "Skip this one" would have recorded a time the
        series never occurs at. It now passes the occurrence's identity
        (`recurrenceId`).
      - Known gaps: a moved occurrence couldn't be dragged on its own
        (since fixed, below); and a moved occurrence shares its series' single row, so
        one moved onto a sibling covers it. (Skips and moves of weekday,
        calendar pattern and zoned rules being left behind when the
        series' start moves was fixed by the next item.)
- [x] **Keep skips and moves attached when the start of a weekday,
      calendar pattern or zoned series moves** (`exceptionsFollowingStart`,
      pure; editor, drag and keyboard alike). Each exception goes to its
      occurrence's counterpart, worked out on the rule's own wall clock:
      - Fixed-length repeat, no day filter (zoned or not): moved by as much
        as the start. Exact, O(1), also across a change of clocks.
      - Chosen weekdays: moved by the whole weeks the start moved plus the
        change in its time of day. The days are the rule's, not the
        start's, so moving Monday's start to Tuesday leaves Wednesday's
        skip on Wednesday. Fortnightly (and slower) ones move by the
        calendar weeks between the starts, which decide which weeks the
        series falls in.
      - Monthly/yearly: the same occurrence (by rank) of the corresponding
        month or year -- September's third Tuesday to September's third
        Wednesday, 31 May to 30 May, 29 Feb 2032 to 28 Feb 2032. Moving
        the start into another month moves them as many months. In the
        series' first period, which its start may cut short, ranks count
        back from the period's end, so the first months of two series
        starting on different days still line up.
      - A moved occurrence keeps the time of day it was moved to and
        follows its occurrence by whole days, rounded (a series moved a
        week takes its moved occurrences with it; one nudged across
        midnight doesn't move them a day).
      - The rule after the move must be the same, or -- monthly/yearly --
        its pattern following the start: the same kind, or one
        `followStart` falls back to. That is checked by kind rather than
        against one `followStart`, because the editor follows the start
        one edit at a time and its fallbacks depend on the route. Any
        other change to the rule, a deliberate switch to another kind of
        pattern included, leaves exceptions where they are.
      - An exception that can't be placed (not an occurrence; no
        counterpart, e.g. the 31st moved into September; past the
        10,000-occurrence calendar walk, centuries of any offered pattern)
        is kept as it is, so a chosen time isn't lost -- unless the moved
        series has an occurrence at that instant, which it would wrongly
        start to apply to. Then it is dropped.
      - Cost: it runs on every drag frame. Calendar rules walk once per
        series on the rule's clock, converting only hits through `Intl`,
        and the old series' slots are remembered per saved event. Measured:
        a London-zoned monthly series with 100 skips over a century, ~9ms
        per frame; every other kind is O(1) per exception.
      - Found in review (of a first version that counted positions from
        the start): positions shifted May's skip of "the 31st" to April
        when moved to the 30th, and shifted every weekday exception one
        along when the start moved to a day the rule doesn't include; it
        deleted exceptions it couldn't place, chosen times included; the
        editor's step-by-step pattern was rejected; a capped walk silently
        undid far-out exceptions of zoned hourly series; and walking the
        new series through `Intl` cost ~170ms per frame.
      - Found in the second review and fixed: first-period ranks were
        counted from each series' own start (the 15th of a 1st-and-15th
        series lost its skip); a deliberate pattern change plus a nudge
        remapped exceptions; moved occurrences jumped a day when a nudge
        crossed midnight; fortnightly weekday series moved across a week
        boundary landed their exceptions in the wrong weeks; and an
        enormous decrypted skip list overflowed the stack via `Math.max`
        spreading. Raised but not a bug: calendar filters on a daily rule
        are dropped by expansion, so such a series moves like a plain
        daily one.
      - Known limitation: an hourly or minutely series with chosen
        weekdays that repeats every few units leaves its exceptions where
        they are, since its phase doesn't follow weeks.
- [x] **Daily and weekly repeats keep their local time** (#96). They store
      `tzid` too, so "every day at 07:00" stays at 07:00 when the clocks
      change. Hourly and minutely repeats have no zone: on a wall clock
      they would lose an hour on the night clocks go back.
      - A series saved without a zone gains this device's when its repeat
        or start is edited, in the panel or on the timeline
        (`withLocalTime`, `followStart`). Until then it stays as it was.
      - Its skips and moves go along with their occurrences, also when the
        start stays or something else about the repeat changes. Moved
        occurrences stay at the times they were moved to.
      - Chosen weekdays were read in UTC, and are renamed to the local days
        they fell on. Exception: every few weeks, on days that end up in
        different weeks than they were in together, can't be said in local
        days, so such a rule stays without a zone. The editor never wrote
        one.
      - On the timeline the occurrence that was picked up stays under the
        pointer, or moves one step per key press, and the start is worked
        out from it (`startingUnderPointer`). Moving the start by the same
        amount put it an hour off when the clocks change between the two.
      - Known limitation: a monthly or yearly series still moves by the
        pointer's distance, so an occurrence dragged across a change of
        clocks can land an hour from where it was dropped.
      - Known limitation: when a series starting in the hour the clocks skip
        is moved, a skip on that one night doesn't go along.
      - When another device changed the repeat meanwhile, only the zone is
        added to it, or taken away by an undo; the rest of it stays
        (`mergeChanges`).
      - A local time the clocks skip moves forward (02:30 becomes 03:30),
        as for monthly repeats. RFC 5545 says both that and to leave it
        out; a daily reminder shouldn't vanish for a day.
      - Expansion is compared with plain `rrule` for 1,500 random rules
        (`recurrenceComparison.test.ts`).
- [x] **Choose the days of a weekly repeat** (#97): seven checkboxes and a
      "Weekdays" shortcut, writing `byDay`. At least one day stays chosen.
      - If the start isn't on a chosen day, the event starts on the next one
        and its end moves along; a note under the days says so
        (`startingOnChosenDay`). The start field keeps what was typed, so
        nothing changes while someone is still typing or choosing.
        Removing the start's day from an existing "every few weeks" repeat
        keeps the weeks it falls in. When two devices change the start and
        the days apart, the merged series starts at its first occurrence.
        A start that only moved to a new day isn't saved as if it was typed:
        saving moves the times that are stored by then, so a time changed on
        another device stays (`startingOnNewDays`).
      - Moved on the timeline, every occurrence moves as far as the one
        picked up, so the days move too: "Tuesday and Thursday" a day later
        is "Wednesday and Friday" (`movedWithStart`). The keyboard announces
        the new days. In the edit panel only a single day follows the start.
      - Changing the unit drops the days.
      - Descriptions use full day names, the interval and the end.
      - Fixed along the way: a weekly rule with an empty list of days showed
        every day.
      - Known limitation: every few weeks, on days that no longer fall in
        the same week (Monday to Sunday) once moved, the days after the
        week's end land in the series' next weeks, not where they were
        dropped. A rule can't say otherwise without its own week start.
- [x] **Several times a day for one item** (#98): the data and how it
      behaves. The editor and the descriptions are #101, so for now nothing
      in the app adds a time.
      - `extraTimes` in the repeat rule holds up to 11 local times besides
        the start's, for daily to yearly repeats. It needs `tzid`. An entry
        that can't be used is dropped when read, and the rest still work.
      - Each time is its own `rrule` rule, and the results are merged. The
        500 limit is for the item: the rules after the first only look as
        far as the 500th occurrence so far. `RRuleSet` runs its rules one
        after the other, so it can't stop early.
      - Every time falls on the same days and lasts as long. On the first
        day, times before the start's don't take place. `count` counts
        days, so adding a time doesn't end a repeat sooner.
      - Monthly and yearly rules without a `count` now start near the
        window too, instead of walking from the first occurrence.
      - Moving one (`lib/seriesTimes.ts`): another time of day changes only
        that time; another day moves them all. An "every day" repeat moved
        past midnight by less than 24 hours is the exception: only that time
        changes. Typing a new date in the panel always moves them all.
      - Skips and moves belong to one time and follow it. The earliest
        first occurrence becomes the start. Where that would add an
        occurrence on the first day, it is skipped, and so is listed under
        "Skipped".
      - A time that lands on another (to the minute) becomes one with it, and
        the timeline and the panel say so. An occurrence is then skipped
        only if both were; of two moved ones, the time already there wins.
      - A change to the times isn't merged with one another device made to
        the same series: it asks to look again and repeat it.
      - Known limitation: the arrow keys start on the first occurrence in
        view, so to move the evening one the view has to be moved past the
        morning. #101 adds a field for each time.
- [x] **Let dragging a moved occurrence move only that occurrence**
      (`applyTimelineChange`, pure). Drags, resize handles and arrow keys
      on a moved occurrence now change its override and nothing else; on
      any other occurrence they change the series, as before.
      - Its handles say so ("Adjust start of this occurrence of ..."), its
        label is described by its own key help, and announcements say
        "This occurrence of ... moved to ...". Priority stays the
        series' -- one row -- so up/down and dragging across lanes re-rank
        the series, announced under the series' name.
      - Dragged back exactly onto its slot (same start, the series'
        length), the override is removed rather than kept as a move to
        where it already was.
      - The arrow keys' target is fixed by the first press and kept until
        the label loses focus. The label rides on the first visible
        occurrence, so a moved occurrence nudged past a sibling hands the
        label (the same button, which keeps focus) over to it; further
        presses still move the occurrence they started on. Panning follows
        that occurrence rather than whichever one has the label.
      - Saves still in flight are now kept as the fields they change and
        later changes are applied on top (changes compose), replacing
        "merge the previews, re-derive from the saved event". The merge
        couldn't express a series move and an occurrence move in sequence:
        a series move remaps overrides, so the order they happen in
        matters.
      - Found in review and fixed: the keys' target outlived its label
        when the label scrolled away while focused (no blur fires), so a
        later press could write an override for an occurrence the series
        no longer has -- now reset on focus too, and dropped once that
        occurrence is off screen; the key help followed the occurrence
        carrying the label rather than what the keys would change; a series
        nudge panned to follow a moved occurrence that doesn't move with
        it; and failure announcements named the series for an occurrence
        drag.
      - Simplification: only the first visible occurrence has a label, so
        only that one can be moved (rather than resized) by dragging, or
        nudged with the keys -- exactly as for any series occurrence. Any
        moved occurrence can be resized by its handles, and moved from its
        edit panel.
- [x] **Undo for timeline drags** (one level). The last drag, resize or
      keyboard change on the timeline can be put back with an Undo button
      in the toolbar or Ctrl/Cmd+Z while focus is in the timeline.
      - Undo saves what the change replaced, only for the fields it
        changed (times, rank, recurrence, skips, overrides), on top of
        anything still in flight, queued like any other save. An end that
        Shift+arrow added is removed again; a moved occurrence gets its old
        override back and nothing else.
      - One level: each change replaces the entry, and undoing clears it
        (no redo; Shift+Ctrl+Z does nothing). A change that failed to save
        leaves nothing to undo.
      - Undo never overwrites a change made since: if the fields it would
        restore no longer hold what the change set (another device, the
        editor), it announces "Can't undo: ... has changed since" and does
        nothing. Changes to other fields (a renamed title) don't block it.
      - Pressed mid-nudge, the pending presses are saved first and then
        undone, so Undo always means "the change I just made". It works
        while that save is still in flight, queued behind it.
      - The button appears with the first change and then stays, disabled
        (`aria-disabled`) rather than removed, so pressing it doesn't drop
        focus. Its name says what it undoes ("Undo change to Standup");
        the outcome is announced in the timeline's live region.
      - Ctrl+Z in a form control (the layout selects) is left alone.
        Decision recorded: the Phase 8 note that Ctrl/Meta combinations
        are left to the browser is relaxed for Z alone -- browsers have no
        undo for a focused button, so nothing is taken away.
      - Simplification: the entry lives in the timeline component, so it
        is lost if the timeline unmounts (e.g. sign-out). Changes made in
        the edit panel aren't undoable here; the panel has its own Cancel.
      - Found while writing it: the first version only listened for
        Ctrl+Z once the button existed, so undoing the very first change
        while its presses were still pending did nothing.
      - Found in PR review and fixed: undo checked only the fields the
        change set, so a skip, moved occurrence or rule added after moving
        a series (keyed to the moved times) was stranded when the start
        went back -- it now checks every timeline field is still as the
        change left it. Also: a failed undo couldn't be retried; "Undid"
        was announced before the save landed; a deleted event or lost edit
        rights were reported as "changed since"; the button named the
        event as it was before a rename; Ctrl+Z did nothing on non-Latin
        layouts (now also matched by physical key).
      - Raised in review, kept as is: a nudge that nets out to no change
        isn't a change, so Undo then reverts the change before it -- which
        the button names. And if the refresh after a save fails, the
        cached copy from before it is shown, so Undo reports "changed
        since"; the screen shows the old times then too.
- [x] **Bug (#92): signing out left the decrypted events in the browser's
      storage.** Signing out now removes them, also those of accounts that
      used the browser before. A refresh still under way at sign-out, here
      or in another tab, stores nothing afterwards. Whoever signed out
      before this fix has them removed the next time the app opens signed
      out. Connections and blocks stay, because they exist only on the
      device.
- [x] **Bug (#94): an ended session was reported as being offline.** A 401
      for a signed-in request now shows "Your session has ended." with a
      **Sign in again** button, whichever request finds out. The events
      loaded before stay in view.
- [x] **Bug (#182): so was a server error** (429, 500). The last synced
      events stay, and the page says that the schedule couldn't be updated
      just now. "You're offline" is only for when no answer came.
- [x] **Invitations say what they are for (#109):** the title and the start,
      inside the encryption, and in the names of the buttons. Older ones, and
      ones by one-time code, still say "an event".
- [x] **Bug (#218): what was typed while an item was being saved was lost.**
      Only what was for that item is reset now. The dialog from the timeline
      stays open if something was typed meanwhile.
- [x] **A block can be undone (#161):** right after it, with what they sent,
      and later from a list of blocked people. Blocks stay on the device.
- [x] **Bug (#107): editing an event on one device undid a change made on
      another.** A save wrote back the whole event as this device last read
      it. Now the event is read again just before saving, and only what was
      changed here is applied to it (`lib/mergeChanges.ts`); the edit panel
      passes only the fields that were changed.
      - Skipped and moved occurrences are merged one by one. When the start
        moves, the repeat pattern and the exceptions are worked out again
        from what is stored.
      - A change that no longer makes sense (an end before the new start,
        an occurrence the series no longer has, a deleted event) is not
        saved. The message says so, and the event is read again.
      - Both devices changing the same field, and two saves at the same
        moment, were left to #149, below.
      - Each save now makes one more request.
- [x] **Refuse a save based on an old version (#149).** `PUT /events/:id`
      takes the `nonce` of the version a change is based on, and answers 409
      if another one is stored. The app then reads the event again, merges
      and retries, at most five times.
      - The same field changed on both devices, to different values, is no
        longer won by the last save. Nothing is saved, the message names the
        field, and saving again replaces the other value.
      - That holds for a form opened from the offline copy, or left open
        while the event is read again: it remembers the version it showed.
      - Not covered: a change on the timeline is compared with what this
        device had last read when it is sent, a moment after it was made.
- [x] **Bug (#93): a repeat that ended before it started was saved, and the
      event couldn't be reached again.** Both forms now refuse a series
      that never happens (`validateRepeat`): one that ends before the
      start, also when the start is moved past the end, and one whose
      settings match no date before the end. The same check stops two
      devices' changes from adding up to one.
- [x] **Bug (#175): other ways to lose an event the same way.**
      - A series moved past its end on the timeline keeps one occurrence:
        its end moves to the end of that day (`movedSeries`), which is
        announced, and Undo puts it back. The edit form refuses this
        instead, because there both values are in view.
      - The last occurrence can't be skipped, only the series deleted. If
        two devices skip the last two, the second one is told.
      - A skip left from before **Repeat** was turned off no longer hides
        the event.
      - Series that already had no occurrence are listed under the timeline
        with an **Open** button (`HiddenEvents.tsx`), so they can be
        corrected or deleted. They are found on the device; nothing stored
        is changed.
      - Not covered (#175): events saved this way before the fix, and series that
        lose their last occurrence on the timeline (see the known
        limitation about `until` above).
- [x] **Bug (#177): moving an event on one device and changing its end on
      another made it run for more than a day.** Each change was kept as it
      was. Now an event that was moved keeps how long it lasts: the end
      given on the other device moves along. When it isn't clear how long
      it should last, such as when the start was changed on both, the
      change isn't saved and the message says so.
- [x] **Say when an added event is out of view** (#89). When its name can't
      be seen on the timeline, a line under the form says when it is
      ("Added for Wed 30 Dec, 09:00"), with a **Show** button that moves the
      timeline there and focuses it. The timeline never moves by itself, so
      someone adding several events keeps their place.
      - Out of view also means hidden in a crowded stack, which is where a
        new event starts: on top, furthest from the base.
      - A repeating event counts as in view when any occurrence is.
        Otherwise the line gives the first one.
      - It is decided once, when the event is added. The line goes with the
        next add, with Show, or when the event is moved or deleted.
- [ ] How should a **view-only** event look on the timeline? Today it is
      indistinguishable apart from missing handles.
- [ ] Confirm before deleting. "Delete" on a one-off event deletes it for
      everyone it's shared with, with no confirmation. Found in the
      Phase 7 review and left out of that PR.

## Tasks MVP (target mid-February 2027, web only)

From `docs/PRODUCT.md`. Everything new lives inside encrypted event
content or the encrypted keyring: the server must learn nothing it doesn't
already (check-off state, missed counts, tags and lists included).
Check-offs live in their own encrypted files, described in
[`plans/checkoffs.md`](plans/checkoffs.md). The MVP isn't published before
those are saved on a fixed schedule and at a fixed size (#153).

The issues, their order and what they share are in
[`plans/core-features.md`](plans/core-features.md). The timeline work that
is also part of the MVP is in [`plans/timeline.md`](plans/timeline.md).

- [x] **Gridlines** (#115): lines at local midnights, and between them every
      12 hours, 6 hours, hour, 15 minutes or minute, as the zoom allows;
      zoomed out, at the starts of months, years and decades
      (`lib/timelineGrid.ts`, drawn by `TimelineGrid.tsx`). Lines of one
      level are at least 48px apart, and a level fades in up to 72px. Both
      follow the exact span, never a timer or the scales' steps.
      - Thickness and shade follow the spacing too, so the finest level is
        always thin. A fixed thickness per level was tried: zoomed to a
        year, every month line was heavy.
      - A skipped hour has no line and a repeated one has two. For steps
        longer than an hour, a repeated midnight has one line.
      - Simplification: a day counts as 24 hours when deciding what fits, so
        around a clock change two lines can be slightly under 48px apart,
        while they are still faint.
- [x] **Labels on gridlines** (#116): the time, day, month, year or decade a
      line marks, in the browser's locale (`lib/timelineLabels.ts`,
      `TimelineLabels.tsx`). They have their own strip on the edge opposite
      the base, outside the part that scrolls, so they never cover events or
      the "more events" cue. When no label says which day it is, the
      earliest day in view is pinned there; screen readers always get it as
      text.
      - Label text follows its line's strength on a steep curve, and never
        rests half-faded: 150ms after the last zoom it finishes appearing or
        disappearing. Contrast on the surface is 6.26:1 at 95% strength, the
        least it rests at, and 7.12:1 at full strength.
      - Which labels fit is decided by the longest text a level can have, so
        labels don't come and go while panning.
      - Simplification: text is always formatted in the Gregorian calendar,
        because the lines are at the starts of its months and years. On the
        night clocks go back, the repeated hour's two labels read the same.
- [x] **A timeline as wide as the window** (#119), in every layout, with a
      margin of 12 to 64px. The header, forms and messages stay at most
      35rem wide, along the same left edge. On phones the margins and the
      card's padding are smaller, which gives the timeline about 330px instead of
      284px at 390px.
- [x] **Click an empty spot to add an event** (#120). A click or tap opens
      the new-event form in a dialog, starting at that time, rounded to the
      zoom's keyboard step by the local clock (at most whole days). Nothing
      is saved until it is confirmed. **New event** above the timeline does
      the same without a pointer, starting in the middle of the view.
      - A press that moves up to 4px (10px for a finger) is a click, further
        is panning (`isClick`).
      - The dialog and the form on the page share what is typed, but not the
        start, so the one on the page keeps following the clock.
- [x] **Horizontal names beside vertical timelines** (#121), each joined by a
      line to its event's start (`lib/timelineNames.ts`,
      `TimelineNames.tsx`). This replaces the sideways names of Phase 8.
      - Names that would overlap are moved apart along time by the least
        squared distance that keeps them in time order (isotonic
        regression), so lines never cross names or each other. Events in
        progress come first, at the edge of the view.
      - Names are in a layer over the stack, so they stay in view when it
        scrolls sideways. They take up to 55% of the width, and long ones
        are cut short until hovered or focused.
      - Lanes and events are at least 24px, only enough to hit. The event
        itself can be dragged and clicked, not just its name.
      - When there are more names than fit, they become a list (#122,
        below). Only names of events in progress can still be left out, the
        lowest ranked first, with a note of how many. They stay in the page
        for screen readers and the keyboard, and get room when focused.
      - Dragging an event no longer opens it when let go, in any layout.
      - In forced colours, events have an outline in every layout.
- [x] **Crowded names are a list that moves the timeline** (#122), a
      rolodex, in vertical layouts (`lib/rolodex.ts`, `useRolodex.ts`).
      - It starts when the starts in view need more lines than there are. A
        repeating event has a name for each of its starts, so repeats alone
        can start it. It stays while someone uses it or moves the view.
      - The wheel, dragging and Tab move it by one start, which is then in
        the middle of the view, highlighted by a frame and bold text.
        Dragging a name no longer moves its event there: the event itself
        can be dragged, and arrow keys on the name still move it.
      - One turn of a mouse wheel is one start, whatever distance the
        browser reports. Smaller movements add up to 50px. With Ctrl, which
        is also a pinch, it zooms as elsewhere.
      - Several events can start together, so the place in the list is kept
        beside the time in the middle, and only used while they agree.
      - Names of what is in progress stay at the past edge, in less than
        half the view.
      - Tab goes through the names that were in view when it came in, then
        out. Every step brings more into view, so it would never end.
      - Only names in view and three beyond each end are in the page.
- [x] **Vertical by default** (#123): later is further down and events stack
      from the left. A layout that is chosen is remembered on that device
      (`lib/timelineLayout.ts`), also after signing out, and never sent. On
      a phone, swiping the timeline moves through time, and swiping the
      times beside it scrolls the page.
- [x] **Time columns** (#124) for the time, day, month and year open from
      the right edge of vertical layouts (`lib/timeColumns.ts`,
      `TimeColumns.tsx`), fade with the zoom (#125) and move the timeline
      (#126). Horizontal layouts are #127.
      - Closed, there is a small triangle. A mouse within 44px of the edge
        turns it into a handle, and a click there opens them. A finger or
        the keyboard uses the triangle itself, a button of 24 by 48px.
      - The times line up with the gridlines and take the place of their
        labels. Zoomed out, when there are no times, the labels are back, so
        that something always says what the lines mark. The other columns show what is in the middle of the view,
        between two lines and in bold, with two before and after it.
      - Which there are depends on how long a day is on screen: the time goes
        at 144px, the day at 4px and the month at 0.8px, and then there is
        only the year. The month in the middle says its year.
      - A column fades over the last quarter of zoom before it goes, on the
        labels' curve, so it never rests halfway either. Its width goes
        along, and what takes its place comes as it goes: the labels for the
        times, the year for the month. With reduced motion they switch.
      - When less than 128px would be left for events and names, as at 200%
        text on a phone, the month has no column and the day says it. The
        time and the day always stay. Zoomed out, when the day beside the
        labels would leave less than 64px, there are only the labels.
      - Dragging one moves the timeline by its unit for each row, at most 7
        days a second, or 7 weeks for the year. What is faster is dropped, so
        the timeline stops when the drag does. The values roll along, except
        with reduced motion.
      - A click on a value puts its start at the start of the view. The
        arrow keys change a column by one, towards the value drawn on that
        side. When a focused column goes, focus moves to one that stays.
      - A finger on the times scrolls the page, as a phone has no other room
        for that beside open columns.
      - Whether they are open isn't remembered.
- [x] **Moments** (#52). Start with no end is a **moment** by default,
      items stored before this included (`docs/DECISIONS.md`, 2026-12-19):
      drawn as a solid line in its own lane at its start, with no edges to
      drag, and taking its lane only as far as its name. A per-item
      `continuous` flag, inside the encrypted content, keeps the old
      open-ended behaviour (fading bar to the edge of the view, end
      draggable). The create form and edit panel show a "Continuous"
      checkbox while there's no end; the flag is dropped once an item has
      an end. Screen readers hear "Moment, no end." or "Continuous, no
      end." as the label's description, and Shift+arrow on a moment says
      it has no end instead of giving it one.
      - Simplification: a moment's mark is a 2px line in the text colour
        (17.74:1 on the timeline, 8.19:1 on an event's fill), with no
        separate dot or diamond; the label sits where one would go.
- [x] **Kinds of items** (#164): a keyring entry, invitation or event code
      for anything but an event says so in `itemKind`. This version knows no
      kinds yet. It keeps such entries, and asks people to update for such
      invitations and codes. Needed before goals and the check-off file.
- [x] **Private details in the keyring** (#137): each event can have tags and
      a parent there, and there is a list of tags.
      They sync, are in the offline copy, and are never shared. The list is
      an entry of its own kind, because devices from before this version
      erase anything beside the entries.
- [ ] **One item model.** Start, end and repeat all optional. No times is a
      goal; start with no end is a moment (above); start and end is an
      event. Items can have a deadline.
- [x] **Nesting.** Items sit under other items; checking off a parent makes
      its first child next.
      - [x] Putting items under others, ordering them and taking them out,
        and showing and folding that in the list (#141). The rules are in
        `lib/nesting.ts`. At most 5 levels.
      - It is the person's own, in the keyring, so it also works on items
        that can only be viewed. Each change is worked out from the keyring
        as it is stored by then, so two devices can't make a circle. One that
        is stored anyway is opened when it is read.
      - Nesting doesn't take something with a time out of today's list: it
        isn't put inside a goal. If what an item is under isn't on today, it
        is one level up, or on its own, and says what it is under.
      - A new goal can be made under an item, from where items are arranged.
        It gets its place in the same save that adds it to the keyring.
      - When an item is deleted or left, those under it take its place.
      - [x] Sending what is under an item along with an invitation (#147), at
        most 100 items, for viewing only. Not in event codes, which would
        become very long. Later changes to the arrangement aren't sent (#155).
      - [x] Checking off a parent makes the first one left under it next, and
        checking that off the one after it (#142, `withNext`). What is under
        one that was done comes before the one after it.
        - It says "Next" before the name, and when checking off. In the list it
          comes after what is due today. It takes the place of the one before
          it, also while the list is used.
        - What is under an item is folded away until someone unfolds it, which
          is remembered on the device. After putting something under an item,
          that is unfolded until the page is opened again.
        - For what repeats it goes by the day. Passed over: what has no
          occurrence today, what repeats under something that is done for
          good, and what this person can't check off.
- [x] **The private check-off file** (#150, plan in
      `docs/plans/checkoffs.md`), in three parts.
      - [x] What is in it, which change wins, and how it stays small
        (`lib/stateFile.ts`).
      - [x] Saving it, and the waiting list on the device
        (`lib/stateFileSync.ts`).
      - [x] Signing out with changes still waiting: it saves them first, or
        asks (`SignOutDialog.tsx`). What was kept is saved after signing in
        again.
      - [x] A smaller format (#253): a busy person's file takes 11 KB after a
        year and 28 KB after five, instead of 60 and 150. Files in the first
        format are converted on the next save.
- [ ] **Checking off**, and **missed counts**: a missed repeating task
      doesn't replace today's copy; today's copy shows a count ("Breakfast
      ×3").
      - [x] Items that don't repeat (#133), from the list and from their
        details. What is done moves to a "Done" section of the list, and
        stays where it is on the timeline, with a check mark and a line
        through its name. "Undo" stays until something else is checked off.
        Everything asks `lib/checkoffs.ts`.
      - Each row of the list has a checkbox just before it. The arrow keys
        stay on the checkboxes, or on the names. After checking off, focus
        goes to the row that took the place.
      - Who can only view an item can't check it off, and is told why.
      - A shared item is only checked off for oneself until #152.
      - [x] Repeating items (#134): each occurrence on its own, from the list,
        or from its details when it is opened there or on the timeline.
        - A check-off stays with its occurrence when that, or the series, is
          moved or changes its time zone, exactly as a skip does. How far the
          series was moved is kept in the item (`history`,
          `lib/occurrenceKeys.ts`), since nobody can change other people's
          files.
        - Another repeat, or another number of times a day, starts again from
          that moment. What came before is still shown as done. Known limit:
          not when a monthly or yearly repeat becomes a daily or weekly one,
          or when it becomes one by the hour or minute.
        - "Done" in the list only has today's occurrences. Others are on the
          timeline.
        - On the timeline, the name has the mark for its own occurrence. The
          others have one where there is room (18 px). Without it they don't
          look done, so that it is never said by colour alone.
        - Repeats by the hour or minute remember the latest 200, besides those
          of the last 30 days.
      - [x] What isn't done stays (#135, `lib/missed.ts`): something from an
        earlier day is in the list until it is checked off.
        - What repeats has one row, with a count that includes today's:
          "Breakfast ×3". One check clears it. Without an occurrence today,
          the last one stays. Each time of day counts by itself. By the hour
          or minute, only today's count, in one row for those up to now.
        - Skipped ones don't count, moved ones where they are now. A changed
          repeat counts from that moment.
        - Nothing from before the account first used this counts: the first
          device writes that day into the keyring. Nor does what this person
          can only view, since they couldn't clear it. Past events do, since
          those can be dismissed.
        - It looks back only as far as the last one that was done or
          dismissed, and stops at 99.
      - [x] "Did these happen?" (#145): past events with a start and an end,
        in a group that is folded at first and absent when empty. One that
        repeats is one entry with its count, also with several times a day.
        - These, and whatever else is left from an earlier day, can also be
          rescheduled or dismissed (`RescheduleDialog.tsx`). Rescheduling
          keeps how long it lasts, and moves only that occurrence of what
          repeats.
        - Dismissed is kept apart from done, in the private check-off file,
          also for shared items until #154. Later occurrences still show.
          Something that doesn't repeat is asked about again once it gets
          another start. Who can only view an item can dismiss it.
        - A missed task that is on again today has one row, for today's. It
          can't be dismissed there, only checked off.
- [x] **A plain task list beside the timeline** (#130): what is on today, in
      time order, and since #136 the most urgent first. (The floating version
      comes later.)
      - What is on it (`lib/taskList.ts`, pure, with the day as input) is
        separate from drawing it (`TaskList.tsx`). A row is one occurrence.
        Its identity stays the same when it moves, and focus stays with it.
      - The list comes before the timeline, on screen and for Tab: beside it
        from 50rem of room, otherwise above it with its own scrolling.
      - It is one Tab stop. The arrow keys, Home and End move within it.
      - Today is looked at every second (`useToday`), which also covers
        sleep and a changed clock or time zone.
      - A continuous item stays on the list after the day it started. Of a
        repeating one, only today's starts are listed.
- [x] **Goals** (#131): items without a start time. "No time" is a choice when
      adding and editing, and now stays the default.
      - They are in the list after today's tasks, in the order they were
        added, and on the timeline only if they have a deadline.
      - An end, "Continuous", a repeat, skips and moves need a start
        (`START_FIELDS`). Removing the start says which of them go with it.
      - If another device changed one of those meanwhile, removing the start is
        refused, and so is a change that needs a start another device removed
        (`mergeWithoutStart`).
      - A start that is there but can't be read isn't taken for a goal: the item
        is listed as one that can't be displayed, as before.
- [x] **Deadlines** (#132), a date, with a time if there is one.
      - Without a time it is stored as a date, so it is the same day in every
        time zone, and due by the end of that day (`lib/deadline.ts`).
      - Something with a deadline and no start is on the timeline at its
        deadline, with an hourglass, also once overdue. It moves like a
        moment. Without a time it is a minute before midnight and moves by
        whole days.
      - Its name is before the line, not after it, so that at the end of a
        day it is in that day.
      - The timeline draws it as an item that starts at its deadline
        (`timelineItems`); what is saved is the deadline (`changesToSave`).
      - [x] **On repeating items** (#146): so many days after each start, by a
        time or by the end of that day, or minutes for repeats by the hour or
        minute (`dueAfter`). The form shows a real example.
        - Each occurrence's deadline is worked out in the form that one-off
          items have (`deadlineOf`), so the list, its order and its words are
          the same. It follows the series' time zone, and goes along when the
          occurrence or the series is moved.
        - When something begins to repeat, or no longer does, its deadline
          stays as far from the start.
        - Of several that weren't done, the list shows the first deadline.
        - An event with an end whose deadline is near is listed as a task,
          not under "Did these happen?".
      - [x] **Due marks** for items with a start, repeating or not (#146,
        `lib/dueMarks.ts`): an hourglass at the deadline, in the event's own
        row, with a dashed line from where the event ends. Clicking it opens
        the event. What it says is also in the event's name for screen
        readers. What is done or dismissed has none.
        - If only the deadline is in view, the name is where the view begins.
          Looking for those takes no longer for a long deadline.
        - None for what is done, nor where occurrences are less than 32 px
          apart: they would be a smear.
        - The line is at least 3.4:1 on an event and 7.4:1 beside it.
- [x] **Rising deadlines** (#136): an item rises and grows more visible as its
      deadline nears; overdue shows an alert symbol, not colour alone.
      - The list is in order of: overdue, how near the deadline is, important,
        how often it was missed, and time. These are steps compared one after
        the other (`lib/taskOrder.ts`), not points added up, so that the order
        can be explained in a sentence.
      - Near is this week, tomorrow, today and overdue. From the day before, a
        goal is with today's. So is something with a start on another day.
      - Of what is overdue, the latest comes first, so that old things don't
        bury it. What this person can only view doesn't rise once it is
        overdue: they couldn't clear it.
      - An item is as near as the nearest under it. What is under it keeps its
        own order. If that is folded away, the item's row says what is due.
      - Nothing moves while someone uses the list: until they go elsewhere, or
        for a minute after they last did something (`useSteadyOrder`).
      - A missed count stands out more at 2, 3 and 5.
- [ ] **Tags**, several per item, user-created, defaults *work*, *life*
      and *birthdays*; show or hide a tag in one tap.
      - [x] Making, giving, renaming and deleting them (#138). They are the
        person's own, so they also work on items that can only be viewed.
        They are shown in the list and the panel, not on the timeline.
      - An item and its tags, new ones included, are saved in one write of
        the keyring. Deleting a tag takes it off every item in one write too.
      - The defaults aren't stored until someone changes their tags
        (`DEFAULT_TAGS` in `lib/tags.ts`). From then on the stored list is
        all there is, so a deleted default stays gone.
      - Names are compared without regard to capitals or spacing. If two
        devices make the same tag, there is one.
      - The deadline and the tags are folded away in both forms, like the
        repeat, and say what is set (`FoldedPart.tsx`).
      - [x] Showing and hiding them (#139), in the list and on the timeline
        together. An item is shown while any of its tags is, and items
        without tags have a toggle of their own. What is hidden is kept on
        the device, as ids. Something that is saved while its tags hide it
        is announced, with a button that shows it.
      - When a hidden tag is deleted, items without tags are shown again:
        the tag's items may be among them.
      - [x] Sharing them (#147), by name, in the item's encrypted content. The
        share dialog has it, for people who can edit the item, and can make
        them private again. They are in the recipient's filter: as their own
        tag if the name is the same, and otherwise as one more
        (`withSharedTags` in `lib/tags.ts`).
- [x] **Plain lists** of anything (#144). A list is one item that holds all
      its entries (`entries` in `EventContent`, an owner decision), so it is
      shared as a whole. The rules are in `lib/lists.ts`.
      - What is ticked is with the check-offs, by the entry's id, not in the
        item. On a shared list it is only for you until #152. Clearing ticked
        entries, or removing one, also unticks it, so that file doesn't grow.
      - Each action is applied to the list as it is stored by then. Changes
        to different entries on two devices both stay. If both changed the
        same entry, the second person is told, and what is stored stays.
      - Changes show at once and are saved in the background, several
        together if they come quickly. If saving fails, they stay on screen
        with "Try again". They don't survive closing the page: there are no
        offline writes yet (Phase 9).
      - At most 500 entries of 200 characters, and 80 KB together.
      - Lists have no tags, deadline or nesting in the app, and the tag
        filter doesn't hide them. An older version shows a list as a goal,
        without its entries, and keeps them.

## Phase 9 -- Sync efficiency & offline writes

Note: an earlier draft proposed `GET /events?from=&to=` for time-windowed
fetching. That is incompatible with end-to-end encryption -- the server
would have to know event times to filter on them. Windowing has to happen
client-side; what *can* be reduced is how much is re-downloaded and
re-decrypted.

- [ ] Incremental batch read: the client sends the `updatedAt` it last
      saw per event; the server returns only what changed plus which ids
      are gone.
- [ ] Decrypt cache keyed by `(eventId, updatedAt)` so unchanged events are
      never decrypted twice.
- [ ] Offline writes: a mutation queue with conflict detection (compare
      `updatedAt`; surface conflicts rather than last-write-wins), rebuilt
      from the design in `docs/ARCHITECTURE.md`.
- [x] More than 500 items (#128): the app reads them in batches of at most
      500. If one batch fails, it shows the last synced copy and says so,
      never a part. The keyring holds at most 1 MiB encrypted: room for about 3,000
      items, or 2,000 that each have a tag and are under another. When it is full, a save that needs more room is refused with an
      explanation, and nothing is lost.
- [ ] Keyring backup/export. The keyring is a single point of failure --
      lose it and every event in it is permanently unreachable. An
      encrypted export file is the cheapest real mitigation.
- [ ] The offline event cache stores **decrypted** content in
      `localStorage`. Encrypting it buys nothing while the key sits next to
      it (see Phase 11), so this is tied to that work.

## Floating task list and timed reminders

- [ ] Research accessibility best practice first, including apps and games
      known for it.
- [ ] Tasks float over the timeline, drifting gently in priority order;
      the list opens into a scrollable list on tap. Overdue tasks jitter
      occasionally and glow at the pace of slow breathing.
- [ ] With reduce motion on, no floating: a Rolodex of 3-7 visible tasks.
      Tab moves between list and timeline, arrows within each.
- [ ] Gestures (tap: details, double tap: done, swipe: snooze), each with a
      button and a keyboard equivalent.
- [ ] Timed reminders, including lead times ("leave 30 minutes before").
      The server mustn't learn when they fire: mobile apps schedule them on
      the device. On the web, push reminders are opt-in with the trade-off
      explained, because browsers expect every push to show a notification,
      which rules out hiding real pings among silent decoys.

## Mobile, desktop and watch apps

- [ ] Mobile: weigh a native app against a wrapped PWA (Capacitor).
- [ ] Desktop: the web app in a wrapper.
- [ ] Watch.

## Phase 10 -- Group scheduling on capabilities

- [ ] Candidate slots inside the encrypted content; opaque slot ids
      server-side.
- [ ] Votes under per-event pseudonyms derived from the voter's
      capability, so the server cannot link one person across events.
- [ ] Resolution strategies (rank-sum default, minimax alternative).
- [ ] Decide how an unresolved event renders on the timeline (all
      candidates faintly / nothing / one spanning block).
- [ ] Revocation by re-keying: rotate the event key and redistribute to
      remaining holders.
- [ ] Series invitations vs. per-occurrence overrides: an invitee to a
      whole series is **not** automatically on a split-off occurrence
      (the split exists because that occurrence is different).

## Phase 11 -- Key handling hardening

- [ ] The encryption key and identity secret live in `localStorage` in
      plaintext, readable by any injected script. Options: wrap with a
      non-extractable WebCrypto key, or keep keys in memory only and
      re-prompt for the password per session.
- [ ] Public keys come from the server, so a malicious server could
      substitute its own and read new invites. Add safety numbers /
      fingerprint comparison for connections.
- [ ] Passkeys/WebAuthn as an additional login method.
- [ ] Re-tune scrypt (`N=2^17`) against real low-end device timings.
- [ ] Real end-to-end push delivery in a browser against a real push
      service (backend, service worker and UI are tested; the last mile
      is not).

## Maintenance

- [x] **Dependency security updates (2026-11).** `npm audit` reported 17
      vulnerabilities, 5 of them in production dependencies, including a
      critical one in `fast-jwt` (under `@fastify/jwt`) and high ones in
      `fastify` and `fast-uri`. Every dependency was updated within its
      allowed range, which clears all but two groups (below).
      - npm 10 (bundled with Node 22) crashes resolving `vitest`'s optional
        peer dependencies, even for a fresh install; `npm ci` from the
        lockfile is unaffected. The update was done with npm 11
        (`npx npm@11 update`); npm 10 still installs from the result.
      - Found by the typecheck: Fastify 5.12 treats a numeric
        `trustProxy` as trusting nothing (a hop count can't tell the proxy
        from a client faking `X-Forwarded-For`). `TRUST_PROXY=1` would have
        silently put every user behind nginx in one rate-limit bucket
        again. `TRUST_PROXY` now lists trusted addresses (`uniquelocal`
        in docker-compose), and a hop count is rejected at startup.
- [x] Dependabot opens weekly PRs for npm (minor and patch grouped),
      Docker images, docker-compose, GitHub Actions and dev container
      features. Node and PostgreSQL majors are excluded: they are
      migrations, not bumps.
- [x] `zod` 3 -> 4 (high: memory exhaustion validating oversized
      collections, GHSA-mrhx-c7xc-m3w5; fixed in 4.6.6). Request bodies
      were already capped at 256KB (keyring 1.5MB), but a 170KB batch read
      of invalid entries still produced 85,000 issues and an 11MB reply.
      It is now one issue. Found by running the same inputs through both
      versions, since the existing tests passed either way:
      - `.datetime()` now requires seconds. Stored content may lack them,
        so `IsoDateTimeSchema` in `packages/shared` accepts both.
      - `.uuid()` now checks the version and variant digits. The API uses
        `z.guid()`, which accepts what zod 3 did.
      - Whole numbers above 2^53 are now rejected. Kept: they were never
        exact, and the keyring version column can't hold them.
      - Validation issues have different codes, extra fields and wording.
        `path` and `message`, all the web client reads, are unchanged in
        shape and now documented in `openapi.ts`.
- [x] `vite-plugin-pwa` 1 -> 2. The built app is byte-for-byte the same,
      and the app shell still loads offline.
      - **The moderate advisories it was meant to clear remain**, in its
        `workbox-build` / `glob` / `minimatch` dependencies: 2.0.0 still
        uses `workbox-build` 7.4.1, the newest release, which needs `glob`
        11. They go away once `workbox-build` moves to a fixed `glob`.
        Build-time only: `glob` and `minimatch` don't ship to users, and
        `npm audit --omit=dev` doesn't list them.

## Backlog (optional, deliberately deferred)

- CalDAV import/export; Google/Microsoft sync (off by default)
- i18n
- Native push (with the mobile apps, above)
- Background job queue -- nothing is slow enough to need one yet
- Advertising, the last priority: opt-in, shopping lists only, users
  never share information with advertisers (`docs/PRODUCT.md`). A
  separate project; constraints recorded in `docs/ARCHITECTURE.md`

## Measured constraints (don't rediscover these)

- Text composited below ~75% opacity drops under WCAG AA on the modal
  colour (2.92:1 at 60%, 1.42:1 at 25%). Hence background-only fade.
- Red text fails on the modal background (`#B3324E`-family ~3.02:1). Only
  very dark colours clear AA against both fade endpoints; `#5C0F0A`
  scores 6.34 / 13.75.
- Stack density: at 22px line-height, 100 mutually-overlapping events
  need ~2,200px of stack axis and 500 need ~11,000px. Hence scrolling.
- `GET /events` without a `LIMIT` measured ~34 req/s; bounded, ~212 req/s.
  Every list endpoint stays bounded.
