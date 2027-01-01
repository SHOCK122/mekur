import { useId, useMemo, useState } from "react";
import type { DecryptedEvent } from "../lib/events.js";
import { hasRoomUnder, MAX_LEVELS, nestingProblem, placedOf, treeOf, type NestingChange } from "../lib/nesting.js";

export const itemName = (event: { title?: string } | undefined) => event?.title?.trim() || "Untitled event";

interface NestingFieldsProps {
  event: DecryptedEvent;
  events: DecryptedEvent[];
  /** Those that others aren't put under any more, such as what is done. */
  over: ReadonlySet<string>;
  /** Saves at once. Resolves to whether it was saved. */
  onChange: (change: NestingChange) => Promise<boolean>;
  /** Makes a goal under this one, at once. Resolves to whether it can be seen
   * in the list, or null if it wasn't made. */
  onAdd: (title: string) => Promise<"shown" | "hidden" | null>;
}

/** Puts an item under another, takes it out, and moves it among the others
 * there. */
export function NestingFields({ event, events, over, onChange, onAdd }: NestingFieldsProps) {
  const listId = useId();
  const [chosen, setChosen] = useState("");
  const [said, setSaid] = useState("");
  const [busy, setBusy] = useState(false);
  const [title, setTitle] = useState("");

  const byId = useMemo(() => new Map(events.map((e) => [e.id, e])), [events]);
  const tree = useMemo(() => treeOf(placedOf(events)), [events]);
  const parent = tree.parents.get(event.id);
  const above = parent && tree.parents.get(parent);
  const siblings = parent ? tree.children.get(parent)! : [];
  const index = siblings.indexOf(event.id);
  const children = tree.children.get(event.id) ?? [];
  const nameOf = (id: string) => itemName(byId.get(id));

  const choices = useMemo(() => {
    const possible = events.filter(
      (e) => e.id !== parent && !over.has(e.id) && nestingProblem(tree, event.id, e.id) === null
    );
    const names = new Map<string, number>();
    for (const e of possible) names.set(itemName(e), (names.get(itemName(e)) ?? 0) + 1);
    return possible
      .map((e) => {
        const twice = names.get(itemName(e))! > 1;
        const when =
          twice && e.startTime
            ? `, ${new Date(e.startTime).toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" })}`
            : "";
        return { id: e.id, name: itemName(e) + when };
      })
      .sort((a, b) => a.name.localeCompare(b.name));
  }, [events, over, tree, parent, event.id]);
  const target = choices.some(({ id }) => id === chosen) ? chosen : "";

  async function change(what: NestingChange, text: string) {
    if (busy) return;
    setSaid("");
    setBusy(true);
    const saved = await onChange(what);
    setBusy(false);
    if (saved) setSaid(text);
    if (saved && what.kind === "under") setChosen("");
  }

  async function add() {
    const name = title.trim();
    if (busy) return;
    if (!name) return setSaid("Type a title first.");
    setSaid("");
    setBusy(true);
    const added = await onAdd(name);
    setBusy(false);
    if (!added) return;
    // What was typed meanwhile stays.
    setTitle((now) => (now.trim() === name ? "" : now));
    setSaid(added === "hidden" ? `“${name}” added, but hidden by its tags.` : `“${name}” added.`);
  }

  const move = (by: -1 | 1) => {
    const possible = index + by >= 0 && index + by < siblings.length;
    return (
      <button
        type="button"
        className="header-link"
        // Not disabled, which would lose the focus at the first or last place.
        aria-disabled={!possible || busy}
        onClick={() => {
          if (possible) void change({ kind: "by", id: event.id, by }, `Now ${index + by + 1} of ${siblings.length}.`);
          else setSaid(by < 0 ? "Already the first." : "Already the last.");
        }}
      >
        {by < 0 ? "Move up" : "Move down"}
      </button>
    );
  };

  return (
    <div className="nesting-fields">
      {parent && (
        <>
          <p id={listId}>
            Under <strong>{nameOf(parent)}</strong>:
          </p>
          <ol aria-labelledby={listId}>
            {siblings.map((id) => (
              <li key={id} aria-current={id === event.id || undefined}>
                {id === event.id ? <strong>{nameOf(id)}</strong> : nameOf(id)}
              </li>
            ))}
          </ol>
          <div className="nesting-actions">
            {siblings.length > 1 && (
              <>
                {move(-1)}
                {move(1)}
              </>
            )}
            <button
              type="button"
              className="header-link"
              aria-disabled={busy}
              onClick={() =>
                change({ kind: "out", id: event.id }, above ? `Now under ${nameOf(above)}.` : "Now on its own.")
              }
            >
              Take out
            </button>
          </div>
        </>
      )}
      {choices.length > 0 ? (
        <div className="nesting-choice">
          <label>
            {parent ? "Put under something else" : "Put under"}
            <select value={target} onChange={(e) => setChosen(e.target.value)}>
              <option value="">Choose an item</option>
              {choices.map(({ id, name }) => (
                <option key={id} value={id}>
                  {name}
                </option>
              ))}
            </select>
          </label>
          <button
            type="button"
            aria-disabled={busy}
            onClick={() => {
              if (target) void change({ kind: "under", id: event.id, parent: target }, `Now under ${nameOf(target)}.`);
              else setSaid("Choose an item first.");
            }}
          >
            Put under
          </button>
        </div>
      ) : (
        !parent && <p>There is nothing to put this under yet.</p>
      )}
      <p role="status">{said}</p>
      {children.length > 0 && (
        <>
          <p id={`${listId}-children`}>Under this:</p>
          <ol aria-labelledby={`${listId}-children`}>
            {children.map((id) => (
              <li key={id}>{nameOf(id)}</li>
            ))}
          </ol>
        </>
      )}
      {over.has(event.id) ? null : hasRoomUnder(tree, event.id) ? (
        // Not a form: this can be inside that of the item.
        <div className="nesting-choice">
          <label>
            New goal under this
            <input
              type="text"
              value={title}
              maxLength={500}
              onChange={(e) => setTitle(e.target.value)}
              onKeyDown={(e) => {
                if (e.key !== "Enter" || e.nativeEvent.isComposing) return;
                e.preventDefault();
                void add();
              }}
            />
          </label>
          <button type="button" aria-disabled={busy} onClick={add}>
            Add under this
          </button>
        </div>
      ) : (
        <p className="field-hint">Nothing can go under this: items can be at most {MAX_LEVELS} levels deep.</p>
      )}
      <p className="field-hint">Saved at once. Only you see this, unless you send what is under an item along when you share it.</p>
    </div>
  );
}
