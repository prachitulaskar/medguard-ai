import { Component, type ErrorInfo, type ReactNode } from 'react';
import { AlertCircle, RefreshCw } from 'lucide-react';
import { FIREBASE_CONSOLE_DB_URL, isQuotaExceededError } from '../services/firebase';

interface ErrorBoundaryProps {
  children: ReactNode;
}

interface ErrorBoundaryState {
  hasError: boolean;
  isQuota: boolean;
}

export class ErrorBoundary extends Component<ErrorBoundaryProps, ErrorBoundaryState> {
  public state: ErrorBoundaryState = {
    hasError: false,
    isQuota: false,
  };

  public static getDerivedStateFromError(error: Error): ErrorBoundaryState {
    return {
      hasError: true,
      isQuota: isQuotaExceededError(error),
    };
  }

  public componentDidCatch(error: Error, info: ErrorInfo): void {
    console.error('MedGuard AI error boundary caught:', error.message, info.componentStack);
  }

  public render(): ReactNode {
    if (!this.state.hasError) {
      return this.props.children;
    }

    return (
      <div className="flex min-h-screen items-center justify-center bg-[#F4F8FA] p-6 text-[#0F1F2E]">
        <div className="w-full max-w-md rounded-2xl border border-[#DCE4EA] bg-white p-7 text-center shadow-[0_12px_32px_-12px_rgba(15,31,46,0.12)]">
          <div className="mx-auto flex h-12 w-12 items-center justify-center rounded-2xl bg-[#FDF3F3] text-[#C43C3C]">
            <AlertCircle className="h-6 w-6" />
          </div>
          <h1 className="mt-4 font-display text-xl font-bold">
            {this.state.isQuota ? 'Daily database limit reached' : 'Something went wrong'}
          </h1>
          <p className="mt-2 text-sm leading-relaxed text-[#4F6273]">
            {this.state.isQuota
              ? 'Your free daily Firestore quota has been reached. It resets at midnight Pacific time.'
              : 'MedGuard AI ran into an unexpected error while loading your data. Please reload the page to try again.'}
          </p>
          {this.state.isQuota && (
            <a
              href={FIREBASE_CONSOLE_DB_URL}
              target="_blank"
              rel="noreferrer"
              className="mt-3 inline-block text-xs font-semibold text-[#0B6E75] underline underline-offset-2"
            >
              View Firestore database usage
            </a>
          )}
          <div className="mt-6">
            <button
              type="button"
              onClick={() => window.location.reload()}
              className="inline-flex min-h-[44px] items-center justify-center gap-2 rounded-xl bg-[#0B6E75] px-5 py-2.5 text-sm font-semibold text-white transition-colors hover:bg-[#08585E] cursor-pointer"
            >
              <RefreshCw className="h-4 w-4" />
              <span>Reload MedGuard AI</span>
            </button>
          </div>
        </div>
      </div>
    );
  }
}
