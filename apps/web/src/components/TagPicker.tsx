import { useId, useState } from "react";
import { FoldedPart } from "./FoldedPart.js";
import type { TagDefinition } from "../lib/itemDetails.js";
import { addTyped, allNames, draftNames, settled, type TagDraft } from "../lib/tags.js";

interface TagPickerProps {
  tags: TagDefinition[];
  value: TagDraft;
  onChange: (value: TagDraft) => void;
  /** Names of tags on the item that everyone who has it sees. */
  shared?: string[];
  /** Whether this person can change those. */
  canShare?: boolean;
}

/** Chooses the tags of one item, and makes new ones. Ordinary checkboxes:
 * all can be seen at once, and everyone knows how they work. */
export function TagPicker({ tags, value: draft, onChange, shared = [], canShare = false }: TagPickerProps) {
  const value = settled(draft, tags);
  const problemId = useId();
  const [problem, setProblem] = useState<string | null>(null);
  const [added, setAdded] = useState<string | null>(null);

  function add() {
    const result = addTyped(value, tags);
    setProblem("problem" in result ? result.problem : null);
    setAdded("added" in result ? result.added : null);
    if ("draft" in result) onChange(result.draft);
  }

  return (
    <FoldedPart label="Tags" summary={allNames(draftNames(value, tags), shared).join(", ") || null}>
      <fieldset className="tag-picker">
        <legend>Only you see your tags, unless you share them.</legend>
        {shared.length > 0 && (
          <p className="field-hint">
            Everyone who has this item sees its shared tags: <strong>{shared.join(", ")}</strong>.
            {canShare && " Change that with Share."}
          </p>
        )}
        {tags.length + value.created.length > 0 && (
          <div className="tag-choices">
            {tags.map(({ id, name }) => (
              <label key={id}>
                <input
                  type="checkbox"
                  checked={value.chosen.includes(id)}
                  onChange={(e) =>
                    onChange({
                      ...value,
                      chosen: e.target.checked ? [...value.chosen, id] : value.chosen.filter((other) => other !== id),
                    })
                  }
                />
                <span>{name}</span>
              </label>
            ))}
            {value.created.map((name) => (
              <label key={`new ${name}`}>
                <input
                  type="checkbox"
                  checked
                  onChange={() => onChange({ ...value, created: value.created.filter((other) => other !== name) })}
                />
                <span>{name}</span>
              </label>
            ))}
          </div>
        )}
        <div className="tag-new">
          <input
            type="text"
            aria-label="New tag"
            placeholder="New tag"
            value={value.typed}
            aria-invalid={problem !== null}
            aria-describedby={problem ? problemId : undefined}
            onChange={(e) => {
              setProblem(null);
              onChange({ ...value, typed: e.target.value });
            }}
            onKeyDown={(e) => {
              // Enter adds the tag. It doesn't save the form yet.
              if (e.key !== "Enter" || e.nativeEvent.isComposing || !value.typed.trim()) return;
              e.preventDefault();
              add();
            }}
          />
          <button type="button" onClick={add}>
            Add tag
          </button>
        </div>
        {problem && (
          <p id={problemId} className="auth-error" role="alert">
            {problem}
          </p>
        )}
        <p role="status" className="visually-hidden">
          {added && `Tag “${added}” added.`}
        </p>
      </fieldset>
    </FoldedPart>
  );
}
