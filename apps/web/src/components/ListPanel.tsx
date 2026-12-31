import { useId, useLayoutEffect, useRef, useState } from "react";
import type { ListEntry } from "@schedule-app/shared";
import type { ListProblem } from "../hooks/useLists.js";
import {
  changeProblem,
  listNameProblem,
  newEntryId,
  restoring,
  textProblem,
  tidyText,
  type EntryChange,
  type List,
} from "../lib/lists.js";
import { ModalDialog } from "./ModalDialog.js";
import { itemName } from "./NestingFields.js";

interface ListPanelProps {
  list: List;
  /** The ids of what is ticked. */
  ticked: ReadonlySet<string>;
  problem: ListProblem | null;
  tickProblem: string | null;
  /** Why renaming or deleting it failed. */
  saveError: string | null;
  onChange: (change: EntryChange) => void;
  /** Returns why it couldn't, or null. */
  onTick: (ids: string[], ticked: boolean) => string | null;
  onRetry: () => void;
  onRename: (name: string) => Promise<boolean>;
  onRemove: () => Promise<void>;
  onShare: () => void;
  onClose: () => void;
  returnFocus: () => void;
}

/** What is open: an entry to change, the name, or the question whether to
 * delete the list. */
type Open = { what: "entry"; id: string } | { what: "name" } | { what: "delete" } | null;

/** One list, open. Everything is saved at once. */
export function ListPanel({
  list,
  ticked,
  problem,
  tickProblem,
  saveError,
  onChange,
  onTick,
  onRetry,
  onRename,
  onRemove,
  onShare,
  onClose,
  returnFocus,
}: ListPanelProps) {
  const { entries, canEdit } = list;
  const name = itemName(list);
  const headingId = useId();
  const wrongId = useId();
  const questionId = useId();
  const panelRef = useRef<HTMLDivElement>(null);
  const newRef = useRef<HTMLInputElement>(null);
  // A new list is there to be filled. One with entries is there to be read.
  const [startAtNew] = useState(canEdit && entries.length === 0);
  const [typed, setTyped] = useState("");
  const [open, setOpen] = useState<Open>(null);
  const [draft, setDraft] = useState("");
  const [wrong, setWrong] = useState<string | null>(null);
  /** Whether that is about the field for a new entry. */
  const [wrongNew, setWrongNew] = useState(false);
  const [said, setSaid] = useState("");
  const [removed, setRemoved] = useState<{ undo: EntryChange; ticked: string[] } | null>(null);
  const [busy, setBusy] = useState(false);
  /** What to focus once it is there: what had the focus has gone, or moved. */
  const [focusNext, setFocusNext] = useState<string | null>(null);

  useLayoutEffect(() => {
    if (!focusNext) return;
    const next = panelRef.current?.querySelector<HTMLElement>(`[data-focus="${CSS.escape(focusNext)}"]`);
    next?.focus();
    setFocusNext(null);
  }, [focusNext]);

  function begin(what: NonNullable<Open>, text: string, focus: string) {
    setWrong(null);
    setSaid("");
    setDraft(text);
    setOpen(what);
    setFocusNext(focus);
  }
  function end(focus: string) {
    setWrong(null);
    setOpen(null);
    setFocusNext(focus);
  }

  /** Says why it can't be done, or does it. */
  function make(change: EntryChange): boolean {
    const refused = changeProblem(entries, change);
    setWrong(refused);
    if (refused) return false;
    setRemoved(null);
    onChange(change);
    return true;
  }

  function add(e: React.FormEvent) {
    // An entry that is being changed stays open.
    e.preventDefault();
    setSaid("");
    setWrongNew(true);
    const text = tidyText(typed);
    const refused = textProblem(typed);
    if (refused) return setWrong(refused);
    if (!make({ kind: "add", id: newEntryId(), text })) return;
    setTyped("");
    setSaid(`“${text}” added.`);
    // Also after a press on the button, so that the next can be typed.
    newRef.current?.focus();
  }

  function saveEntry(e: React.FormEvent, entry: ListEntry) {
    e.preventDefault();
    setWrongNew(false);
    const text = tidyText(draft);
    const refused = textProblem(draft);
    if (refused) return setWrong(refused);
    if (text !== entry.text && !make({ kind: "edit", id: entry.id, from: entry.text, to: text })) return;
    end(`edit ${entry.id}`);
  }

  function move(entry: ListEntry, by: -1 | 1) {
    const index = entries.indexOf(entry);
    const other = entries[index + by];
    if (!other) return setSaid(by < 0 ? "Already the first." : "Already the last.");
    if (!make({ kind: "move", id: entry.id, to: by < 0 ? "before" : "after", other: other.id })) return;
    setSaid(`Now ${index + by + 1} of ${entries.length}.`);
    // Moving a row in the page can take the focus from it.
    setFocusNext(by < 0 ? "up" : "down");
  }

  function remove(gone: ListEntry[], text: string, focus: string) {
    const undo = restoring(entries, gone);
    const wasTicked = gone.filter((entry) => ticked.has(entry.id)).map((entry) => entry.id);
    if (!make({ kind: "remove", entries: gone })) return;
    // Otherwise what is long gone would keep taking room there.
    if (wasTicked.length > 0) onTick(wasTicked, false);
    setRemoved({ undo, ticked: wasTicked });
    setSaid(text);
    end(focus);
  }

  function undo() {
    if (!removed || !make(removed.undo)) return;
    if (removed.ticked.length > 0) setWrong(onTick(removed.ticked, true));
    setSaid("Put back.");
    if (removed.undo.kind === "restore") setFocusNext(`edit ${removed.undo.entries[0]!.entry.id}`);
  }

  async function rename(e: React.FormEvent) {
    e.preventDefault();
    if (busy) return;
    setWrongNew(false);
    const refused = listNameProblem(draft);
    setWrong(refused);
    if (refused) return;
    if (tidyText(draft) !== list.title) {
      setBusy(true);
      const saved = await onRename(tidyText(draft));
      setBusy(false);
      if (!saved) return;
    }
    end("rename");
  }

  const tickedOnes = entries.filter((entry) => ticked.has(entry.id));
  const failure = wrong ?? saveError ?? tickProblem;
  const field = {
    type: "text",
    value: draft,
    "aria-invalid": wrong !== null && !wrongNew,
    "aria-describedby": wrong && !wrongNew ? wrongId : undefined,
    onChange: (e: React.ChangeEvent<HTMLInputElement>) => {
      setDraft(e.target.value);
      setWrong(null);
    },
  } as const;
  const cancel = (focus: string) => (
    <button type="button" className="header-link" onClick={() => end(focus)}>
      Cancel
    </button>
  );

  const row = (entry: ListEntry, index: number) => {
    if (!canEdit) return <span className="list-entry-text">{entry.text}</span>;
    if (open?.what !== "entry" || open.id !== entry.id) {
      return (
        <>
          <label>
            <input
              type="checkbox"
              checked={ticked.has(entry.id)}
              onChange={(e) => setWrong(onTick([entry.id], e.target.checked))}
            />
            <span className="list-entry-text">{entry.text}</span>
          </label>
          <button
            type="button"
            className="header-link"
            data-focus={`edit ${entry.id}`}
            aria-label={`Edit ${entry.text}`}
            onClick={() => begin({ what: "entry", id: entry.id }, entry.text, "text")}
          >
            Edit
          </button>
        </>
      );
    }
    const neighbour = entries[index + 1] ?? entries[index - 1];
    return (
      <form aria-label={`Edit ${entry.text}`} onSubmit={(e) => saveEntry(e, entry)}>
        <input {...field} data-focus="text" aria-label="Text" />
        <div className="list-actions">
          <button type="submit">Save</button>
          {cancel(`edit ${entry.id}`)}
          <button
            type="button"
            className="header-link"
            data-focus="up"
            aria-disabled={index === 0}
            onClick={() => move(entry, -1)}
          >
            Move up
          </button>
          <button
            type="button"
            className="header-link"
            data-focus="down"
            aria-disabled={index === entries.length - 1}
            onClick={() => move(entry, 1)}
          >
            Move down
          </button>
          <button
            type="button"
            className="header-link"
            onClick={() => remove([entry], `“${entry.text}” removed.`, neighbour ? `edit ${neighbour.id}` : "new")}
          >
            Remove
          </button>
        </div>
      </form>
    );
  };

  return (
    <ModalDialog label={name} initialFocus={startAtNew ? newRef : undefined} onClose={onClose} returnFocus={returnFocus}>
      <div className="list-panel" ref={panelRef}>
        {open?.what === "name" ? (
          <form aria-label="Rename the list" onSubmit={rename}>
            <input {...field} data-focus="name" aria-label="Name of the list" />
            <div className="list-actions">
              <button type="submit" aria-disabled={busy}>
                {busy ? "Saving…" : "Save"}
              </button>
              {cancel("rename")}
            </div>
          </form>
        ) : (
          <h2 id={headingId}>{name}</h2>
        )}
        {!canEdit && <p className="field-hint">You can read this list. Only people who can edit it can tick things off.</p>}
        {entries.length > 0 ? (
          <ul role="list" aria-label={`Entries of ${name}`}>
            {entries.map((entry, index) => (
              <li key={entry.id} className={ticked.has(entry.id) ? "is-ticked" : undefined}>
                {row(entry, index)}
              </li>
            ))}
          </ul>
        ) : (
          <p>Nothing on it yet.</p>
        )}
        {canEdit && (
          <form className="list-new" aria-label="New entry" onSubmit={add}>
            <input
              ref={newRef}
              type="text"
              data-focus="new"
              aria-label="New entry"
              placeholder="New entry"
              enterKeyHint="enter"
              value={typed}
              aria-invalid={wrong !== null && wrongNew}
              aria-describedby={wrong && wrongNew ? wrongId : undefined}
              onChange={(e) => {
                setTyped(e.target.value);
                setWrong(null);
              }}
            />
            <button type="submit">Add</button>
          </form>
        )}
        {failure && (
          <p id={wrongId} className="auth-error" role="alert">
            {failure}
          </p>
        )}
        {problem && (
          <div className="list-problem">
            <p className="auth-error" role="alert">
              {problem.text}
            </p>
            {problem.waiting && (
              <button type="button" onClick={onRetry}>
                Try again
              </button>
            )}
          </div>
        )}
        <div className="list-said">
          <p role="status">{said}</p>
          {removed && (
            <button type="button" className="header-link" onClick={undo}>
              Undo
            </button>
          )}
        </div>
        {open?.what === "delete" ? (
          <div className="delete-choice" role="group" aria-label={canEdit ? "Delete this list" : "Remove this list"}>
            <p id={questionId}>
              {canEdit
                ? `Delete “${name}” and everything on it? It is deleted for everyone who has it.`
                : `Remove “${name}” from your lists? Others keep it.`}
            </p>
            <div className="delete-choice-actions">
              <button
                type="button"
                aria-disabled={busy}
                onClick={async () => {
                  if (busy) return;
                  setBusy(true);
                  await onRemove();
                  setBusy(false);
                }}
              >
                {canEdit ? "Delete list" : "Remove list"}
              </button>
              <button
                type="button"
                className="header-link"
                data-focus="cancel"
                aria-describedby={questionId}
                onClick={() => end("delete")}
              >
                Cancel
              </button>
            </div>
          </div>
        ) : (
          <div className="list-actions">
            {canEdit && (
              <>
                {tickedOnes.length > 0 && (
                  <button
                    type="button"
                    onClick={() =>
                      remove(tickedOnes, `${tickedOnes.length === 1 ? "1 entry" : `${tickedOnes.length} entries`} cleared.`, "new")
                    }
                  >
                    Clear ticked ({tickedOnes.length})
                  </button>
                )}
                <button
                  type="button"
                  className="header-link"
                  data-focus="rename"
                  onClick={() => begin({ what: "name" }, list.title, "name")}
                >
                  Rename
                </button>
                <button type="button" className="header-link" onClick={onShare}>
                  Share
                </button>
              </>
            )}
            <button
              type="button"
              className="header-link"
              data-focus="delete"
              onClick={() => begin({ what: "delete" }, "", "cancel")}
            >
              {canEdit ? "Delete" : "Remove from my lists"}
            </button>
            <button type="button" className="header-link" onClick={onClose}>
              Close
            </button>
          </div>
        )}
      </div>
    </ModalDialog>
  );
}
