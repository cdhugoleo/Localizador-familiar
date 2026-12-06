import React, { Component, ReactNode } from 'react';
import { AlertTriangle, RotateCcw } from 'lucide-react';

interface Props {
  children: ReactNode;
}

interface State {
  hasError: boolean;
  message: string;
}

export class ErrorBoundary extends Component<Props, State> {
  public state: State = {
    hasError: false,
    message: '',
  };

  public static getDerivedStateFromError(error: Error): State {
    let readable = 'Ocorreu um erro inesperado ao carregar os dados.';
    try {
      const parsed = JSON.parse(error.message) as { error?: string };
      if (parsed?.error) {
        if (parsed.error.includes('permission') || parsed.error.includes('PERMISSION_DENIED')) {
          readable =
            'Permissão negada ao acessar os dados do círculo familiar. Verifique se você está conectado com sua conta verificada.';
        } else if (parsed.error.includes('Quota exceeded')) {
          readable =
            'Cota diária de leituras do banco atingida. A cota é redefinida automaticamente no próximo dia.';
        } else {
          readable = parsed.error;
        }
      }
    } catch {
      if (error.message) {
        if (
          error.message.includes('getRootNode') ||
          error.message.includes('OverQuotaMapError') ||
          error.message.includes('Maps Demo Key')
        ) {
          readable =
            'O mapa atingiu o limite diário da chave de demonstração. Recarregue o aplicativo para continuar acompanhando as posições em modo alternativo.';
        } else {
          readable = error.message;
        }
      }
    }
    return { hasError: true, message: readable };
  }

  public componentDidCatch(error: Error) {
    console.error('ErrorBoundary capturou erro:', error);
  }

  private handleReload = () => {
    this.setState({ hasError: false, message: '' });
    window.location.reload();
  };

  public render() {
    if (this.state.hasError) {
      return (
        <div className="min-h-screen bg-slate-50 dark:bg-slate-950 flex items-center justify-center p-6">
          <div className="max-w-md w-full bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-6 space-y-4">
            <div className="flex items-center gap-3 text-red-700 dark:text-red-400">
              <AlertTriangle className="w-5 h-5 shrink-0" />
              <h2 className="text-lg font-semibold text-slate-900 dark:text-slate-100">
                Não foi possível continuar
              </h2>
            </div>
            <p className="text-sm text-slate-600 dark:text-slate-400 leading-relaxed">
              {this.state.message}
            </p>
            <button
              type="button"
              onClick={this.handleReload}
              className="inline-flex items-center gap-2 px-4 py-2 text-sm font-medium text-white bg-blue-700 hover:bg-blue-800 rounded-lg transition-colors whitespace-nowrap shrink-0"
            >
              <RotateCcw className="w-4 h-4" />
              Recarregar aplicativo
            </button>
          </div>
        </div>
      );
    }

    return this.props.children;
  }
}
