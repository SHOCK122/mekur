import { Component, type ReactNode } from "react";

interface ErrorBoundaryProps {
  /** What stops working, as the start of a sentence: "Your schedule". */
  what: string;
  onSignOut: () => void;
  children: ReactNode;
}

/**
 * Keeps an unexpected error in one part of the page from taking the rest
 * with it, and leaves a way out. Nothing is reported anywhere: the error
 * only goes to the browser's own console.
 */
export class ErrorBoundary extends Component<ErrorBoundaryProps, { failed: boolean }> {
  override state = { failed: false };

  static getDerivedStateFromError() {
    return { failed: true };
  }

  override render() {
    if (!this.state.failed) return this.props.children;
    return (
      <section className="error-notice" role="alert">
        <h2>{this.props.what} couldn&rsquo;t be shown</h2>
        <p>Something went wrong. Your events are still stored. Reloading may help.</p>
        <div className="error-notice-actions">
          <button type="button" onClick={() => window.location.reload()}>
            Reload
          </button>
          <button
            type="button"
            className="header-link"
            onClick={() => {
              this.props.onSignOut();
              this.setState({ failed: false });
            }}
          >
            Sign out
          </button>
        </div>
      </section>
    );
  }
}
