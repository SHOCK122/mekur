import { useId, useLayoutEffect, useRef, useState } from "react";
import type { TagDefinition } from "../lib/itemDetails.js";
import { nameProblem, tidyName } from "../lib/tags.js";
import { ModalDialog } from "./ModalDialog.js";

interface TagManagerProps {
  tags: TagDefinition[];
  /** How many items have a tag, by its id. */
  counts: ReadonlyMap<string, number>;
  /** Whether some item has tags that everyone who has it sees. */
  someShared: boolean;
  /** These resolve to whether it was saved. If not, `saveError` says why. */
  onAdd: (name: string) => Promise<boolean>;
  onRename: (id: string, name: string) => Promise<boolean>;
  onDelete: (id: string) => Promise<boolean>;
  saveError: string | null;
  clearError: () => void;
  onClose: () => void;
  returnFocus: () => void;
}

/** Makes, renames and deletes tags. */
export function TagManager({
  tags,
  counts,
  someShared,
  onAdd,
  onRename,
  onDelete,
  saveError,
  clearError,
  onClose,
  returnFocus,
}: TagManagerProps) {
  const headingId = useId();
  const problemId = useId();
  const contentRef = useRef<HTMLDivElement>(null);
  /** The tag that is being renamed, or asked about. */
  const [open, setOpen] = useState<{ id: string; to: "rename" | "delete" } | null>(null);
  const [name, setName] = useState("");
  const [newName, setNewName] = useState("");
  const [problem, setProblem] = useState<string | null>(null);
  const [said, setSaid] = useState("");
  const [busy, setBusy] = useState(false);
  /** What to focus once it is there: what had the focus has gone. */
  const [focusNext, setFocusNext] = useState<string | null>(null);

  useLayoutEffect(() => {
    if (!focusNext) return;
    const next = contentRef.current?.querySelector<HTMLElement>(`[data-focus="${CSS.escape(focusNext)}"]`);
    next?.focus();
    if (next instanceof HTMLInputElement) next.select();
    setFocusNext(null);
  }, [focusNext]);

  function start(tag: TagDefinition, to: "rename" | "delete") {
    setProblem(null);
    clearError();
    setSaid("");
    setName(tag.name);
    setOpen({ id: tag.id, to });
    setFocusNext(to === "rename" ? "name" : "cancel");
  }

  function stop(focus: string) {
    setProblem(null);
    clearError();
    setOpen(null);
    setFocusNext(focus);
  }

  async function save(action: () => Promise<boolean>): Promise<boolean> {
    setSaid("");
    setBusy(true);
    const saved = await action();
    setBusy(false);
    return saved;
  }

  async function add(e: React.FormEvent) {
    e.preventDefault();
    if (busy) return;
    setOpen(null);
    const wrong = nameProblem(newName, tags);
    setProblem(wrong);
    if (wrong || !(await save(() => onAdd(newName)))) return;
    setNewName("");
    setSaid(`Tag “${tidyName(newName)}” added.`);
  }

  async function rename(e: React.FormEvent, tag: TagDefinition) {
    e.preventDefault();
    if (busy) return;
    const wrong = nameProblem(name, tags, tag.id);
    setProblem(wrong);
    if (wrong) return;
    const next = tidyName(name);
    if (next !== tag.name) {
      if (!(await save(() => onRename(tag.id, next)))) return;
      setSaid(`“${tag.name}” is now “${next}”.`);
    }
    stop(`rename ${tag.id}`);
  }

  async function remove(tag: TagDefinition) {
    if (busy) return;
    const index = tags.indexOf(tag);
    const neighbour = tags[index + 1] ?? tags[index - 1];
    if (!(await save(() => onDelete(tag.id)))) return;
    setSaid(`Tag “${tag.name}” deleted.`);
    stop(neighbour ? `rename ${neighbour.id}` : "new");
  }

  const items = (tag: TagDefinition) => {
    const count = counts.get(tag.id) ?? 0;
    return count === 0 ? "no items" : count === 1 ? "1 item" : `${count} items`;
  };
  const question = (tag: TagDefinition) => {
    const count = counts.get(tag.id) ?? 0;
    if (count === 0) return `Delete “${tag.name}”? No items have it.`;
    return count === 1
      ? `Delete “${tag.name}”? 1 item has it. The item stays, without this tag.`
      : `Delete “${tag.name}”? ${count} items have it. The items stay, without this tag.`;
  };
  const failure = problem ?? saveError;
  const alert = failure && (
    <p id={problemId} className="auth-error" role="alert">
      {failure}
    </p>
  );

  return (
    <ModalDialog label="Your tags" onClose={onClose} returnFocus={returnFocus}>
      <div className="tag-manager" ref={contentRef}>
        <h2 id={headingId}>Your tags</h2>
        <p className="field-hint">
          Only you see these, unless you share an item&rsquo;s tags.
          {someShared && " Renaming or deleting one here doesn’t change it where it is shared."}
        </p>
        {tags.length > 0 && (
          <ul role="list" aria-labelledby={headingId}>
            {tags.map((tag) => (
              <li key={tag.id}>
                {open?.id !== tag.id ? (
                  <>
                    <span className="tag-manager-name">
                      {tag.name} <span className="field-hint">{items(tag)}</span>
                    </span>
                    <button
                      type="button"
                      className="header-link"
                      data-focus={`rename ${tag.id}`}
                      aria-label={`Rename ${tag.name}`}
                      onClick={() => start(tag, "rename")}
                    >
                      Rename
                    </button>
                    <button
                      type="button"
                      className="header-link"
                      data-focus={`delete ${tag.id}`}
                      aria-label={`Delete ${tag.name}`}
                      onClick={() => start(tag, "delete")}
                    >
                      Delete
                    </button>
                  </>
                ) : open.to === "rename" ? (
                  <form onSubmit={(e) => rename(e, tag)} aria-label={`Rename ${tag.name}`}>
                    <input
                      type="text"
                      data-focus="name"
                      aria-label={`New name for ${tag.name}`}
                      value={name}
                      aria-invalid={problem !== null}
                      aria-describedby={failure ? problemId : undefined}
                      onChange={(e) => setName(e.target.value)}
                    />
                    <button type="submit" aria-disabled={busy}>
                      {busy ? "Saving…" : "Save"}
                    </button>
                    <button type="button" className="header-link" onClick={() => stop(`rename ${tag.id}`)}>
                      Cancel
                    </button>
                    {alert}
                  </form>
                ) : (
                  <div className="delete-choice" role="group" aria-label={`Delete ${tag.name}`}>
                    <p id={`${headingId}-question`}>{question(tag)}</p>
                    {alert}
                    <div className="delete-choice-actions">
                      <button type="button" aria-disabled={busy} onClick={() => remove(tag)}>
                        {busy ? "Deleting…" : "Delete tag"}
                      </button>
                      <button
                        type="button"
                        className="header-link"
                        data-focus="cancel"
                        aria-describedby={`${headingId}-question`}
                        onClick={() => stop(`delete ${tag.id}`)}
                      >
                        Cancel
                      </button>
                    </div>
                  </div>
                )}
              </li>
            ))}
          </ul>
        )}
        <form className="tag-new" onSubmit={add}>
          <input
            type="text"
            data-focus="new"
            aria-label="New tag"
            placeholder="New tag"
            value={newName}
            aria-invalid={!open && problem !== null}
            aria-describedby={!open && failure ? problemId : undefined}
            onChange={(e) => setNewName(e.target.value)}
          />
          <button type="submit" aria-disabled={busy}>
            Add tag
          </button>
        </form>
        {!open && alert}
        <p role="status">{said}</p>
        <button type="button" className="header-link" onClick={onClose}>
          Close
        </button>
      </div>
    </ModalDialog>
  );
}
