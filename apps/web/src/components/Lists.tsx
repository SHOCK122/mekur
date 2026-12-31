import { useId, useMemo, useRef, useState } from "react";
import type { CheckoffsState } from "../hooks/useCheckoffs.js";
import type { EventsState } from "../hooks/useEvents.js";
import { useLists } from "../hooks/useLists.js";
import { tickedIn, type Checkoffs } from "../lib/checkoffs.js";
import { entriesAfter, listNameProblem, tidyText, type List } from "../lib/lists.js";
import type { Session } from "../lib/session.js";
import { ListPanel } from "./ListPanel.js";
import { ListProblemNote } from "./ListProblemNote.js";
import { itemName } from "./NestingFields.js";

interface ListsProps {
  session: Session;
  lists: List[];
  checkoffs: Checkoffs;
  /** Why ticks can't be read or saved. */
  problem: string | null;
  setTicked: CheckoffsState["setTicked"];
  data: EventsState;
  openId: string | null;
  onOpen: (listId: string | null) => void;
  /** `opener` is what gets the focus back afterwards. */
  onShare: (listId: string, opener: HTMLElement | null) => void;
}

/** The person's lists, and the one that is open. */
export function Lists({ session, lists, checkoffs, problem, setTicked, data, openId, onOpen, onShare }: ListsProps) {
  const headingId = useId();
  const problemId = useId();
  const sectionRef = useRef<HTMLElement>(null);
  const { pending, problems, change, save, discard } = useLists(session, data);
  const [name, setName] = useState("");
  const [nameProblem, setNameProblem] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const shown = useMemo(
    () =>
      lists
        .map((list) => ({ ...list, entries: entriesAfter(list.entries, pending.get(list.id) ?? []).entries }))
        .sort((a, b) => itemName(a).localeCompare(itemName(b)) || (a.id < b.id ? -1 : 1)),
    [lists, pending]
  );
  const ticked = useMemo(
    () => new Map(shown.map((list) => [list.id, list.canEdit ? tickedIn(checkoffs, list) : new Set<string>()])),
    [shown, checkoffs]
  );
  const open = shown.find((list) => list.id === openId);
  const buttonOf = (listId: string) =>
    sectionRef.current?.querySelector<HTMLElement>(`[data-list="${CSS.escape(listId)}"]`) ?? null;

  /** About lists that were deleted or left meanwhile. */
  const homeless = [...problems].filter(([id]) => !lists.some((list) => list.id === id));

  async function add(e: React.FormEvent) {
    e.preventDefault();
    if (busy) return;
    const wrong = listNameProblem(name);
    setNameProblem(wrong);
    if (wrong) return;
    setBusy(true);
    const list = await data.create({ title: tidyText(name), entries: [] });
    setBusy(false);
    if (!list) return;
    setName("");
    onOpen(list.id);
  }

  function count(list: List): string {
    if (list.entries.length === 0) return "empty";
    if (!list.canEdit) return list.entries.length === 1 ? "1 entry" : `${list.entries.length} entries`;
    const left = list.entries.length - ticked.get(list.id)!.size;
    return left === 0 ? "all ticked" : `${left} left`;
  }

  return (
    <section ref={sectionRef} className="lists" aria-labelledby={headingId}>
      <h2 id={headingId}>Lists</h2>
      {shown.length > 0 && (
        <ul role="list">
          {shown.map((list) => (
            <li key={list.id}>
              <button
                type="button"
                data-list={list.id}
                onClick={() => {
                  data.clearError();
                  onOpen(list.id);
                }}
              >
                <span className="lists-name">{itemName(list)}</span>{" "}
                <span className="lists-count">{count(list)}</span>
                {problems.has(list.id) && <span className="lists-count"> (not all saved)</span>}
              </button>
            </li>
          ))}
        </ul>
      )}
      {homeless.map(([id, trouble]) => (
        <ListProblemNote
          key={id}
          missing
          problem={trouble}
          pending={pending.get(id) ?? []}
          onRetry={() => save(id)}
          onDiscard={() => {
            // Its button goes away.
            sectionRef.current?.querySelector<HTMLElement>(".list-new input")?.focus();
            discard(id);
          }}
        />
      ))}
      <form className="list-new" aria-label="New list" onSubmit={add}>
        <input
          type="text"
          aria-label="Name of the new list"
          placeholder="New list, such as Groceries"
          value={name}
          aria-invalid={nameProblem !== null}
          aria-describedby={nameProblem ? problemId : undefined}
          onChange={(e) => {
            setName(e.target.value);
            setNameProblem(null);
          }}
        />
        <button type="submit" aria-disabled={busy}>
          Add list
        </button>
      </form>
      {nameProblem && (
        <p id={problemId} className="auth-error" role="alert">
          {nameProblem}
        </p>
      )}

      {open && (
        <ListPanel
          key={open.id}
          list={open}
          ticked={ticked.get(open.id)!}
          problem={problems.get(open.id) ?? null}
          tickProblem={problem}
          saveError={data.error}
          onChange={(what) => change({ id: open.id, name: itemName(open) }, what)}
          onTick={(ids, on) => setTicked(open.id, ids, on)}
          onRetry={() => save(open.id)}
          onDiscard={() => discard(open.id)}
          onRename={(title) => data.change(open.id, { title }, open)}
          onRemove={async () => {
            const removed = await (open.canEdit ? data.remove(open.id) : data.leave(open.id));
            if (removed) onOpen(null);
          }}
          onShare={() => {
            onOpen(null);
            onShare(open.id, buttonOf(open.id));
          }}
          onClose={() => {
            onOpen(null);
            data.clearError();
          }}
          returnFocus={() => (buttonOf(open.id) ?? sectionRef.current?.querySelector<HTMLElement>(".list-new input"))?.focus()}
        />
      )}
    </section>
  );
}
