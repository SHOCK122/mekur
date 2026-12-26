# Plan: timeline

How the timeline issues of the MVP fit together. Each issue has its own
acceptance criteria. This plan only covers what they share, so that an
early one doesn't get in the way of a later one. If the code shows a better
way, change this plan in the same PR.

## Order

| Order | Issue | Needs |
|---|---|---|
| 1 | #114 Zoom buttons | |
| 2 | #115 Gridlines | #95 |
| 3 | #116 Labels on gridlines | #115 |
| 4 | #119 Wider timeline | |
| 5 | #120 Click an empty spot to create an event | |
| 6 | #121 Vertical: horizontal names with lines | |
| | *Then the core features, `core-features.md`* | |
| 7 | #122 Rolodex for crowded names | #121 |
| 8 | #123 Vertical by default, layout remembered | #122 |
| 9 | #124 Time columns: open and close | #123, #116 |
| 10 | #125 Time columns: fade with the zoom | #124 |
| 11 | #126 Scrub and jump | #125 |
| 12 | #127 Time columns in horizontal layouts | #126 |

## Where code goes

`Timeline.tsx` is almost 1,500 lines, and most of these issues touch it. So
new parts go into their own files, and `Timeline.tsx` keeps the state and
puts them together:

| Part | File | From |
|---|---|---|
| Gridlines and their labels | `components/TimelineGrid.tsx`, `lib/timelineGrid.ts` | #115, #116 |
| Names beside the events, and lines | `components/TimelineNames.tsx`, `lib/timelineNames.ts` | #121, #122 |
| Time columns | `components/TimeColumns.tsx`, `lib/timeColumns.ts` | #124 to #127 |

As now, geometry goes in `lib/` as pure functions with tests, and
components only draw it. Move existing code only when an issue needs it.

## Shared data

- **The view** stays `centre`, `spanSeconds` and `orientation`. Nothing
  else stores a position in time. The rolodex, jumping and scrubbing all
  move the view by setting `centre`.
- **`calendarUnits`** (#115): the starts of local hours, days, months, years
  and decades in a range, using Temporal (#95). #116, #124 and #126 use it
  too. Nobody steps by a fixed 24 hours.
- **`fadeStrength`** (#115) and the label curve with its "never rest
  half-faded" rule (#116): #125 reuses both.
- **`TimelineEntry`** (#121): one start in view, with the item's id, its
  `recurrenceId`, its time, its shape and its name. The pair of id and
  `recurrenceId` is its identity, so focus survives while the view moves.
  - #121 names one entry per series. #122 names one per start in view.
  - Items with only a deadline (#132) become entries at their deadline.
    They need nothing special in the rolodex.
- **Click or drag** (#120): one threshold decides whether a press was a
  click. #121, #122 and #126 use the same one.

## Edges

Several parts want the edge opposite the base, so there is one order from
the events outwards: events, names (#121), the "more events" cue, gridline
labels (#116) or, when open, the time columns (#124). Each part takes its
own strip. None is drawn over another.

Who gets a press, first match wins:

1. an event, its name or its handles
2. buttons and open time columns
3. the edge area that opens the columns (#124)
4. an empty spot: a click creates an event (#120), a drag pans

The wheel moves the rolodex over crowded names (#122), and zooms everywhere
else.

## What later issues need from earlier ones

- **#121 for #122:** events can be dragged by their body, because dragging a
  name will move the list. Name positions come from a pure function that
  takes entries and the space, and says which don't fit.
- **#121 for #132:** a name can belong to a mark other than an event's start.
- **#116 for #124:** labels can be hidden while the date in view stays
  available to screen readers.
- **#124 for #127:** columns take the axis as an input from the start, even
  though only vertical layouts use them at first.
- **#119 for #130:** the page has room for a list beside the timeline.

## Always

Four layouts, both time directions, a 390 px wide phone, 200% text, forced
colours and reduced motion. Every drag has a keyboard alternative. Panning
stays as fast as before, measured with many events.
