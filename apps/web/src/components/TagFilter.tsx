import { useRef } from "react";
import type { TagDefinition } from "../lib/itemDetails.js";
import { NO_TAG } from "../lib/tags.js";

interface TagFilterProps {
  tags: TagDefinition[];
  hidden: ReadonlySet<string>;
  /** How many items that hides. */
  hiddenCount: number;
  onChange: (hidden: Iterable<string>) => void;
}

/** Shows and hides the items with a tag, in the list and on the timeline. */
export function TagFilter({ tags, hidden, hiddenCount, onChange }: TagFilterProps) {
  const groupRef = useRef<HTMLFieldSetElement>(null);
  if (tags.length === 0) return null;
  const choices = [...tags, { id: NO_TAG, name: "no tag" }];
  const items = hiddenCount === 0 ? "No items are" : hiddenCount === 1 ? "1 item is" : `${hiddenCount} items are`;

  return (
    <div className="tag-filter">
      <fieldset ref={groupRef}>
        <legend>Show</legend>
        {choices.map(({ id, name }) => (
          <span key={id} className="tag-filter-choice">
            <label>
              <input
                type="checkbox"
                checked={!hidden.has(id)}
                onChange={(e) =>
                  onChange(e.target.checked ? [...hidden].filter((other) => other !== id) : [...hidden, id])
                }
              />
              <span className={id === NO_TAG ? "tag-filter-none" : undefined}>{name}</span>
            </label>
            <button
              type="button"
              className="header-link"
              aria-label={id === NO_TAG ? "Only items with no tag" : `Only ${name}`}
              onClick={() => onChange(choices.map((choice) => choice.id).filter((other) => other !== id))}
            >
              only
            </button>
          </span>
        ))}
      </fieldset>
      <div className="tag-filter-note">
        <p role="status">{hidden.size > 0 && `${items} hidden by this.`}</p>
        {hidden.size > 0 && (
          <button
            type="button"
            className="header-link"
            onClick={() => {
              // This button goes.
              groupRef.current?.querySelector("input")?.focus();
              onChange([]);
            }}
          >
            Show all
          </button>
        )}
      </div>
    </div>
  );
}
