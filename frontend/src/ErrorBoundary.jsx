import { Component } from 'react';
import { Btn } from './ui.jsx';

/* Depois de um deploy, o app que ficou aberto pede pedaços do build antigo
   que não existem mais. Recarregar resolve — uma vez só, para um erro que
   persiste não virar um laço de recargas. */
const CHAVE = 'app:recarregado-em';

export const ehErroDePedaco = (erro) =>
  /dynamically imported module|Importing a module script failed|Unable to preload/i.test(erro?.message ?? '');

export function recarregarUmaVez(recarregar = () => window.location.reload()) {
  // sem sinal, recarregar só perde o que está na tela
  if (!navigator.onLine) return false;
  try {
    if (Date.now() - Number(sessionStorage.getItem(CHAVE) || 0) < 60_000) return false;
    sessionStorage.setItem(CHAVE, String(Date.now()));
  } catch {
    return false; // sem como lembrar que já tentou
  }
  recarregar();
  return true;
}

export default class ErrorBoundary extends Component {
  state = { quebrou: false };

  static getDerivedStateFromError() {
    return { quebrou: true };
  }

  componentDidCatch(erro) {
    if (ehErroDePedaco(erro)) recarregarUmaVez();
  }

  render() {
    if (!this.state.quebrou) return this.props.children;
    return (
      <div role="alert" className="grid min-h-dvh place-content-center justify-items-center p-6 text-center">
        <span className="mb-3 block text-3xl" aria-hidden="true">⚠️</span>
        <h1 className="text-2xl">Algo deu errado</h1>
        <p className="mt-2 mb-5 max-w-[38ch] text-[13px] text-ink3">
          Recarregue a página. Se continuar, avise a escolinha.
        </p>
        <Btn onClick={() => window.location.reload()}>Recarregar</Btn>
      </div>
    );
  }
}
