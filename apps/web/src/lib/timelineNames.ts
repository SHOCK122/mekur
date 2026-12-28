import type { TimeDirection } from "./timeline.js";

/** A start in view, and what it needs to be named beside the timeline. */
export interface TimelineEntry {
  /** The event's id. Together with `recurrenceId` this tells entries
   * apart, also while the view moves. */
  id: string;
  /** Which occurrence it is, by the start the series gives it. */
  recurrenceId: Date;
  /** When it starts, which can be before the view does. */
  startMs: number;
  /** Fractional rank: when not all names fit, higher ones are kept. */
  rank: string;
}

export interface NamePlacement {
  /** The name's top edge, in px from the top of the view. */
  top: number;
  /** Where the event starts in the view, in px from the top: its real
   * start, or the edge of the view if it was already in progress. */
  startPx: number;
}

/**
 * Where to put names, one line each, beside a vertical timeline.
 *
 * Each name wants to be level with its event's start. Names that would
 * overlap are moved apart along the time axis, by the least total squared
 * distance that keeps them in time order and inside the view. That is
 * isotonic regression, solved by merging neighbours that collide into
 * blocks, which takes linear time after sorting. Lines from starts to names
 * placed this way never cross one another, because both are in one order.
 *
 * When there are more names than lines, the lowest ranked are left out, and
 * `keep` (the one that is focused or dragged) never is.
 */
export function placeNames(
  entries: TimelineEntry[],
  view: { startMs: number; endMs: number; lengthPx: number; direction: TimeDirection },
  nameHeight: number,
  keep: string | null = null
): { placed: Map<string, NamePlacement>; leftOut: number } {
  const placed = new Map<string, NamePlacement>();
  const span = view.endMs - view.startMs;
  const room = nameHeight > 0 ? Math.max(0, Math.floor(view.lengthPx / nameHeight)) : 0;
  if (span <= 0 || entries.length === 0) return { placed, leftOut: entries.length };

  let shown = entries;
  if (entries.length > room) {
    shown = [...entries]
      .sort((a, b) => {
        if ((a.id === keep) !== (b.id === keep)) return a.id === keep ? -1 : 1;
        if (a.rank !== b.rank) return a.rank > b.rank ? -1 : 1;
        return a.id < b.id ? -1 : 1;
      })
      .slice(0, room);
  }

  const forward = view.direction === "forward";
  const inOrder = [...shown]
    .sort((a, b) => a.startMs - b.startMs || (a.id < b.id ? -1 : 1))
    .map((entry) => {
      const fraction = Math.max(0, Math.min(1, (entry.startMs - view.startMs) / span));
      return { id: entry.id, startPx: (forward ? fraction : 1 - fraction) * view.lengthPx };
    });
  if (!forward) inOrder.reverse();

  // Measured from where each would be with all names packed at the top, the
  // positions only have to not decrease.
  const blocks: { sum: number; count: number }[] = [];
  inOrder.forEach(({ startPx }, index) => {
    let block = { sum: startPx - nameHeight / 2 - index * nameHeight, count: 1 };
    for (let last = blocks.at(-1); last && last.sum / last.count >= block.sum / block.count; last = blocks.at(-1)) {
      block = { sum: block.sum + last.sum, count: block.count + last.count };
      blocks.pop();
    }
    blocks.push(block);
  });

  const slack = view.lengthPx - inOrder.length * nameHeight;
  let index = 0;
  for (const { sum, count } of blocks) {
    const offset = Math.max(0, Math.min(slack, sum / count));
    for (let i = 0; i < count; i++, index++) {
      const { id, startPx } = inOrder[index]!;
      placed.set(id, { top: offset + index * nameHeight, startPx });
    }
  }
  return { placed, leftOut: entries.length - shown.length };
}
