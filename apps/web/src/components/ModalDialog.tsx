import { useEffect, useRef } from "react";

interface ModalDialogProps {
  label: string;
  /** Id of the text that explains the dialog, read out when it opens. */
  describedBy?: string;
  /** What gets focus on opening. Without it, the first control does. */
  initialFocus?: React.RefObject<HTMLElement | null>;
  /** Escape was pressed. The owner stops rendering the dialog. */
  onClose: () => void;
  /** Runs once the dialog is gone. The browser can only give focus back to
   * what had it before, and these dialogs open from a panel that has
   * closed by then, so the owner decides where it goes. */
  returnFocus: () => void;
  children: React.ReactNode;
}

/**
 * A dialog over the page, open for as long as it is rendered. The native
 * element does the work: `showModal` puts it above everything wherever the
 * page is scrolled, moves focus in, makes the page behind it inert and
 * closes on Escape.
 */
export function ModalDialog({
  label,
  describedBy,
  initialFocus,
  onClose,
  returnFocus,
  children,
}: ModalDialogProps) {
  const dialogRef = useRef<HTMLDialogElement>(null);
  const returnFocusRef = useRef(returnFocus);
  useEffect(() => {
    returnFocusRef.current = returnFocus;
  });

  useEffect(() => {
    dialogRef.current?.showModal();
    initialFocus?.current?.focus();
    // An effect's cleanup runs after the dialog has left the page. While
    // it is still there, nothing behind it can take focus.
    return () => returnFocusRef.current();
  }, [initialFocus]);

  return (
    <dialog
      ref={dialogRef}
      className="modal-dialog"
      aria-label={label}
      aria-describedby={describedBy}
      onClose={onClose}
    >
      {children}
    </dialog>
  );
}
