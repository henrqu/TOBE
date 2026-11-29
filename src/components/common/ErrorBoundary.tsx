import React from 'react';
import { getSupabaseClient } from '../../services/supabaseClient';

interface ErrorBoundaryState {
  hasError: boolean;
  errorMessage: string | null;
}

export class ErrorBoundary extends React.Component<
  { children: React.ReactNode },
  ErrorBoundaryState
> {
  constructor(props: { children: React.ReactNode }) {
    super(props);
    this.state = { hasError: false, errorMessage: null };
  }

  static getDerivedStateFromError(error: unknown): ErrorBoundaryState {
    const message =
      error instanceof Error
        ? error.message
        : 'Ocorreu um erro inesperado ao carregar a interface.';
    return { hasError: true, errorMessage: message };
  }

  componentDidCatch(error: unknown, info: React.ErrorInfo): void {
    console.error('TOBE UI ErrorBoundary:', error, info.componentStack);
  }

  private handleReload = () => {
    this.setState({ hasError: false, errorMessage: null });
    window.location.reload();
  };

  private handleResetSession = async () => {
    const supabase = getSupabaseClient();
    if (supabase) {
      await supabase.auth.signOut({ scope: 'local' }).catch(() => null);
    }
    this.setState({ hasError: false, errorMessage: null });
    window.location.replace('/');
  };

  render() {
    if (this.state.hasError) {
      return (
        <div className="min-h-dvh w-full flex items-center justify-center bg-[#F4F7F7] dark:bg-[#101C1E] text-[#172A2C] dark:text-[#F4F7F7] px-6 py-12">
          <div className="w-full max-w-md rounded-xl border border-black/10 dark:border-white/10 bg-white dark:bg-[#192A2C] p-6 space-y-4 shadow-sm">
            <h1 className="font-display text-lg font-bold">Não foi possível apresentar a TOBE</h1>
            <p className="text-sm text-[#748486] dark:text-[#B4C2C4]">
              Ocorreu um erro inesperado durante a renderização da aplicação.
            </p>
            {this.state.errorMessage && (
              <div
                role="alert"
                className="p-3 rounded-lg bg-red-500/10 border border-red-500/20 text-xs font-medium text-red-600 dark:text-red-400 break-words"
              >
                {this.state.errorMessage}
              </div>
            )}
            <div className="flex flex-col sm:flex-row gap-3 pt-1">
              <button
                type="button"
                onClick={this.handleReload}
                className="flex-1 py-2.5 px-4 rounded-lg bg-[#087E8B] hover:bg-[#066974] text-white text-sm font-medium transition-colors"
              >
                Recarregar aplicação
              </button>
              <button
                type="button"
                onClick={this.handleResetSession}
                className="py-2.5 px-4 rounded-lg border border-black/10 dark:border-white/10 text-sm font-medium hover:bg-black/5 dark:hover:bg-white/5 transition-colors"
              >
                Voltar ao login
              </button>
            </div>
          </div>
        </div>
      );
    }

    return this.props.children;
  }
}
