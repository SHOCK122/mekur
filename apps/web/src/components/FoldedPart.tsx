import { useId, useState, type ReactNode } from "react";

interface FoldedPartProps {
  label: string;
  /** What is set, in few words. Shown while folded. */
  summary: string | null;
  children: ReactNode;
}

/** A part of a form that most people leave alone most of the time. */
export function FoldedPart({ label, summary, children }: FoldedPartProps) {
  const [open, setOpen] = useState(false);
  const partId = useId();
  return (
    <div className="folded-part">
      <button
        type="button"
        className="repeat-toggle"
        aria-expanded={open}
        aria-controls={open ? partId : undefined}
        onClick={() => setOpen(!open)}
      >
        {label}
        {summary && !open && (
          <>
            : <span className="folded-part-summary">{summary}</span>
          </>
        )}{" "}
        <span aria-hidden="true">{open ? "▾" : "▸"}</span>
      </button>
      {open && (
        <div id={partId} className="repeat-panel">
          {children}
        </div>
      )}
    </div>
  );
}
