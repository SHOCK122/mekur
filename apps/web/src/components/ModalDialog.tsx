import { useEffect, useRef } from "react";

interface ModalDialogProps {
  label: string;
  /** Id of the text that explains the dialog, read out when it opens. */
  describedBy?: string;
  /** What gets focus on opening. Without it, the first control does. */
  initialFocus?: React.RefObject<HTMLElement | null>;
  /** Escape was pressed, or the browser closed the dialog by itself. The
   * owner stops rendering it. */
  onClose: () => void;
  /** Escape was pressed. With this, the dialog stays until the owner stops
   * rendering it, so that it can animate away first. */
  onEscape?: () => void;
  /** Runs once the dialog is gone. The browser can only give focus back to
   * what had it before, and these dialogs open from a panel that has
   * closed by then, so the owner decides where it goes. */
  returnFocus: () => void;
  className?: string;
  style?: React.CSSProperties;
  /** A press that began on the dialog element itself, not on what's in it,
   * and became a click there. */
  onBackdropClick?: () => void;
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
  onEscape,
  returnFocus,
  className = "modal-dialog",
  style,
  onBackdropClick,
  children,
}: ModalDialogProps) {
  const dialogRef = useRef<HTMLDialogElement>(null);
  // Selecting text in the dialog and letting go beside it also ends in a
  // click on the dialog element, so where the press began matters too.
  const pressBeganOnBackdrop = useRef(false);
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
      className={className}
      style={style}
      aria-label={label}
      aria-describedby={describedBy}
      onClose={onClose}
      // Left to itself, the browser closes the dialog first and says so a few
      // ms later. Another one opened in between would be closed by that.
      onCancel={(e) => {
        if (e.target !== e.currentTarget) return;
        e.preventDefault();
        (onEscape ?? onClose)();
      }}
      onPointerDown={(e) => {
        pressBeganOnBackdrop.current = e.target === e.currentTarget;
      }}
      onClick={(e) => {
        if (e.target === e.currentTarget && pressBeganOnBackdrop.current) onBackdropClick?.();
      }}
    >
      {children}
    </dialog>
  );
}
