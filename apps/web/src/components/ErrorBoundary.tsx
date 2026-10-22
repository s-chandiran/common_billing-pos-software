import { Component, type ErrorInfo, type ReactNode } from 'react';

interface Props {
  children: ReactNode;
}

interface State {
  error: Error | null;
}

/** Root-level safety net: any uncaught render error anywhere in the tree used to unmount
 *  the whole app and leave a blank page with nothing in the UI explaining why (see the
 *  Products edit-modal Profit crash this was added for). React only stops a crash from
 *  blanking the page when something above it implements componentDidCatch — there is no
 *  hook equivalent, so this stays a class component. Deliberately generic: it has no
 *  knowledge of what crashed, so it can sit once at the app root instead of needing one
 *  copy per screen. */
export class ErrorBoundary extends Component<Props, State> {
  override state: State = { error: null };

  static getDerivedStateFromError(error: Error): State {
    return { error };
  }

  override componentDidCatch(error: Error, info: ErrorInfo) {
    console.error('Unhandled error caught by ErrorBoundary', error, info.componentStack);
  }

  override render() {
    const { error } = this.state;
    if (!error) return this.props.children;
    return (
      <div className="error-boundary-screen">
        <div className="error-boundary-card">
          <h1>Something went wrong</h1>
          <p>
            This screen hit an unexpected error and couldn't continue. Reloading the page is the
            safest way to recover — nothing was saved beyond what you'd already clicked Save on.
          </p>
          <p className="error-boundary-detail">{error.message}</p>
          <button type="button" onClick={() => window.location.reload()}>
            Reload page
          </button>
        </div>
      </div>
    );
  }
}
